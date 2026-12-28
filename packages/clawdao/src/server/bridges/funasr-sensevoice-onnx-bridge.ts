/**
 * `bridges/funasr-sensevoice-onnx-bridge.ts` —— SenseVoice（**ONNX 后端**）的 HTTP 桥接脚本。
 *
 * ## 为什么是 ONNX 后端
 *
 * 真机实测（2026-11-26，macOS arm64）—— 「一键装好」的总下载量：
 *
 * | 后端 | 运行时 | 模型 | 合计 | 推理（4s 音频，热态） |
 * |---|---|---|---|---|
 * | torch | 1.4 GB | 900 MB | 2.3 GB | ~0.8 s |
 * | **ONNX** | 611 MB | 241 MB | **853 MB** | **0.07 s** |
 *
 * ⇒ ONNX 轻 2.7 倍、快 10 倍。
 *
 * ## ⭐⭐ 标点：`textnorm="withitn"` 是**必须的**
 *
 * `funasr_onnx` 的 `textnorm` 默认是 `"woitn"`（不带 ITN）⇒ **输出没有标点**：
 *
 * ```
 *   textnorm="woitn"   -> "<|zh|><|NEUTRAL|><|Speech|><|woitn|>今天天气不错我们来测试一下语音识别"
 *   textnorm="withitn" -> "<|zh|><|NEUTRAL|><|Speech|><|withitn|>今天天气不错，我们来测试一下语音识别。"   ✅
 * ```
 *
 * （与 torch 版 SenseVoice 逐字一致。）
 *
 * ## HTTP 契约（与既有桥接**逐字一致** ⇒ 前端零改动）
 *
 * - `GET  /`     -> `{"status": "ok", "model": ...}`
 * - `POST /asr`  -> `{"text": ..., "duration": ..., "model": ...}`
 *   （multipart/form-data，文件字段名 `file`；也兼容 `audio` / base64 JSON）
 */

export const SENSEVOICE_ONNX_BRIDGE_SCRIPT_NAME = 'funasr_sensevoice_onnx_bridge.py';

/** 桥接脚本源码（**内嵌**；sidecar 拿到 Tauri resources 路径没有稳定契约 ⇒ 一读就可能找不到）。 */
export const SENSEVOICE_ONNX_BRIDGE_PY = `#!/usr/bin/env python3
"""
FunASR SenseVoice (ONNX) HTTP Bridge —— ClawDao 本地语音识别服务（plan 150 F5 / plan 151）。

⭐ 为什么用 ONNX 后端：见同目录 TS 文件头的对照表（轻 2.7 倍、快 10 倍）。
⭐ 为什么必须传 textnorm="withitn"：见文件头（默认 woitn ⇒ 没有标点）。

契约（与 funasr_http_bridge.py 逐字一致）：
   - GET  /      -> {"status": "ok", "model": ...}
   - POST /asr   -> {"text": ..., "duration": ..., "model": ...}
     (multipart/form-data，文件字段名 file；也兼容 audio / base64 JSON)

用法：python funasr_sensevoice_onnx_bridge.py --port <port> --model-dir <dir> [--vad-dir <dir>]
"""
import argparse
import base64
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import wave

parser = argparse.ArgumentParser()
parser.add_argument("--port", type=int, default=10095)
parser.add_argument("--model-dir", required=True)
parser.add_argument("--vad-dir", default="")
args = parser.parse_args()

PORT = args.port
MODEL_PATH = args.model_dir
VAD_PATH = args.vad_dir

print("[FunASR Bridge] Port=%d Model=%s" % (PORT, MODEL_PATH), flush=True)

for _p in (MODEL_PATH,):
    if not os.path.isdir(_p):
        print("[ERROR] Model path not found: %s" % _p, flush=True)
        sys.exit(1)

from funasr_onnx import SenseVoiceSmall
from funasr_onnx.utils.postprocess_utils import rich_transcription_postprocess

print("[FunASR Bridge] Loading SenseVoice (ONNX)...", flush=True)
t0 = time.time()
model = SenseVoiceSmall(MODEL_PATH, batch_size=1, quantize=True, device_id="-1")
print("[FunASR Bridge] Model loaded in %.1fs" % (time.time() - t0), flush=True)

# ⭐ VAD（可选）：没有 VAD 目录就退化成「整段一起识别」。
vad = None
if VAD_PATH and os.path.isdir(VAD_PATH):
    try:
        from funasr_onnx import Fsmn_vad

        vad = Fsmn_vad(VAD_PATH, quantize=True, device_id="-1")
        print("[FunASR Bridge] VAD loaded: %s" % VAD_PATH, flush=True)
    except Exception:
        traceback.print_exc()
        vad = None

FFMPEG = shutil.which("ffmpeg")
if FFMPEG:
    print("[FunASR Bridge] ffmpeg found: %s" % FFMPEG, flush=True)
else:
    print("[FunASR Bridge] ffmpeg not found, falling back to soundfile", flush=True)

model_lock = threading.Lock()


def warmup():
    """⭐ **预热**：把 onnxruntime 的首次图优化成本挪到**启动阶段**。

    真机实测（2026-11-26）：同一进程里
      - 第一次推理 **28.38 s**（ORT 对 241MB 量化模型做图优化）
      - 之后每次 **0.07 s**
    ⇒ 不预热的话，用户**第一次开口**要干等 28 秒（体验上像是「坏了」）。

    ⇒ 预热在**开始对外服务之前**跑完 ⇒ 服务一旦可用，第一次识别就是快的。
    （端口在这之前不绑定 ⇒ 前端探活失败 ⇒ 状态停在「启动中」⇒ 显示是诚实的。）
    """
    try:
        import numpy as np

        silence = np.zeros(8000, dtype="float32")  # 0.5s @16k
        model(silence, language="auto", textnorm="withitn")
        print("[FunASR Bridge] Warmup done", flush=True)
    except Exception:
        traceback.print_exc()
        print("[FunASR Bridge] Warmup skipped", flush=True)

    if vad is not None:
        try:
            import numpy as np
            import wave as _wave

            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
                path = f.name
            with _wave.open(path, "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(16000)
                w.writeframes(np.zeros(16000, dtype="int16").tobytes())
            vad(path)
            os.unlink(path)
            print("[FunASR Bridge] VAD warmup done", flush=True)
        except Exception:
            traceback.print_exc()


warmup()

# ⭐ SenseVoice 的 text 里带富文本标签（<|zh|><|NEUTRAL|><|Speech|>...）
#   ⇒ 不剥掉的话前端会把标签当正文显示出来。
#   （rich_transcription_postprocess 已经剥掉了，这里再兜一层。）
_RICH_TAG = re.compile(r"<\\|[^|]{0,64}\\|>")


def convert_to_wav_ffmpeg(input_path, output_path):
    if not FFMPEG:
        return False
    try:
        result = subprocess.run(
            [FFMPEG, "-y", "-i", input_path, "-ar", "16000", "-ac", "1", "-f", "wav", output_path],
            capture_output=True,
            timeout=30,
        )
        return result.returncode == 0 and os.path.getsize(output_path) > 44
    except Exception:
        return False


def ensure_wav_bytes(data):
    """任意音频 -> 16k 单声道 WAV。"""
    if data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        return data

    with tempfile.NamedTemporaryFile(suffix=".audio", delete=False) as f:
        f.write(data)
        input_path = f.name

    output_path = input_path + ".wav"
    try:
        if convert_to_wav_ffmpeg(input_path, output_path):
            with open(output_path, "rb") as f:
                return f.read()

        try:
            import soundfile as sf
            import numpy as np

            with io.BytesIO(data) as bio:
                arr, sr = sf.read(bio, dtype="float32")
            if arr.ndim > 1:
                arr = arr.mean(axis=1)
            if sr != 16000:
                num = int(len(arr) * 16000 / sr)
                arr = np.interp(np.linspace(0, len(arr) - 1, num), np.arange(len(arr)), arr)
            arr = (arr * 32767).astype("int16")
            out = io.BytesIO()
            with wave.open(out, "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(16000)
                w.writeframes(arr.tobytes())
            return out.getvalue()
        except Exception:
            pass

        out = io.BytesIO()
        with wave.open(out, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(16000)
            w.writeframes(data)
        return out.getvalue()
    finally:
        for p in (input_path, output_path):
            try:
                os.unlink(p)
            except Exception:
                pass


def read_wav_pcm(wav_bytes):
    """WAV bytes -> (float32 采样, 采样率)。"""
    import numpy as np

    with io.BytesIO(wav_bytes) as bio:
        arr, sr = sf_read(bio)
    if arr.ndim > 1:
        arr = arr.mean(axis=1)
    return arr.astype("float32"), sr


def sf_read(bio):
    import soundfile as sf

    return sf.read(bio, dtype="float32")


def transcribe_array(waveform):
    """一段波形 -> 文本（⭐ textnorm="withitn" ⇒ 带标点）。"""
    # ⚠️ **必须直接传 ndarray，不能传 [ndarray]**：
    #   funasr_onnx 的 load_data 对 list 的解释是「一组 wav 文件路径」
    #   ⇒ 传 list 会让它把数组当路径去 librosa.load ⇒ 抛
    #   "Invalid file: array(...)"（真机踩过）。
    raw = model(waveform, language="auto", textnorm="withitn")
    if not raw:
        return ""
    text = raw[0]
    try:
        text = rich_transcription_postprocess(text)
    except Exception:
        pass
    text = _RICH_TAG.sub("", text).strip()
    # ⭐ rich_transcription_postprocess 会把「句尾标点」去掉一部分 ⇒ 这里补回来。
    if text and text[-1] not in "。，、！？；：.!?;:":
        text += "。"
    return text


def do_asr(audio_data, language=None):
    if not audio_data:
        return {"error": "No audio data"}

    wav_bytes = ensure_wav_bytes(audio_data)

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        f.write(wav_bytes)
        tmp_path = f.name

    try:
        with model_lock:
            t1 = time.time()
            waveform, _sr = read_wav_pcm(wav_bytes)

            texts = []
            segments = None
            if vad is not None:
                try:
                    segments = vad(tmp_path)
                except Exception:
                    segments = None

            if segments:
                for seg_list in segments:
                    for seg in seg_list:
                        start = int(seg[0]) * 16000 // 1000
                        end = int(seg[1]) * 16000 // 1000
                        piece = waveform[start:end]
                        if len(piece) < 1600:
                            continue
                        texts.append(transcribe_array(piece))
            if not texts:
                texts.append(transcribe_array(waveform))

            text = "".join(t for t in texts if t).strip()
            dur = time.time() - t1

        return {
            "text": text,
            "duration": round(dur, 3),
            "model": os.path.basename(MODEL_PATH),
        }
    except Exception as e:
        traceback.print_exc()
        return {"error": str(e)}
    finally:
        try:
            os.unlink(tmp_path)
        except Exception:
            pass


class Handler:
    def __call__(self, environ, start_response):
        method = environ.get("REQUEST_METHOD", "GET")
        path = environ.get("PATH_INFO", "/")

        if method == "OPTIONS":
            start_response(
                "200 OK",
                [
                    ("Access-Control-Allow-Origin", "*"),
                    ("Access-Control-Allow-Methods", "GET, POST, OPTIONS"),
                    ("Access-Control-Allow-Headers", "Content-Type"),
                ],
            )
            return [b""]

        if path == "/" and method == "GET":
            start_response(
                "200 OK",
                [
                    ("Content-Type", "application/json"),
                    ("Access-Control-Allow-Origin", "*"),
                ],
            )
            return [
                json.dumps(
                    {
                        "status": "ok",
                        "model": os.path.basename(MODEL_PATH),
                    }
                ).encode()
            ]

        if path == "/asr" and method == "POST":
            try:
                content_type = environ.get("CONTENT_TYPE", "")
                cl = int(environ.get("CONTENT_LENGTH", 0))
                body = environ["wsgi.input"].read(cl) if cl else b""

                audio_data = b""
                language = None

                if "multipart/form-data" in content_type:
                    boundary = content_type.split("boundary=")[-1].strip().strip('"')
                    boundary_b = ("--" + boundary).encode()
                    parts = body.split(boundary_b)
                    for part in parts:
                        if b"Content-Disposition" in part and (
                            b"filename=" in part
                            or b'name="audio"' in part
                            or b'name="file"' in part
                        ):
                            idx = part.find(b"\\r\\n\\r\\n")
                            if idx != -1:
                                audio_data = part[idx + 4 :].rstrip(b"\\r\\n")
                                break
                        if b'name="language"' in part:
                            idx = part.find(b"\\r\\n\\r\\n")
                            if idx != -1:
                                language = (
                                    part[idx + 4 :]
                                    .rstrip(b"\\r\\n")
                                    .decode("utf-8", errors="ignore")
                                )
                elif "application/json" in content_type:
                    req = json.loads(body)
                    if "audio" in req:
                        audio_data = base64.b64decode(req["audio"])
                    elif "wav" in req:
                        audio_data = base64.b64decode(req["wav"])
                    language = req.get("language")

                if not audio_data:
                    start_response(
                        "400 Bad Request",
                        [
                            ("Content-Type", "application/json"),
                            ("Access-Control-Allow-Origin", "*"),
                        ],
                    )
                    return [json.dumps({"error": "No audio data found"}).encode()]

                result = do_asr(audio_data, language)

                if "error" in result:
                    start_response(
                        "500 Internal Server Error",
                        [
                            ("Content-Type", "application/json"),
                            ("Access-Control-Allow-Origin", "*"),
                        ],
                    )
                    return [json.dumps(result, ensure_ascii=False).encode()]

                start_response(
                    "200 OK",
                    [
                        ("Content-Type", "application/json"),
                        ("Access-Control-Allow-Origin", "*"),
                    ],
                )
                return [json.dumps(result, ensure_ascii=False).encode()]

            except Exception as e:
                traceback.print_exc()
                start_response(
                    "500 Internal Server Error",
                    [
                        ("Content-Type", "application/json"),
                        ("Access-Control-Allow-Origin", "*"),
                    ],
                )
                return [json.dumps({"error": str(e)}).encode()]

        start_response(
            "404 Not Found",
            [
                ("Content-Type", "application/json"),
                ("Access-Control-Allow-Origin", "*"),
            ],
        )
        return [json.dumps({"error": "Not found"}).encode()]


from socketserver import ThreadingMixIn
from wsgiref.simple_server import WSGIServer, make_server


class ThreadedWSGIServer(ThreadingMixIn, WSGIServer):
    daemon_threads = True
    allow_reuse_address = True


handler = Handler()
server = make_server("127.0.0.1", PORT, handler, server_class=ThreadedWSGIServer)
print("[FunASR Bridge] Serving on http://127.0.0.1:%d (multi-threaded)" % PORT, flush=True)
server.serve_forever()
`;
