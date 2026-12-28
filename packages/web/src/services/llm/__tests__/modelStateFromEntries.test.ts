/**
 * modelStateFromEntries() unit tests.
 *
 * Background (clawdao plan 065 §0.0 Δ9 / W3): the "一次设置全部切换到官方算力"
 * master switch only works if every character — not just the ones with an
 * explicit provider binding — resolves through the shared fallback chain.
 * `SessionPanel` used to hard-`return null` when a character had no
 * `provider.engineId`, which meant the agent-server request omitted the
 * model pin entirely and the sidecar 500'd with
 * "No API key found for the selected model".
 *
 * Both call sites need a `ModelState`-shaped input but only hold a bare
 * `entries` array. This helper is the single place that adapts one to the
 * other (coding-standards §10 单一机制) — the alternative was a second
 * hand-rolled `{ llm: null, ... }` literal per call site.
 */
import { describe, it, expect } from 'vitest';
import { modelStateFromEntries, resolveModelConfig } from '../resolver';
import type { ModelEntry } from '../catalog';

function makeEntry(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'api-llm-official-1',
    name: '官方算力',
    type: 'llm',
    category: 'remote',
    enabled: true,
    baseUrl: 'https://api.limschain.com',
    models: [ 'ddn-chat-pro' ],
    defaultModel: 'ddn-chat-pro',
    ...overrides,
  } as ModelEntry;
}

describe('modelStateFromEntries', () => {
  it('builds a ModelState-shaped object with all five capability ids null by default', () => {
    const entries = [ makeEntry() ];
    const state = modelStateFromEntries(entries);

    expect(state.entries).toBe(entries);
    expect(state.activeModelIds).toEqual({
      llm: null,
      stt: null,
      tts: null,
      vision: null,
      image: null,
    });
  });

  it('lets the caller override a single capability without losing the others', () => {
    const state = modelStateFromEntries([ makeEntry() ], { llm: 'api-llm-official-1' });

    expect(state.activeModelIds.llm).toBe('api-llm-official-1');
    // 显式只覆盖 llm，其余必须保持 null（而不是被清空 / 被塞 undefined）
    expect(state.activeModelIds.stt).toBeNull();
    expect(state.activeModelIds.tts).toBeNull();
    expect(state.activeModelIds.vision).toBeNull();
    expect(state.activeModelIds.image).toBeNull();
  });

  it('tolerates an empty entry list', () => {
    const state = modelStateFromEntries([]);
    expect(state.entries).toEqual([]);
    expect(state.activeModelIds.llm).toBeNull();
  });
});

describe('modelStateFromEntries → resolveModelConfig (the SessionPanel fallback path)', () => {
  it('falls through to the first enabled LLM when there is no explicit selection', () => {
    // This is the exact case the master switch depends on: a character with
    // no provider binding must still land on the official entry instead of
    // leaving the model unpinned.
    const official = makeEntry();
    const state = modelStateFromEntries([ official ]);

    const resolved = resolveModelConfig('llm', { ceo: null, employees: [], modelState: state as any });

    expect(resolved).not.toBeNull();
    expect(resolved!.entry.id).toBe(official.id);
    expect(resolved!.model).toBe('ddn-chat-pro');
  });

  it('skips disabled entries when falling through', () => {
    const disabled = makeEntry({ id: 'api-llm-off-1', name: '已停用', enabled: false });
    const official = makeEntry();
    const state = modelStateFromEntries([ disabled, official ]);

    const resolved = resolveModelConfig('llm', { ceo: null, employees: [], modelState: state as any });

    expect(resolved!.entry.id).toBe(official.id);
  });

  it('returns null (not a broken pin) when nothing is available', () => {
    const state = modelStateFromEntries([]);
    const resolved = resolveModelConfig('llm', { ceo: null, employees: [], modelState: state as any });
    expect(resolved).toBeNull();
  });

  it('honours an explicit activeModelIds when the caller does have one', () => {
    const minimax = makeEntry({ id: 'api-llm-minimax-1', name: 'minimax', defaultModel: 'MiniMax-M3', models: [ 'MiniMax-M3' ] });
    const official = makeEntry();
    const state = modelStateFromEntries([ minimax, official ], { llm: official.id });

    const resolved = resolveModelConfig('llm', { ceo: null, employees: [], modelState: state as any });

    expect(resolved!.entry.id).toBe(official.id);
  });
});
