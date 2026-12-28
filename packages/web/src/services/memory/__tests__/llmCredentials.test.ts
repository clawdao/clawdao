/**
 * services/memory/__tests__/llmCredentials.test.ts — Layer 1.
 *
 * Locks the shared credential resolution used by the memory pipelines
 * (cron session-extract sweep, cron/manual daily consolidate, manual
 * session-end extraction). Regression guard: the automated paths used to
 * call the scripts with NO credentials, silently no-oping against the
 * hardcoded Anthropic default.
 */

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../llm', () => ({
  // Mirror the real lookup order (registry first, legacy field fallback) with
  // a simple pass-through so tests can assert which entry was resolved.
  resolveEntryApiKey: (entry: { apiKey?: string }) => entry.apiKey,
}));

import { resolveLlmCredentials } from '../llmCredentials';
import type { ModelState } from '../../../store/modelSlice';

function makeState(entries: Array<Record<string, unknown>>, activeLlm: string | null = null): ModelState {
  return {
    entries: entries as unknown as ModelState['entries'],
    activeModelIds: { llm: activeLlm, stt: null, tts: null, vision: null, image: null },
    activeModelByCapability: {},
    validationStatus: {},
  };
}

describe('resolveLlmCredentials', () => {
  it('returns null when there is no model state or no entries', () => {
    expect(resolveLlmCredentials(undefined)).toBeNull();
    expect(resolveLlmCredentials(makeState([]))).toBeNull();
  });

  it('returns null when no enabled llm entry exists', () => {
    const state = makeState([
      { id: 'a', type: 'llm', enabled: false, name: 'Kimi', models: ['k3'], apiKey: 'sk-a' },
      { id: 'b', type: 'stt', enabled: true, name: 'Whisper', models: ['w1'], apiKey: 'sk-b' },
    ]);
    expect(resolveLlmCredentials(state)).toBeNull();
  });

  it('prefers the active llm entry when it is enabled', () => {
    const state = makeState(
      [
        { id: 'a', type: 'llm', enabled: true, name: 'Kimi', models: ['k3'], apiKey: 'sk-a' },
        { id: 'b', type: 'llm', enabled: true, name: 'DeepSeek', models: ['ds1'], defaultModel: 'ds-chat', apiKey: 'sk-b' },
      ],
      'b',
    );
    expect(resolveLlmCredentials(state)).toEqual({
      provider: 'DeepSeek',
      model: 'ds-chat',
      apiKey: 'sk-b',
      baseUrl: undefined,
      api: undefined,
    });
  });

  it('falls back to the first enabled llm entry when no active is pinned', () => {
    const state = makeState([
      { id: 'a', type: 'llm', enabled: false, name: 'Off', models: ['x'], apiKey: 'sk-x' },
      { id: 'b', type: 'llm', enabled: true, name: 'Kimi', models: ['k3'], apiKey: 'sk-b' },
    ]);
    expect(resolveLlmCredentials(state)).toEqual({
      provider: 'Kimi',
      model: 'k3',
      apiKey: 'sk-b',
      baseUrl: undefined,
      api: undefined,
    });
  });

  it('carries baseUrl + api for custom/local providers (ollama regression)', () => {
    const state = makeState([
      {
        id: 'ol', type: 'llm', enabled: true, name: 'ollama (local)',
        models: ['qwen2.5'], baseUrl: 'http://127.0.0.1:11434/v1',
        api: 'openai-completions',
      },
    ]);
    expect(resolveLlmCredentials(state)).toEqual({
      provider: 'ollama (local)',
      model: 'qwen2.5',
      apiKey: undefined,
      baseUrl: 'http://127.0.0.1:11434/v1',
      api: 'openai-completions',
    });
  });

  it('falls back to localUrl for legacy local entries', () => {
    const state = makeState([
      {
        id: 'ol', type: 'llm', enabled: true, name: 'ollama (local)',
        models: ['llama3'], localUrl: 'http://localhost:11434/v1',
      },
    ]);
    expect(resolveLlmCredentials(state)?.baseUrl).toBe('http://localhost:11434/v1');
  });

  it('returns null when the pinned active entry is disabled (parity with the manual path)', () => {
    const state = makeState(
      [
        { id: 'a', type: 'llm', enabled: false, name: 'Kimi', models: ['k3'], apiKey: 'sk-a' },
        { id: 'b', type: 'llm', enabled: true, name: 'DeepSeek', models: ['ds1'], apiKey: 'sk-b' },
      ],
      'a',
    );
    expect(resolveLlmCredentials(state)).toBeNull();
  });

  it('uses defaultModel over models[0] when both are present', () => {
    const state = makeState([
      { id: 'a', type: 'llm', enabled: true, name: 'Kimi', models: ['k3', 'k2'], defaultModel: 'k2', apiKey: 'sk-a' },
    ]);
    expect(resolveLlmCredentials(state)?.model).toBe('k2');
  });
});
