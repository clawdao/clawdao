/**
 * v1.0.23 — TTS capability routing layer.
 *
 * Resolves the active TTS provider+model via `selectProviderFor`, then
 * delegates to the provider-specific implementation. Falls back to Web
 * Speech API when no provider claims `tts` or when the explicit selection
 * is missing.
 *
 * Adding a new provider: implement `ProviderTtsImplementation` and register
 * it in `TTS_IMPLEMENTATIONS` keyed by `provider.id`.
 */

import {
  selectProviderFor,
  defaultModelFor,
  type Provider,
  type ProviderCapability,
  type ProviderSelection,
} from '@clawdao/shared-utils';

export interface TtsRequest {
  text: string;
  voice?: string;
  speed?: number;
}

export interface TtsResult {
  audio: ArrayBuffer;
  mimeType: string;
  provider: string;
  model: string;
}

export interface ProviderTtsImplementation {
  /** Whether this provider needs an api key passed through. */
  requiresApiKey?: boolean;
  synthesize(req: TtsRequest, provider: Provider, modelId: string, apiKey: string): Promise<TtsResult>;
}

/** Built-in TTS implementations keyed by provider id. */
const TTS_IMPLEMENTATIONS: Record<string, ProviderTtsImplementation> = {
  // OpenAI TTS implementation lives here; in production we'd lazily import
  // it to avoid pulling OpenAI-specific fetch wrappers into the renderer
  // bundle when not needed.
  openai: {
    requiresApiKey: true,
    async synthesize(req, provider, modelId, apiKey) {
      const res = await fetch(`${provider.baseUrl}/audio/speech`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: modelId,
          input: req.text,
          voice: req.voice ?? 'alloy',
          speed: req.speed ?? 1.0,
          response_format: 'mp3',
        }),
      });
      if (!res.ok) {
        throw new Error(`OpenAI TTS failed: ${res.status} ${res.statusText}`);
      }
      const audio = await res.arrayBuffer();
      return { audio, mimeType: 'audio/mpeg', provider: provider.id, model: modelId };
    },
  },
  qwen: {
    requiresApiKey: true,
    async synthesize(req, provider, modelId, apiKey) {
      const res = await fetch(`${provider.baseUrl}/services/aigc/text-to-speech/v1`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: modelId,
          input: { text: req.text },
          parameters: { voice: req.voice ?? 'longxiaochun', format: 'mp3' },
        }),
      });
      if (!res.ok) {
        throw new Error(`Qwen TTS failed: ${res.status} ${res.statusText}`);
      }
      const audio = await res.arrayBuffer();
      return { audio, mimeType: 'audio/mpeg', provider: provider.id, model: modelId };
    },
  },
  volcengine: {
    requiresApiKey: true,
    async synthesize(req, provider, modelId, apiKey) {
      const res = await fetch(`${provider.baseUrl}/audio/tts`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ model: modelId, text: req.text, voice: req.voice ?? 'BV001' }),
      });
      if (!res.ok) {
        throw new Error(`Volcengine TTS failed: ${res.status} ${res.statusText}`);
      }
      const audio = await res.arrayBuffer();
      return { audio, mimeType: 'audio/mpeg', provider: provider.id, model: modelId };
    },
  },
};

/** Look up an env var in either import.meta.env (web) or process.env (node). */
function readEnv(name: string): string {
  try {
    const v = (import.meta as any).env?.[name];
    if (v) return String(v);
  } catch {
    // ignore - not in Vite context
  }
  if (typeof process !== 'undefined' && (process as any).env?.[name]) {
    return String((process as any).env[name]);
  }
  return '';
}

/**
 * Synthesize speech using the user-selected TTS provider.
 *
 * Falls back to a Web Speech placeholder (returns silent audio) when:
 *   - No provider claims `tts`.
 *   - The selected provider has no implementation registered.
 *   - Required API key is missing.
 *
 * Callers that need Web Speech synthesis should use `useTTS` directly;
 * this function's job is to provide a uniform routing contract.
 */
export async function synthesizeSpeech(
  selection: ProviderSelection,
  modelSelection: Partial<Record<ProviderCapability, string>>,
  req: TtsRequest,
): Promise<TtsResult> {
  const provider = selectProviderFor(selection, 'tts');
  if (!provider) {
    return fallbackToWebSpeech(req);
  }
  const impl = TTS_IMPLEMENTATIONS[provider.id];
  if (!impl) {
    return fallbackToWebSpeech(req);
  }
  if (impl.requiresApiKey !== false) {
    const apiKey = readEnv(provider.apiKeyEnv);
    if (!apiKey) {
      return fallbackToWebSpeech(req);
    }
    const modelId = modelSelection.tts ?? defaultModelFor(provider, 'tts');
    return impl.synthesize(req, provider, modelId, apiKey);
  }
  const modelId = modelSelection.tts ?? defaultModelFor(provider, 'tts');
  return impl.synthesize(req, provider, modelId, '');
}

/**
 * Web Speech fallback: returns an empty audio buffer with a marker mime.
 * The caller's `useTTS` hook should detect this and switch to browser
 * SpeechSynthesis instead of trying to play the empty buffer.
 */
function fallbackToWebSpeech(_req: TtsRequest): TtsResult {
  return {
    audio: new ArrayBuffer(0),
    mimeType: 'application/web-speech-fallback',
    provider: 'web-speech',
    model: 'browser-default',
  };
}

/** Test-only export. */
export const __test__ = { TTS_IMPLEMENTATIONS, fallbackToWebSpeech, readEnv };
