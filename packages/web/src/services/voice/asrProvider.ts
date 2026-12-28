/**
 * v1.0.23 — ASR capability routing layer.
 *
 * Resolves the active ASR provider+model via `selectProviderFor`, then
 * delegates to the provider-specific implementation. Falls back to Web
 * Speech recognition when no provider claims `asr` or when the API key
 * is missing.
 */

import {
  selectProviderFor,
  defaultModelFor,
  type Provider,
  type ProviderCapability,
  type ProviderSelection,
} from '@clawdao/shared-utils';

export interface AsrRequest {
  /** Raw audio bytes (WAV/MP3/WebM). */
  audio: ArrayBuffer;
  mimeType: string;
  language?: string;
}

export interface AsrResult {
  text: string;
  language?: string;
  provider: string;
  model: string;
}

export interface ProviderAsrImplementation {
  requiresApiKey?: boolean;
  transcribe(req: AsrRequest, provider: Provider, modelId: string, apiKey: string): Promise<AsrResult>;
}

const ASR_IMPLEMENTATIONS: Record<string, ProviderAsrImplementation> = {
  openai: {
    requiresApiKey: true,
    async transcribe(req, provider, modelId, apiKey) {
      const form = new FormData();
      const blob = new Blob([req.audio], { type: req.mimeType });
      form.append('file', blob, 'audio.webm');
      form.append('model', modelId);
      if (req.language) form.append('language', req.language);
      const res = await fetch(`${provider.baseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
      });
      if (!res.ok) {
        throw new Error(`OpenAI ASR failed: ${res.status} ${res.statusText}`);
      }
      const data = (await res.json()) as { text: string };
      return { text: data.text, language: req.language, provider: provider.id, model: modelId };
    },
  },
  qwen: {
    requiresApiKey: true,
    async transcribe(req, provider, modelId, apiKey) {
      const base64Audio = arrayBufferToBase64(req.audio);
      const res = await fetch(`${provider.baseUrl}/services/aigc/speech-recognition/v1`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: modelId,
          input: { audio: base64Audio, format: req.mimeType },
          parameters: req.language ? { language: req.language } : {},
        }),
      });
      if (!res.ok) {
        throw new Error(`Qwen ASR failed: ${res.status} ${res.statusText}`);
      }
      const data = (await res.json()) as { output?: { text?: string } };
      return {
        text: data.output?.text ?? '',
        language: req.language,
        provider: provider.id,
        model: modelId,
      };
    },
  },
  volcengine: {
    requiresApiKey: true,
    async transcribe(req, provider, modelId, apiKey) {
      const base64Audio = arrayBufferToBase64(req.audio);
      const res = await fetch(`${provider.baseUrl}/audio/asr`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ model: modelId, audio: base64Audio, format: req.mimeType }),
      });
      if (!res.ok) {
        throw new Error(`Volcengine ASR failed: ${res.status} ${res.statusText}`);
      }
      const data = (await res.json()) as { text: string };
      return { text: data.text, language: req.language, provider: provider.id, model: modelId };
    },
  },
};

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  // Works in both browser and node (Node 16+ globalThis.btoa is not present;
  // fall back to Buffer when available).
  const bytes = new Uint8Array(buffer);
  if (typeof btoa === 'function') {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  throw new Error('No base64 encoder available');
}

function readEnv(name: string): string {
  try {
    const v = (import.meta as any).env?.[name];
    if (v) return String(v);
  } catch {
    // not in Vite context
  }
  if (typeof process !== 'undefined' && (process as any).env?.[name]) {
    return String((process as any).env[name]);
  }
  return '';
}

export async function transcribeAudio(
  selection: ProviderSelection,
  modelSelection: Partial<Record<ProviderCapability, string>>,
  req: AsrRequest,
): Promise<AsrResult> {
  const provider = selectProviderFor(selection, 'asr');
  if (!provider) {
    return fallbackToWebSpeech(req);
  }
  const impl = ASR_IMPLEMENTATIONS[provider.id];
  if (!impl) {
    return fallbackToWebSpeech(req);
  }
  if (impl.requiresApiKey !== false) {
    const apiKey = readEnv(provider.apiKeyEnv);
    if (!apiKey) {
      return fallbackToWebSpeech(req);
    }
    const modelId = modelSelection.asr ?? defaultModelFor(provider, 'asr');
    return impl.transcribe(req, provider, modelId, apiKey);
  }
  const modelId = modelSelection.asr ?? defaultModelFor(provider, 'asr');
  return impl.transcribe(req, provider, modelId, '');
}

function fallbackToWebSpeech(req: AsrRequest): AsrResult {
  return {
    text: '',
    language: req.language,
    provider: 'web-speech',
    model: 'browser-default',
  };
}

export const __test__ = { ASR_IMPLEMENTATIONS, fallbackToWebSpeech, arrayBufferToBase64 };
