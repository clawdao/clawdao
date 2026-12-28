/**
 * Text-to-Speech (TTS) Service
 * Multi-provider TTS support with unified interface.
 */

import { resolveEntryApiKey } from './llm';

export interface TTSProvider {
  id: string;
  name: string;
  requiresApiKey: boolean;
  supportsSsml: boolean;
}

export const TTS_PROVIDERS: TTSProvider[] = [
  { id: 'edge-tts', name: 'Edge TTS (Microsoft Free)', requiresApiKey: false, supportsSsml: false },
  { id: 'web-speech-api', name: 'Web Speech API (Browser)', requiresApiKey: false, supportsSsml: false },
  { id: 'openai', name: 'OpenAI TTS', requiresApiKey: true, supportsSsml: false },
  { id: 'openai-compatible', name: 'OpenAI Compatible', requiresApiKey: true, supportsSsml: false },
  { id: 'aigc-local', name: 'Video Local Model (CosyVoice, etc.)', requiresApiKey: false, supportsSsml: false },
];

export interface TTSOptions {
  provider: string;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  voice?: string;
  speed?: number;
  pitch?: number;
}

/**
 * Synthesize speech from text.
 * Returns an AudioBuffer for playback.
 */
export async function synthesize(text: string, options: TTSOptions): Promise<AudioBuffer> {
  switch (options.provider) {
    case 'edge-tts':
      return synthesizeWithEdgeTTS(text, options);
    case 'openai':
      return synthesizeWithOpenAI(text, options);
    case 'openai-compatible':
      return synthesizeWithOpenAICompatible(text, options);
    case 'aigc-local':
      return synthesizeWithAigcLocal(text, options);
    default:
      throw new Error(`TTS provider "${options.provider}" requires browser synthesis. Use useTTS hook instead.`);
  }
}

// ⭐⭐ plan 197 §29 —— **共享解码 AudioContext**。
//
// 修复前每合成一句就 `new AudioContext()` 且**从不 close** —— 浏览器对
// AudioContext 数量有硬上限（Chromium 6 个 / WKWebView 类似）⇒ 播到第 7 句左右
// 开始 `new AudioContext()` 失败或挂起 ⇒ **回复的后半段没声音**（用户 2026-12-26
// 真机反馈「输出的语音不完整」的另一大根因）。解码只读 ⇒ 全局共享一个。
let sharedDecodeContext: AudioContext | null = null;

/** 共享的解码用 AudioContext（只 decodeAudioData，不接输出节点）。 */
export function getSharedDecodeContext(): AudioContext {
  if (!sharedDecodeContext || sharedDecodeContext.state === 'closed') {
    sharedDecodeContext = new AudioContext();
  }
  return sharedDecodeContext;
}

/** ⚠️ 测试专用：重置共享解码上下文（单测隔离用，生产代码不许调）。 */
export function resetSharedDecodeContextForTests(): void {
  sharedDecodeContext = null;
}

/** 解码任意音频字节（全部 provider 共用同一份上下文，见上）。 */
function decodeAudio(bytes: Uint8Array | ArrayBuffer): Promise<AudioBuffer> {
  const buffer = bytes instanceof Uint8Array
    ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    : bytes;
  return getSharedDecodeContext().decodeAudioData(buffer as ArrayBuffer);
}

/**
 * ⭐ plan 197 §29 —— Edge TTS **瞬态重试**。
 *
 * Rust 侧 `edge_tts_synthesize` 每句新建一条 WebSocket；连续快连会被服务端
 * 重置（真机取证：`tungstenite error: IO error: Connection reset by peer
 * (os error 54)`）。这是**瞬态**故障 —— 稍等重试一次就能成功，不值得为此
 * 把整句降级成浏览器语音（声音突变）或直接丢句。
 */
export const EDGE_TTS_RETRY_DELAY_MS = 400;
export const EDGE_TTS_MAX_ATTEMPTS = 2;

async function synthesizeWithEdgeTTS(text: string, options: TTSOptions): Promise<AudioBuffer> {
  const { invoke } = await import('./tauri');

  // Convert speed (0.5-2.0) to rate percentage (-50% to +100%)
  // speed 1.0 -> rate 0, speed 0.5 -> rate -50, speed 2.0 -> rate +100
  const rate = options.speed !== undefined
    ? Math.round((options.speed - 1.0) * 100)
    : 0;

  const pitch = options.pitch !== undefined ? options.pitch : 0;

  const req = {
    text,
    voiceName: options.voice || 'zh-CN-XiaoxiaoNeural',
    rate,
    pitch,
    volume: 0,
  };

  let lastError: unknown = null;
  for (let attempt = 1; attempt <= EDGE_TTS_MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await invoke<{ audioBase64: string; audioFormat: string }>(
        'edge_tts_synthesize',
        { req },
      );
      const audioBytes = Uint8Array.from(atob(response.audioBase64), (c) => c.charCodeAt(0));
      return await decodeAudio(audioBytes);
    } catch (e) {
      lastError = e;
      if (attempt < EDGE_TTS_MAX_ATTEMPTS) {
        console.warn(`[tts] edge_tts_synthesize failed (attempt ${attempt}), retrying:`, e);
        await new Promise((r) => setTimeout(r, EDGE_TTS_RETRY_DELAY_MS));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * v1.0.23 Provider 4 能力抽象：按 capability 路由 TTS。
 * 解析 activeModelEntryByCapability['speech-synthesis'] → entryId → 调对应 provider。
 * 兜底：Web Speech API（window.speechSynthesis）。
 */
export interface SynthesizeByCapabilityOptions extends Omit<TTSOptions, 'provider'> {
  /** Active ModelEntry id from state.model.activeModelByCapability['speech-synthesis'] */
  entryId?: string | null;
  /** Capabilities of the entry to look up (defaults to ['speech-synthesis']) */
  capabilities?: string[];
  /** Active TTS provider id (e.g. 'qwen', 'openai', 'web-speech-api') — when entryId not set */
  providerHint?: string;
}

/**
 * Pick a TTSProvider id from the activeModelByCapability record.
 * Returns 'web-speech-api' as ultimate fallback.
 */
export function pickTtsProviderId(
  activeModelByCapability: Record<string, string | null>,
  entriesById: Record<string, { id: string; name: string; baseUrl?: string; apiKey?: string; models?: string[] }>
): string {
  const entryId = activeModelByCapability['speech-synthesis'];
  if (!entryId) return 'web-speech-api';
  const entry = entriesById[entryId];
  if (!entry) return 'web-speech-api';
  // Map entry name to TTS provider id
  const name = entry.name.toLowerCase();
  if (name.includes('openai')) return 'openai';
  if (name.includes('qwen') || name.includes('dashscope') || name.includes('通义')) return 'openai-compatible';
  if (name.includes('edge')) return 'edge-tts';
  if (name.includes('cosyvoice') || name.includes('aigc-local') || name.includes('本地')) return 'aigc-local';
  return 'web-speech-api';
}

/**
 * Synthesize speech routed by capability key.
 * Falls back to Web Speech API when no entry is bound.
 */
export async function synthesizeByCapability(
  text: string,
  options: SynthesizeByCapabilityOptions,
  ctx: {
    activeModelByCapability: Record<string, string | null>;
    entriesById: Record<string, { id: string; name: string; baseUrl?: string; apiKey?: string; models?: string[] }>;
  }
): Promise<AudioBuffer> {
  const providerId = options.entryId
    ? options.providerHint ?? pickTtsProviderId(ctx.activeModelByCapability, ctx.entriesById)
    : pickTtsProviderId(ctx.activeModelByCapability, ctx.entriesById);
  const entry = options.entryId ? ctx.entriesById[options.entryId] : null;
  return synthesize(text, {
    provider: providerId,
    apiKey: options.apiKey ?? (entry ? resolveEntryApiKey(entry) : undefined),
    baseUrl: options.baseUrl ?? entry?.baseUrl,
    model: options.model ?? entry?.models?.[0],
    voice: options.voice,
    speed: options.speed,
    pitch: options.pitch,
  });
}

export interface EdgeTTSVoice {
  name: string;
  shortName?: string;
  gender?: string;
  locale?: string;
  friendlyName?: string;
}

export async function getEdgeTTSVoices(): Promise<EdgeTTSVoice[]> {
  const { invoke } = await import('./tauri');
  return await invoke<EdgeTTSVoice[]>('edge_tts_list_voices');
}

async function synthesizeWithOpenAI(text: string, options: TTSOptions): Promise<AudioBuffer> {
  const apiKey = options.apiKey;
  if (!apiKey) throw new Error('OpenAI API key required');

  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: options.model || 'tts-1',
      voice: options.voice || 'alloy',
      input: text,
      speed: options.speed || 1.0,
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`OpenAI TTS failed: ${error}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  return decodeAudio(arrayBuffer);
}

async function synthesizeWithOpenAICompatible(text: string, options: TTSOptions): Promise<AudioBuffer> {
  const apiKey = options.apiKey;
  const baseUrl = options.baseUrl;
  if (!apiKey) throw new Error('API key required');
  if (!baseUrl) throw new Error('Base URL required for OpenAI-compatible provider');

  const response = await fetch(`${baseUrl}/v1/audio/speech`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: options.model || 'tts-1',
      voice: options.voice || 'alloy',
      input: text,
      speed: options.speed || 1.0,
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`TTS failed: ${error}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  return decodeAudio(arrayBuffer);
}

async function synthesizeWithAigcLocal(text: string, options: TTSOptions): Promise<AudioBuffer> {
  const baseUrl = options.baseUrl;
 if (!baseUrl) throw new Error('Base URL required for Video local TTS provider');

  const { synthesizeTTS } = await import('./aigc');
  const ttsResult = await synthesizeTTS(baseUrl, {
    text,
    speaker: options.voice || undefined,
    speed: options.speed,
  });

  if (!ttsResult.audioUrl) {
    throw new Error('Video TTS returned no audio URL');
  }

  // Resolve relative URLs against the base URL
  const audioUrl = new URL(ttsResult.audioUrl, baseUrl).toString();

  // Fetch audio data from local service (localhost typically has no CORS restrictions)
  const audioRes = await fetch(audioUrl);
  if (!audioRes.ok) {
    throw new Error(`Video TTS audio fetch failed: HTTP ${audioRes.status}`);
  }
  const audioArrayBuffer = await audioRes.arrayBuffer();

  return decodeAudio(audioArrayBuffer);
}

/**
 * Check if Web Speech API synthesis is available.
 */
export function isWebSpeechSynthesisSupported(): boolean {
  return 'speechSynthesis' in window;
}

/**
 * Get list of available voices.
 */
export function getAvailableVoices(): SpeechSynthesisVoice[] {
  if (!window.speechSynthesis) return [];
  return window.speechSynthesis.getVoices();
}

/**
 * Speak text using browser's Web Speech API.
 */
export function speakWithWebSpeech(
  text: string,
  options?: {
    voice?: SpeechSynthesisVoice;
    rate?: number;
    pitch?: number;
    volume?: number;
    onStart?: () => void;
    onEnd?: () => void;
    onError?: (error: Error) => void;
  }
): void {
  if (!window.speechSynthesis) {
    options?.onError?.(new Error('Web Speech API not supported'));
    return;
  }

  // Cancel any ongoing speech
  window.speechSynthesis.cancel();

  const utterance = new SpeechSynthesisUtterance(text);
  if (options?.voice) utterance.voice = options.voice;
  if (options?.rate) utterance.rate = options.rate;
  if (options?.pitch) utterance.pitch = options.pitch;
  if (options?.volume) utterance.volume = options.volume;

  utterance.onstart = () => options?.onStart?.();
  utterance.onend = () => options?.onEnd?.();
  utterance.onerror = (e) => options?.onError?.(new Error(e.error));

  window.speechSynthesis.speak(utterance);
}

/**
 * Stop current speech.
 */
export function stopSpeech(): void {
  if (window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
}
