/**
 * services/voice/omniAudio.ts —— 端侧全双工语音的**音频面**。
 *
 * 与既有 `useAudioRecorder` / `audio-player.ts` 不复用，因为协议不同：
 * - 上行不是 MediaRecorder 的 webm 容器，而是 16 kHz float32 PCM 20 ms 块；
 * - 下行不是「整句合成后播放」，而是 24 kHz float32 PCM delta 连续流式播放；
 *   句子之间不 cancel，从根上消除降级朗读的句间卡顿。
 *
 * 职责拆分：
 * - `OmniMicCapture`：采集 + 重采样 + 电平；
 * - `OmniStreamPlayer`：流式排程播放 + 立即打断。
 */

import {
  OMNI_CAPTURE_CHUNK_MS,
  OMNI_INPUT_SAMPLE_RATE,
  OMNI_OUTPUT_SAMPLE_RATE,
  pcmRms,
} from './omniPcm';

/** 麦克风采集器配置。 */
export interface OmniMicCaptureOptions {
  /** 20 ms/块的 16 kHz float32 PCM。 */
  onChunk: (chunk: Float32Array) => void;
  /** RMS 电平（0..1），驱动录音条。 */
  onLevel?: (level: number) => void;
}

/** 线性重采样（输入采样率 → 16 kHz），保留直流与包络。 */
export function resampleTo16k(input: Float32Array, inputRate: number): Float32Array {
  if (inputRate === OMNI_INPUT_SAMPLE_RATE || input.length === 0) return input;
  const ratio = inputRate / OMNI_INPUT_SAMPLE_RATE;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const src = i * ratio;
    const i0 = Math.min(input.length - 1, Math.floor(src));
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = src - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}

/** 把重采样后的流切成固定 20 ms 块（不足 20 ms 的尾块留在 buffer 等下一帧）。 */
export function splitPcmChunks(
  buffer: Float32Array,
  chunkSamples: number,
): { chunks: Float32Array[]; remainder: Float32Array } {
  const count = Math.floor(buffer.length / chunkSamples);
  const chunks: Float32Array[] = [];
  for (let i = 0; i < count; i++) {
    chunks.push(buffer.subarray(i * chunkSamples, (i + 1) * chunkSamples));
  }
  return { chunks, remainder: buffer.subarray(count * chunkSamples) };
}

/** 20 ms @ 16 kHz 的采样数。 */
export const OMNI_CAPTURE_CHUNK_SAMPLES = Math.round(
  (OMNI_INPUT_SAMPLE_RATE * OMNI_CAPTURE_CHUNK_MS) / 1000,
);

/** 实时麦克风采集器（常驻开麦，直到会话结束）。 */
export class OmniMicCapture {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private remainder = new Float32Array(0);

  // ⭐ 非 readonly：外部可在预启动后替换回调（见 setHandlers）。
  constructor(private options: OmniMicCaptureOptions) {}

  /**
   * 外部预启动后替换回调 —— 全双工会话接管一条**已在用户手势任务里开好的**麦克风时用
   * （WebKit 的 getUserMedia 必须由手势直接驱动，plan 197 §26）。
   */
  setHandlers(onChunk: (chunk: Float32Array) => void, onLevel?: (level: number) => void): void {
    this.options.onChunk = onChunk;
    this.options.onLevel = onLevel;
  }

  async start(): Promise<void> {
    if (this.stream) return;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (e) {
      // 打上阶段标签，便于与 WS 安全错误区分（plan 197 §27）。
      throw new Error(`[omni-mic] ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
    }
    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    // ScriptProcessor 在 WKWebView / 内置浏览器中比 AudioWorklet 外部文件更稳定。
    const processor = ctx.createScriptProcessor(2048, 1, 1);
    processor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const resampled = resampleTo16k(input, ev.inputBuffer.sampleRate);
      const combined = new Float32Array(this.remainder.length + resampled.length);
      combined.set(this.remainder, 0);
      combined.set(resampled, this.remainder.length);
      const { chunks, remainder } = splitPcmChunks(combined, OMNI_CAPTURE_CHUNK_SAMPLES);
      this.remainder = remainder.slice();
      for (const chunk of chunks) {
        this.options.onLevel?.(pcmRms(chunk));
        this.options.onChunk(chunk);
      }
    };
    // 必须连到 destination，否则部分 WebKit 不会驱动 onaudioprocess。
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);

    this.stream = stream;
    this.ctx = ctx;
    this.source = source;
    this.processor = processor;
  }

  stop(): void {
    try {
      this.processor?.disconnect();
      this.source?.disconnect();
    } catch {
      // 已断开
    }
    this.processor = null;
    this.source = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.remainder = new Float32Array(0);
  }
}

/** 24 kHz float32 PCM 流式播放器（无句间 cancel，支持立即打断）。 */
export class OmniStreamPlayer {
  private ctx: AudioContext | null = null;
  private nextStart = 0;
  private sources = new Set<AudioBufferSourceNode>();

  private getContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioContext({ sampleRate: OMNI_OUTPUT_SAMPLE_RATE });
      this.nextStart = 0;
    }
    return this.ctx;
  }

  /** 排程播放一段 24 kHz float32 PCM；段与段之间严丝合缝，不出现浏览器合成的空档。 */
  enqueue(samples: Float32Array): void {
    if (samples.length === 0) return;
    const ctx = this.getContext();
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const buffer = ctx.createBuffer(1, samples.length, OMNI_OUTPUT_SAMPLE_RATE);
    buffer.getChannelData(0).set(samples);
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(ctx.destination);
    const startAt = Math.max(ctx.currentTime, this.nextStart);
    node.start(startAt);
    this.nextStart = startAt + buffer.duration;
    this.sources.add(node);
    node.onended = () => {
      this.sources.delete(node);
    };
  }

  /** 立即打断：停掉所有已排程 / 正在播的音源，清空排队。 */
  stop(): void {
    for (const node of this.sources) {
      try {
        node.stop();
      } catch {
        // 已播完
      }
    }
    this.sources.clear();
    this.nextStart = 0;
  }
}
