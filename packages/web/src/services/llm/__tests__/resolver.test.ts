/**
 * modelResolver.test.ts — resolveModelConfig() unit tests.
 *
 * Regression coverage for the 2026-08-20 stale-model-pin bug: after a
 * provider switch, the CEO record's modelName can still hold a model id
 * from the previous entry ("k3-256k" on a minimax entry). Forwarding
 * that pair produced an unresolvable sidecar pin, which then silently
 * resurrected the on-disk session's historical model (deepseek).
 * The resolver must reject a ceo.modelName that doesn't belong to the
 * resolved entry and fall back to entry.defaultModel.
 */
import { describe, it, expect } from 'vitest';
import { resolveModelConfig } from '../resolver';
import type { ModelEntry } from '../catalog';
import type { ModelState } from '../../../store/modelSlice';
import type { Employee } from '@clawdao/shared-types';

function makeEntry(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'api-llm-minimax-1',
    name: 'minimax',
    type: 'llm',
    category: 'api',
    enabled: true,
    models: ['MiniMax-M2.7', 'MiniMax-M3'],
    defaultModel: 'MiniMax-M3',
    ...overrides,
  } as ModelEntry;
}

function makeModelState(entries: ModelEntry[], activeLlm: string | null = null): ModelState {
  return {
    entries,
    activeModelIds: { llm: activeLlm, stt: null, tts: null, vision: null, image: null },
    activeModelByCapability: {},
    validationStatus: {},
  } as ModelState;
}

function makeCeo(overrides: Record<string, unknown> = {}): Employee {
  return { id: 'ceo-1', name: 'Alex', role: 'director', ...overrides } as unknown as Employee;
}

describe('resolveModelConfig — stale modelName guard', () => {
  it('falls back to entry.defaultModel when ceo.modelName is stale (not in entry.models)', () => {
    const entry = makeEntry();
    const ceo = makeCeo({ modelProvider: entry.id, modelName: 'k3-256k' });
    const resolved = resolveModelConfig('llm', {
      ceo,
      employees: [ceo],
      modelState: makeModelState([entry]),
    });
    expect(resolved?.entry.id).toBe(entry.id);
    expect(resolved?.model).toBe('MiniMax-M3');
  });

  it('honors ceo.modelName when it belongs to the resolved entry', () => {
    const entry = makeEntry();
    const ceo = makeCeo({ modelProvider: entry.id, modelName: 'MiniMax-M2.7' });
    const resolved = resolveModelConfig('llm', {
      ceo,
      employees: [ceo],
      modelState: makeModelState([entry]),
    });
    expect(resolved?.model).toBe('MiniMax-M2.7');
  });

  it('falls back when ceo.modelProvider points at a deleted entry', () => {
    const entry = makeEntry();
    const ceo = makeCeo({ modelProvider: 'api-llm-deleted-9', modelName: 'deepseek-v4-pro' });
    const resolved = resolveModelConfig('llm', {
      ceo,
      employees: [ceo],
      modelState: makeModelState([entry], entry.id),
    });
    expect(resolved?.entry.id).toBe(entry.id);
    // stale deepseek model name must not leak through the fallback chain
    expect(resolved?.model).toBe('MiniMax-M3');
  });

  it('returns null when no llm entry is enabled', () => {
    const ceo = makeCeo({ modelProvider: 'x', modelName: 'y' });
    const resolved = resolveModelConfig('llm', {
      ceo,
      employees: [ceo],
      modelState: makeModelState([makeEntry({ enabled: false })]),
    });
    expect(resolved).toBeNull();
  });
});

/**
 * v1.0.27-pi D / v1.0.28 — LLM category whitelist.
 *
 * History. The original whitelist excluded `local` from the LLM
 * chain, under the (then-correct) assumption that aigcSlice was the
 * only owner of local LLM and aigc did NOT serve /api/llm/chat.
 *
 * v1.0.28 architecture pivot: aigc has been refactored into project
 * runtime. A local LLM is now expected to serve BOTH:
 *   (a) app projects that bind to it via project runtime, and
 *   (b) the CEO / employee chat via /api/llm/chat — the local
 *       server exposes an OpenAI-compatible HTTP endpoint (llama.cpp
 *       / ollama / vllm) so the standard chat path Just Works.
 * The default whitelist now includes `local`. Callers that need the
 * legacy "non-local LLM only" behavior pass `allowedCategories`
 * explicitly (e.g. a feature that's cloud-only by spec).
 */
describe('resolveModelConfig — LLM category whitelist', () => {
  it('includes local category in the LLM fallback chain by default (v1.0.28)', () => {
    const localEntry = makeEntry({
      id: 'local-llm-llama-1',
      name: 'llama.cpp local',
      category: 'local',
      models: ['llama-3-8b'],
      defaultModel: 'llama-3-8b',
    });
    const resolved = resolveModelConfig('llm', {
      ceo: null,
      employees: [],
      modelState: makeModelState([localEntry]),
    });
    // local LLM is now a first-class chat backend. The resolver
    // returns it so the chat panel can call the OpenAI-compatible
    // /v1/chat/completions endpoint on the local server.
    expect(resolved?.entry.id).toBe(localEntry.id);
  });

  it('still allows api / cloud / remote in the default LLM chain', () => {
    const apiEntry = makeEntry({ id: 'api-llm-minimax-1' });
    const cloudEntry = makeEntry({
      id: 'cloud-llm-openrouter-1',
      name: 'openrouter',
      category: 'cloud',
      models: ['gpt-4o'],
      defaultModel: 'gpt-4o',
    });
    const remoteEntry = makeEntry({
      id: 'remote-llm-selfhost-1',
      name: 'selfhost',
      category: 'remote',
      models: ['qwen-7b'],
      defaultModel: 'qwen-7b',
    });
    for (const e of [apiEntry, cloudEntry, remoteEntry]) {
      const resolved = resolveModelConfig('llm', {
        ceo: null,
        employees: [],
        modelState: makeModelState([e]),
      });
      expect(resolved?.entry.id).toBe(e.id);
    }
  });

  it('still opts out of local when caller explicitly restricts the whitelist', () => {
    // Spec-only cloud LLM, e.g. a "I'm only willing to pay for hosted
    // APIs" feature toggle. The resolver must honor the explicit list.
    const localEntry = makeEntry({
      id: 'local-llm-llama-1',
      category: 'local',
      models: ['llama-3-8b'],
      defaultModel: 'llama-3-8b',
    });
    const apiEntry = makeEntry({ id: 'api-llm-minimax-1' });
    const resolved = resolveModelConfig(
      'llm',
      { ceo: null, employees: [], modelState: makeModelState([localEntry, apiEntry]) },
      { allowedCategories: ['api', 'cloud', 'remote'] }  // no 'local'
    );
    expect(resolved?.entry.id).toBe(apiEntry.id);
  });

  it('STT resolution keeps all categories (local FunASR is first-class)', () => {
    const localStt = makeEntry({
      id: 'local-stt-funasr-1',
      type: 'stt',
      category: 'local',
      models: ['funasr'],
      defaultModel: 'funasr',
    });
    const resolved = resolveModelConfig('stt', {
      ceo: null,
      employees: [],
      modelState: makeModelState([localStt]),
    });
    expect(resolved?.entry.id).toBe(localStt.id);
  });
});

/**
 * P1 fix regression — employee "大脑 → LLM 引擎" modelProvider is free text.
 *
 * The detail form stores whatever the user typed (display name like
 * `DeepSeek（云端）`, pi-ai wire id like `deepseek`, or an entry id). The
 * resolver must match all three, otherwise a real selection silently
 * falls through to `activeModelIds` / the first enabled entry — the
 * "UI 配 deepseek 实际跑 minimax" inconsistency.
 */
describe('resolveModelConfig — provider display-name matching (P1)', () => {
  it('matches a ceo.modelProvider stored as a provider display name', () => {
    const deepseekEntry = makeEntry({
      id: 'api-llm-deepseek-1782206811858',
      name: 'DeepSeek（云端）',
      models: ['deepseek-v4-flash', 'deepseek-v4-pro'],
      defaultModel: 'deepseek-v4-flash',
    });
    const minimaxEntry = makeEntry({ id: 'api-llm-minimax-1', name: 'MiniMax (CN)' });
    const ceo = makeCeo({
      modelProvider: 'DeepSeek（云端）',
      modelName: 'deepseek-v4-flash',
    });
    const resolved = resolveModelConfig('llm', {
      ceo,
      employees: [ceo],
      modelState: makeModelState([minimaxEntry, deepseekEntry]),
    });
    expect(resolved?.entry.id).toBe(deepseekEntry.id);
    // activeModelIds points at minimax; the CEO's explicit display-name
    // selection must win, not the active / first-entry fallback.
    expect(resolved?.model).toBe('deepseek-v4-flash');
  });

  it('matches an employee.modelProvider stored as the pi-ai wire id', () => {
    const deepseekEntry = makeEntry({
      id: 'api-llm-deepseek-2',
      name: 'DeepSeek（云端）',
      models: ['deepseek-v4-flash'],
      defaultModel: 'deepseek-v4-flash',
    });
    const minimaxEntry = makeEntry({ id: 'api-llm-minimax-1', name: 'MiniMax (CN)' });
    // CEO has no model, but a spotlight employee pinned deepseek by wire id.
    const emp = makeCeo({ id: 'emp-1', name: 'Analyst', modelProvider: 'deepseek' });
    const resolved = resolveModelConfig('llm', {
      ceo: null,
      employees: [emp],
      modelState: makeModelState([minimaxEntry, deepseekEntry], minimaxEntry.id),
    });
    expect(resolved?.entry.id).toBe(deepseekEntry.id);
  });
});
