/**
 * Tests for modelSlice.ts — reducers + capability migration
 *
 * Uses pure-function reducer tests where possible.
 * Migration tests mock localStore (Tauri API) via vi.mock and dispatch
 * through a real Redux store.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import type { ModelEntry } from '../../services/llm/catalog';

// Mock llm/storage before importing modelSlice
// Use vi.hoisted to avoid hoisting issues
const mockLoadModels = vi.hoisted(() => vi.fn());
const mockSaveModels = vi.hoisted(() => vi.fn());
const mockSaveActiveModels = vi.hoisted(() => vi.fn());
const mockStoreItems = vi.hoisted(() => new Map<string, any>());

vi.mock('../../services/llm/storage', () => ({
  loadModels: mockLoadModels,
  loadActiveModelByCapability: vi.fn().mockResolvedValue({}),
  saveModels: mockSaveModels,
  saveActiveModels: mockSaveActiveModels,
  saveActiveModelByCapability: vi.fn(),
}));

vi.mock('../../services/store', () => ({
  localStore: {
    getItem: vi.fn(async (key: string) => mockStoreItems.get(key) ?? null),
    setItem: vi.fn(async (key: string, val: any) => { mockStoreItems.set(key, val); }),
  },
}));

import modelReducer, {
  addModel,
  updateModel,
  modelSlice,
  loadModelsThunk,
  type ModelState,
} from '../modelSlice';

/** Minimal entry factory for test fixtures */
function makeEntry(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'test-1',
    name: 'Test',
    type: 'llm',
    category: 'api',
    capabilities: ['text-generation'],
    models: ['gpt-4o'],
    defaultModel: 'gpt-4o',
    enabled: true,
    ...overrides,
  };
}

describe('modelSlice reducers', () => {
  const initialState: ModelState = {
    entries: [],
    activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
    activeModelByCapability: {},
    validationStatus: {},
  };

  describe('addModel', () => {
    it('adds an entry with valid capabilities', () => {
      const state = modelReducer(initialState, addModel(makeEntry({
        id: 'a',
        capabilities: ['text-generation'],
      })));
      expect(state.entries).toHaveLength(1);
      expect(state.entries[0].capabilities).toEqual(['text-generation']);
    });

    it('rejects unknown capability with an error', () => {
      expect(() =>
        modelReducer(initialState, addModel(makeEntry({
          capabilities: ['text-generation', 'music-generation'],
        })))
      ).toThrow('Capability \'music-generation\' is not in catalog');
    });

    it('adds entry with multiple valid capabilities', () => {
      const state = modelReducer(initialState, addModel(makeEntry({
        id: 'b',
        capabilities: ['text-generation', 'image-understanding'],
      })));
      expect(state.entries).toHaveLength(1);
      expect(state.entries[0].capabilities).toEqual(['text-generation', 'image-understanding']);
    });

    // Plan 037.2 — dedup key changed from `normalizeModelName(name)`
    // (only strips whitespace) to `providerIdFromDisplayName(name)` (catalog
    // lookup + dash-fallback for non-catalog names). The new key matches
    // Pi-side provider ids (minimax-cn, kimi-coding) for builtin
    // pickers and produces stable dash-ids for custom providers. Tests
    // below reflect the new behavior.
    it('replaces an existing entry with the same id instead of pushing a duplicate', () => {
      const first = makeEntry({ id: 'a', name: 'Kimi Coding', defaultModel: 'kimi-for-coding' });
      const second = makeEntry({ id: 'a', name: 'Kimi Coding', defaultModel: 'kimi-for-coding-v2' });
      let state = modelReducer(initialState, addModel(first));
      state = modelReducer(state, addModel(second));
      expect(state.entries).toHaveLength(1);
      expect(state.entries[0].defaultModel).toBe('kimi-for-coding-v2');
    });

    it('replaces an existing entry when the new name normalizes to the existing one (cross-source dedup)', () => {
      // Plan 037.2 — display name "Kimi Coding" and Pi-side id
      // "kimi-coding" both resolve via providerIdFromDisplayName → "kimi-coding",
      // so the dedup matches (was failing with normalizeModelName which
      // preserved the case + space → "kimi coding" !== "kimi-coding").
      const userEntry = makeEntry({ id: 'a', name: 'Kimi Coding' });
      const modelEntry = makeEntry({ id: 'a2', name: 'kimi-coding' });
      let state = modelReducer(initialState, addModel(userEntry));
      state = modelReducer(state, addModel(modelEntry));
      expect(state.entries).toHaveLength(1);
      expect(state.entries[0].id).toBe('a2');
    });

    it('replaces when both names have a (CN) / (Grok) parens variant — the screenshot 1 case', () => {
      // Plan 037.2 — the actual user-reported case from screenshot 1:
      // user picks "MiniMax (CN)" in the form, but Pi registry's
      // auto-sync arrives as "minimax-cn". Old dedup (normalizeModelName)
      // gave "minimax(cn)" vs "minimax-cn" → no match → 2 rows.
      // New dedup (providerIdFromDisplayName) gives "minimax-cn" for both.
      const userEntry = makeEntry({ id: 'a', name: 'MiniMax (CN)' });
      const modelEntry = makeEntry({ id: 'a2', name: 'minimax-cn' });
      let state = modelReducer(initialState, addModel(userEntry));
      state = modelReducer(state, addModel(modelEntry));
      expect(state.entries).toHaveLength(1);
      expect(state.entries[0].id).toBe('a2');
    });

    it('keeps entries of different categories even when the names normalize the same', () => {
      const apiEntry = makeEntry({ id: 'a', name: 'Foo Bar', category: 'api' });
      const localEntry = makeEntry({ id: 'b', name: 'foo bar', category: 'local' });
      let state = modelReducer(initialState, addModel(apiEntry));
      state = modelReducer(state, addModel(localEntry));
      expect(state.entries).toHaveLength(2);
    });
  });

  describe('updateModel', () => {
    it('updates an existing entry with valid capabilities', () => {
      let state = modelReducer(initialState, addModel(makeEntry({ id: 'a' })));
      state = modelReducer(state, updateModel(makeEntry({
        id: 'a',
        capabilities: ['speech-recognition'],
      })));
      expect(state.entries[0].capabilities).toEqual(['speech-recognition']);
    });

    it('rejects update with unknown capability', () => {
      let state = modelReducer(initialState, addModel(makeEntry({ id: 'a' })));
      expect(() =>
        modelReducer(state, updateModel(makeEntry({
          id: 'a',
          capabilities: ['unknown-cap'],
        })))
      ).toThrow('Capability \'unknown-cap\' is not in catalog');
    });
  });

  describe('removeModel', () => {
    it('removes entry and clears activeEntryId if active', () => {
      let state = modelReducer(initialState, addModel(makeEntry({ id: 'a' })));
      state = modelReducer(state, modelSlice.actions.setActiveModel({ type: 'llm', entryId: 'a' }));
      expect(state.activeModelIds.llm).toBe('a');
      state = modelReducer(state, modelSlice.actions.removeModel('a'));
      expect(state.entries).toHaveLength(0);
      expect(state.activeModelIds.llm).toBeNull();
    });
  });
});

describe('loadModelsThunk capability migration', () => {
  beforeEach(() => {
    mockStoreItems.clear();
    vi.clearAllMocks();
  });

  /** Helper: dispatch loadModelsThunk through a real store and return the state */
  async function runMigration(): Promise<ModelState> {
    const store = configureStore({
      reducer: { model: modelReducer },
    });
    await store.dispatch(loadModelsThunk());
    return store.getState().model;
  }

  it('backfills empty store — no entries, sets marker', async () => {
    mockLoadModels.mockResolvedValue({
      entries: [],
      activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
    });

    const state = await runMigration();
    expect(state.entries).toEqual([]);
    expect(mockStoreItems.get('app_capability_v1_done')).toBe(true);
  });

  it('backfills llm entry with text-generation', async () => {
    mockLoadModels.mockResolvedValue({
      entries: [{
        id: 'a',
        name: 'OpenAI',
        type: 'llm' as const,
        category: 'api' as const,
        models: ['gpt-4o'],
        defaultModel: 'gpt-4o',
        enabled: true,
      }],
      activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
    });

    const state = await runMigration();
    expect(state.entries[0].capabilities).toEqual(['text-generation']);
    expect(mockStoreItems.get('app_capability_v1_done')).toBe(true);
  });

  it('backfills all 5 type mappings', async () => {
    mockLoadModels.mockResolvedValue({
      entries: [
        { id: 'llm-1', name: 'LLM', type: 'llm' as const, category: 'api' as const, models: [], enabled: true },
        { id: 'stt-1', name: 'STT', type: 'stt' as const, category: 'api' as const, models: [], enabled: true },
        { id: 'tts-1', name: 'TTS', type: 'tts' as const, category: 'api' as const, models: [], enabled: true },
        { id: 'vis-1', name: 'Vision', type: 'vision' as const, category: 'api' as const, models: [], enabled: true },
        { id: 'img-1', name: 'Image', type: 'image' as const, category: 'api' as const, models: [], enabled: true },
      ],
      activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
    });

    const state = await runMigration();
    const entries = state.entries;
    expect(entries.find((e) => e.id === 'llm-1')!.capabilities).toEqual(['text-generation']);
    expect(entries.find((e) => e.id === 'stt-1')!.capabilities).toEqual(['speech-recognition']);
    expect(entries.find((e) => e.id === 'tts-1')!.capabilities).toEqual(['speech-synthesis']);
    expect(entries.find((e) => e.id === 'vis-1')!.capabilities).toEqual(['image-understanding']);
    expect(entries.find((e) => e.id === 'img-1')!.capabilities).toEqual(['image-generation']);
  });

  it('preserves existing capabilities', async () => {
    mockLoadModels.mockResolvedValue({
      entries: [{
        id: 'a',
        name: 'Multi',
        type: 'vision' as const,
        category: 'api' as const,
        models: [],
        enabled: true,
        capabilities: ['text-generation', 'image-understanding'],
      }],
      activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
    });

    const state = await runMigration();
    expect(state.entries[0].capabilities).toEqual(['text-generation', 'image-understanding']);
  });

  it('is idempotent — skips migration when marker is set', async () => {
    mockStoreItems.set('app_capability_v1_done', true);

    mockLoadModels.mockResolvedValue({
      entries: [{
        id: 'a',
        name: 'OpenAI',
        type: 'llm' as const,
        category: 'api' as const,
        models: [],
        enabled: true,
        capabilities: ['text-generation'],
      }],
      activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
    });

    const state = await runMigration();
    expect(state.entries[0].capabilities).toEqual(['text-generation']);
  });

  it('handles entries without capabilities field — v1 migration (v2 already done)', async () => {
    // Pre-set the v2 marker so v2 migration is skipped; only v1 runs
    mockStoreItems.set('app_model_migration_v2_done', true);

    mockLoadModels.mockResolvedValue({
      entries: [{
        id: 'a',
        name: 'OldEntry',
        type: 'llm' as const,
        category: 'api' as const,
        models: [],
        enabled: true,
        // No capabilities field — this is the pre-migration format
      }],
      activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
    });

    const state = await runMigration();
    expect(state.entries[0].capabilities).toEqual(['text-generation']);
    expect(mockStoreItems.get('app_capability_v1_done')).toBe(true);
  });
});
