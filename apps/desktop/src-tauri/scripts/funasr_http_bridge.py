#!/usr/bin/env python3
"""
FunASR HTTP Bridge — Standard HTTP API for AIGC Panel local model.
Uses locally cached FunASR models (no network download needed).
Supports multiple audio input formats via ffmpeg or soundfile.

Architecture (inspired by AIGC Panel):
- ThreadingWSGIServer: handles concurrent HTTP connections (ping + asr)
- model_lock: serializes ASR inference (model.generate is not thread-safe)
- CORS headers: allows browser direct access (fallback path)

Usage: python funasr_http_bridge.py --port <port> [model_path]
"""
import sys, os, json, io, tempfile, wave, base64, time, traceback, subprocess, shutil, threading, argparse
from queue import Queue, Empty

BASE = os.path.dirname(os.path.abspath(__file__))
# Add model dir (contains funasr package) and site-packages
sys.path.insert(0, BASE)
for sp in ["_aienv/lib/python3.10/site-packages"]:
    p = os.path.join(BASE, sp)
    if os.path.isdir(p):
        sys.path.insert(0, p)

# Point ModelScope cache to local models
os.environ.setdefault("MODELSCOPE_CACHE", os.path.join(BASE, "_cache", "modelscope"))

parser = argparse.ArgumentParser()
parser.add_argument("--port", type=int, default=10095)
parser.add_argument("model_path", nargs="?", default=os.path.join(
    BASE, "_cache", "modelscope", "models", "iic",
    "speech_paraformer-large-vad-punc_asr_nat-zh-cn-16k-common-vocab8404-pytorch"
))
args = parser.parse_args()

PORT = args.port
MODEL_PATH = args.model_path

print(f"[FunASR Bridge] Port={PORT} Model={MODEL_PATH}", flush=True)

# Check model exists
if not os.path.isdir(MODEL_PATH):
    print(f"[ERROR] Model path not found: {MODEL_PATH}", flush=True)
    sys.exit(1)

from funasr import AutoModel

# Load model (paraformer-large-vad-punc already bundles VAD + PUNC)
print("[FunASR Bridge] Loading model...", flush=True)
t0 = time.time()
model = AutoModel(
    model=MODEL_PATH,
    device="cpu",
    disable_update=True,
)
print(f"[FunASR Bridge] Model loaded in {time.time()-t0:.1f}s", flush=True)

# Detect ffmpeg availability
FFMPEG = shutil.which("ffmpeg")
if FFMPEG:
    print(f"[FunASR Bridge] ffmpeg found: {FFMPEG}", flush=True)
else:
    print("[FunASR Bridge] ffmpeg not found, falling back to soundfile", flush=True)

# Thread-safe lock for model inference (model.generate is NOT thread-safe)
model_lock = threading.Lock()

# Simple task queue for ordered processing
# Each item: (audio_bytes, language, result_event)
task_queue = Queue()


def convert_to_wav_ffmpeg(input_path: str, output_path: str) -> bool:
    """Convert any audio to 16kHz mono WAV using ffmpeg."""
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


def ensure_wav_bytes(data: bytes) -> bytes:
    """Convert any audio bytes to 16kHz mono WAV."""
    # Already a RIFF WAV?
    if data[:4] == b'RIFF' and data[8:12] == b'WAVE':
        return data

    # Write input to temp file
    with tempfile.NamedTemporaryFile(suffix=".audio", delete=False) as f:
        f.write(data)
        input_path = f.name

    output_path = input_path + ".wav"
    try:
        # Try ffmpeg first (supports almost everything including webm/opus)
        if convert_to_wav_ffmpeg(input_path, output_path):
            with open(output_path, "rb") as f:
                return f.read()

        # Fallback to soundfile (supports wav, flac, ogg, etc.)
        try:
            import soundfile as sf
            import numpy as np
            with io.BytesIO(data) as bio:
                arr, sr = sf.read(bio, dtype="float32")
            if arr.ndim > 1:
                arr = arr.mean(axis=1)
            if sr != 16000:
                num = int(len(arr) * 16000 / sr)
                arr = np.interp(np.linspace(0, len(arr)-1, num), np.arange(len(arr)), arr)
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

        # Last resort: assume raw PCM 16kHz 16bit mono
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


def do_asr(audio_data: bytes, language: str = None) -> dict:
    """Perform ASR with thread-safe model access."""
    if not audio_data:
        return {"error": "No audio data"}

    wav_bytes = ensure_wav_bytes(audio_data)

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        f.write(wav_bytes)
        tmp_path = f.name

    try:
        # Serialize access to model.generate() — it is NOT thread-safe
        with model_lock:
            t1 = time.time()
            result = model.generate(input=tmp_path, batch_size_s=300)
            dur = time.time() - t1

        text = ""
        if result and len(result) > 0:
            if isinstance(result[0], dict):
                text = result[0].get("text", "")
            else:
                text = str(result[0])

        return {
            "text": text,
            "duration": round(dur, 3),
            "model": os.path.basename(MODEL_PATH)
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

        # CORS preflight
        if method == "OPTIONS":
            start_response("200 OK", [
                ("Access-Control-Allow-Origin", "*"),
                ("Access-Control-Allow-Methods", "GET, POST, OPTIONS"),
                ("Access-Control-Allow-Headers", "Content-Type"),
            ])
            return [b""]

        if path == "/" and method == "GET":
            start_response("200 OK", [
                ("Content-Type", "application/json"),
                ("Access-Control-Allow-Origin", "*"),
            ])
            return [json.dumps({
                "status": "ok",
                "model": os.path.basename(MODEL_PATH),
                "queued": task_queue.qsize(),
            }).encode()]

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
                        if b'Content-Disposition' in part and (b'filename=' in part or b'name="audio"' in part or b'name="file"' in part):
                            idx = part.find(b"\r\n\r\n")
                            if idx != -1:
                                audio_data = part[idx+4:].rstrip(b"\r\n")
                                break
                        if b'name="language"' in part:
                            idx = part.find(b"\r\n\r\n")
                            if idx != -1:
                                language = part[idx+4:].rstrip(b"\r\n").decode('utf-8', errors='ignore')
                elif "application/json" in content_type:
                    req = json.loads(body)
                    if "audio" in req:
                        audio_data = base64.b64decode(req["audio"])
                    elif "wav" in req:
                        audio_data = base64.b64decode(req["wav"])
                    language = req.get("language")

                if not audio_data:
                    start_response("400 Bad Request", [
                        ("Content-Type", "application/json"),
                        ("Access-Control-Allow-Origin", "*"),
                    ])
                    return [json.dumps({"error": "No audio data found"}).encode()]

                # Perform ASR with lock protection
                result = do_asr(audio_data, language)

                if "error" in result:
                    start_response("500 Internal Server Error", [
                        ("Content-Type", "application/json"),
                        ("Access-Control-Allow-Origin", "*"),
                    ])
                    return [json.dumps(result, ensure_ascii=False).encode()]

                start_response("200 OK", [
                    ("Content-Type", "application/json"),
                    ("Access-Control-Allow-Origin", "*"),
                ])
                return [json.dumps(result, ensure_ascii=False).encode()]

            except Exception as e:
                traceback.print_exc()
                start_response("500 Internal Server Error", [
                    ("Content-Type", "application/json"),
                    ("Access-Control-Allow-Origin", "*"),
                ])
                return [json.dumps({"error": str(e)}).encode()]

        start_response("404 Not Found", [
            ("Content-Type", "application/json"),
            ("Access-Control-Allow-Origin", "*"),
        ])
        return [json.dumps({"error": "Not found"}).encode()]


from socketserver import ThreadingMixIn
from wsgiref.simple_server import WSGIServer, make_server


class ThreadedWSGIServer(ThreadingMixIn, WSGIServer):
    """Multi-threaded WSGI server to handle concurrent requests."""
    daemon_threads = True
    allow_reuse_address = True


handler = Handler()
server = make_server("127.0.0.1", PORT, handler, server_class=ThreadedWSGIServer)
print(f"[FunASR Bridge] Serving on http://127.0.0.1:{PORT} (multi-threaded)", flush=True)
server.serve_forever()
