/**
 * services/voice/omniUtterance.ts —— 全双工模式下「用户说的话」的分句与转写前置。
 *
 * ## 为什么需要它（用户 2026-12-26 真机反馈）
 *
 * 全双工（llama.cpp-omni / ModelBest 实时）**下行只回传模型自己的 text / audio**，
 * 不提供用户说话的转写（plan 197 §32 已登记为硬限制）。于是用户对「老板」说的指令
 * 永远进不了当前会话 —— 只有「模型自称办不了」那一小撮会被启发式转交。
 *
 * ⇒ 用户拍板：**复用全双工同一路麦克风 PCM**（`omniDuplex` 已持有 16 kHz float32
 *   20 ms 块），按电平切出用户的一句话，再交给已配置的 STT（`services/stt.ts`
 *   的 `transcribe()`）转写，识别文本由宿主发进当前 CEO 会话。
 *
 * 本模块只做确定性部分（无 React / 无 DOM 依赖，便于单测）：
 * - `encodeWavPcm16()`：float32 PCM → 单声道 16-bit WAV Blob（`transcribe` 要 Blob）；
 * - `canTranscribeUtterance()`：当前 STT provider 能否对整段音频转写；
 * - `createOmniUtteranceSegmenter()`：按电平切句（持续发声才算开口，静音结尾才交出去）。
 *
 * ⚠️ 回声：模型播报期间**一律不收集**（`setModelSpeaking(true)`），播报结束后
 *    还留一段 `echoGuardMs` 的冷却（尾音 / 混响），与 omniDuplex 的 barge-in
 *    同一条口径。
 */

import { pcmRms, OMNI_INPUT_SAMPLE_RATE } from './omniPcm';

/** 开口电平门槛（与 omniDuplex 的 barge-in 门槛同量级）。 */
export const OMNI_UTTERANCE_RMS = 0.03;
/** 持续超过门槛多久才算「开口」（挡单帧噪声）。 */
export const OMNI_UTTERANCE_SPEECH_HOLD_MS = 120;
/** 静音多久算「一句说完」。 */
export const OMNI_UTTERANCE_SILENCE_MS = 700;
/** 太短（< 300ms）的句子按噪声丢弃。 */
export const OMNI_UTTERANCE_MIN_MS = 300;
/** 单句最长（超过就强制切出，避免一直攒）。 */
export const OMNI_UTTERANCE_MAX_MS = 15_000;
/** 模型停止播报后的回声冷却。 */
export const OMNI_UTTERANCE_ECHO_GUARD_MS = 400;

/** 能把整段音频（Blob）转写成功的 provider（与 `services/stt.ts` 的 `transcribe()` 对齐）。 */
const BLOB_TRANSCRIBE_PROVIDERS = new Set(['funasr-local', 'openai', 'openai-compatible']);

/**
 * 当前配置的 STT provider 能否对一段 WAV Blob 做转写。
 * `web-speech-api` 只能流式，`transcribe()` 对它直接抛错 ⇒ 调用方不该发起。
 */
export function canTranscribeUtterance(provider: string | undefined): boolean {
  return !!provider && BLOB_TRANSCRIBE_PROVIDERS.has(provider);
}

/** 把 float32 单声道 PCM 编码成 16-bit WAV Blob（`transcribe()` 的入参形状）。 */
export function encodeWavPcm16(
  samples: Float32Array,
  sampleRate: number = OMNI_INPUT_SAMPLE_RATE,
): Blob {
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk 大小
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // 单声道
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byteRate
  view.setUint16(32, 2, true); // blockAlign
  view.setUint16(34, 16, true); // bitsPerSample
  ascii(36, 'data');
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export interface OmniUtteranceSegmenterOptions {
  /** 一句话结束（或到达上限）时交出这一句的 PCM。 */
  onUtterance: (pcm: Float32Array) => void;
  sampleRate?: number;
  threshold?: number;
  speechHoldMs?: number;
  silenceMs?: number;
  minMs?: number;
  maxMs?: number;
  echoGuardMs?: number;
}

export interface OmniUtteranceSegmenter {
  /** 喂一块 20 ms PCM。 */
  push(chunk: Float32Array): void;
  /** 模型开始 / 停止播报（播报期间与之后一段冷却内不收集）。 */
  setModelSpeaking(speaking: boolean): void;
  /** 丢弃当前正在攒的句子（切会话 / 出错）。 */
  reset(): void;
  /** 是否正在攒一句话（供测试与诊断）。 */
  isCapturing(): boolean;
}

/** 电平切句器：持续发声 ⇒ 开口；持续静音 ⇒ 一句话结束。 */
export function createOmniUtteranceSegmenter(
  options: OmniUtteranceSegmenterOptions,
): OmniUtteranceSegmenter {
  const sampleRate = options.sampleRate ?? OMNI_INPUT_SAMPLE_RATE;
  const threshold = options.threshold ?? OMNI_UTTERANCE_RMS;
  const speechHoldMs = options.speechHoldMs ?? OMNI_UTTERANCE_SPEECH_HOLD_MS;
  const silenceLimitMs = options.silenceMs ?? OMNI_UTTERANCE_SILENCE_MS;
  const minMs = options.minMs ?? OMNI_UTTERANCE_MIN_MS;
  const maxMs = options.maxMs ?? OMNI_UTTERANCE_MAX_MS;
  const echoGuardMs = options.echoGuardMs ?? OMNI_UTTERANCE_ECHO_GUARD_MS;

  let modelSpeaking = false;
  /** 回声冷却剩余毫秒（按喂进来的音频时长扣减，不依赖挂钟 ⇒ 可确定性单测）。 */
  let echoRemainingMs = 0;
  let capturing = false;
  let speechRunMs = 0;
  let silenceMs = 0;
  let utteranceMs = 0;
  /** 这一句里**超过门槛**的音频时长（静音不算）—— 太短的按噪声丢弃。 */
  let voicedMs = 0;
  let pre: Float32Array[] = [];
  let buffered: Float32Array[] = [];

  const resetCapture = (): void => {
    capturing = false;
    speechRunMs = 0;
    silenceMs = 0;
    utteranceMs = 0;
    voicedMs = 0;
    pre = [];
    buffered = [];
  };

  const concat = (chunks: Float32Array[]): Float32Array => {
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Float32Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  };

  const flush = (): void => {
    const pcm = concat(buffered);
    const tooShort = voicedMs < minMs;
    resetCapture();
    if (!tooShort && pcm.length > 0) options.onUtterance(pcm);
  };

  return {
    push(chunk: Float32Array): void {
      if (!chunk || chunk.length === 0) return;
      const chunkMs = (chunk.length / sampleRate) * 1000;

      if (modelSpeaking) {
        resetCapture();
        return;
      }
      if (echoRemainingMs > 0) {
        echoRemainingMs = Math.max(0, echoRemainingMs - chunkMs);
        resetCapture();
        return;
      }

      const loud = pcmRms(chunk) >= threshold;

      if (!capturing) {
        if (!loud) {
          speechRunMs = 0;
          pre = [];
          return;
        }
        speechRunMs += chunkMs;
        pre.push(chunk);
        // 前缀音频有界（最多攒住 hold 窗口 + 一点余量）
        if (pre.length > Math.ceil((speechHoldMs * 2) / Math.max(chunkMs, 1))) pre.shift();
        if (speechRunMs < speechHoldMs) return;
        capturing = true;
        buffered = pre;
        utteranceMs = 0;
        for (const c of buffered) utteranceMs += (c.length / sampleRate) * 1000;
        voicedMs = utteranceMs;
        pre = [];
        silenceMs = 0;
        if (utteranceMs >= maxMs) flush();
        return;
      }

      buffered.push(chunk);
      utteranceMs += chunkMs;
      if (loud) {
        voicedMs += chunkMs;
        silenceMs = 0;
      } else {
        silenceMs += chunkMs;
      }
      if (silenceMs >= silenceLimitMs || utteranceMs >= maxMs) flush();
    },

    setModelSpeaking(speaking: boolean): void {
      if (speaking) {
        modelSpeaking = true;
        echoRemainingMs = 0;
      } else if (modelSpeaking) {
        modelSpeaking = false;
        echoRemainingMs = echoGuardMs;
      }
      resetCapture();
    },

    reset(): void {
      resetCapture();
      echoRemainingMs = 0;
    },

    isCapturing: () => capturing,
  };
}
