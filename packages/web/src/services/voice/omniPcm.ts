/**
 * services/voice/omniPcm.ts —— MiniCPM-o / llama.cpp-omni WS 协议的 PCM 编解码纯函数。
 *
 * 协议实测（plan 197 A1，2026-12-25）：
 * - 上行 `input.append.input.audio`：16 kHz 单声道 **float32 LE** PCM 的 base64；
 * - 下行 `response.output.delta(kind=audio).audio`：24 kHz 单声道 **float32 LE** PCM 的 base64。
 *
 * 注意不是 int16、也不是 WAV 容器 —— 服务端 `b64_to_float32_pcm()` 直接
 * `reinterpret_cast<const float*>`，因此字节序必须与本机一致（小端）。
 */

/** 上行采样率（APM 编码器要求 16 kHz）。 */
export const OMNI_INPUT_SAMPLE_RATE = 16000;
/** 下行采样率（Token2Wav 输出 24 kHz）。 */
export const OMNI_OUTPUT_SAMPLE_RATE = 24000;
/** 麦克风采集块时长（20 ms = 320 采样）。 */
export const OMNI_CAPTURE_CHUNK_MS = 20;
/** 服务端 prefill 的最佳音频块时长（1 秒，A0 实测）。 */
export const OMNI_PREFILL_CHUNK_MS = 1000;

/** float32 LE PCM → base64（分块避免 `String.fromCharCode(...bytes)` 栈溢出）。 */
export function float32ToBase64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  const slice = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += slice) {
    binary += String.fromCharCode(...bytes.subarray(i, i + slice));
  }
  return btoa(binary);
}

/** base64 → float32 LE PCM（字节数必须是 4 的倍数）。 */
export function base64ToFloat32(b64: string): Float32Array {
  const binary = atob(b64);
  if (binary.length % 4 !== 0) {
    throw new Error(`非法 float32 PCM base64：字节数 ${binary.length} 不是 4 的倍数`);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Float32Array(bytes.buffer);
}

/**
 * float32 PCM（-1..1）→ int16 PCM —— 舞台口型的契约（live-studio `stage/audio`
 * 收 int16 base64，见 `livestudioClient.pcmInt16ToBase64`）。
 * 逐样本钳位，正负半轴分开缩放（-32768 / 32767），不溢出。
 */
export function float32ToPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = Math.round(s < 0 ? s * 32768 : s * 32767);
  }
  return out;
}

/** 计算 PCM 帧的 RMS 电平（0..1，用于录音条与 VAD）。 */
export function pcmRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}
