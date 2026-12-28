/**
 * Tests for the D-1 apiKey migration in modelSlice.loadModelsThunk
 * (Plan 037 v3 §3.2).
 *
 * Legacy entries may carry a plaintext `apiKey` field persisted in
 * store.bin from before auth.json became the single key store. The
 * migration pushes each key to the sidecar via setProviderAuth() (auth.json)
 * and strips the field from the entry before re-persisting.
 *
 * Mocks: llm/storage (disk), localStore (migration markers), and
 * llm/providerAuth (the setProviderAuth write-through).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import type { ModelEntry } from '../../services/llm/catalog';

const mockLoadModels = vi.hoisted(() => vi.fn());
const mockSaveModels = vi.hoisted(() => vi.fn());
const mockStoreItems = vi.hoisted(() => new Map<string, any>());
const mockSetApiKey = vi.hoisted(() => vi.fn());
const mockInitGlobalRegistry = vi.hoisted(() => vi.fn());

vi.mock('../../services/llm/storage', () => ({
  loadModels: mockLoadModels,
  loadActiveModelByCapability: vi.fn().mockResolvedValue({}),
  saveModels: mockSaveModels,
  saveActiveModels: vi.fn(),
  saveActiveModelByCapability: vi.fn(),
}));

vi.mock('../../services/store', () => ({
  localStore: {
    getItem: vi.fn(async (key: string) => mockStoreItems.get(key) ?? null),
    setItem: vi.fn(async (key: string, val: any) => { mockStoreItems.set(key, val); }),
  },
}));

vi.mock('../../services/llm/providerAuth', () => ({
  initProviderAuth: mockInitGlobalRegistry,
  setProviderAuth: mockSetApiKey,
}));

import modelReducer, {
  loadModelsThunk,
  persistModels,
  type ModelState,
} from '../modelSlice';

function makeEntry(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'test-1',
    name: 'My Provider',
    type: 'llm',
    category: 'api',
    capabilities: ['text-generation'],
    models: ['my-model'],
    defaultModel: 'my-model',
    enabled: true,
    ...overrides,
  };
}

const EMPTY_ACTIVE = { llm: null, stt: null, tts: null, vision: null, image: null };

function makeStore() {
  return configureStore({ reducer: { model: modelReducer } });
}

describe('loadModelsThunk D-1 apiKey migration', () => {
  beforeEach(() => {
    mockStoreItems.clear();
    vi.clearAllMocks();
    mockInitGlobalRegistry.mockResolvedValue(undefined);
    mockSetApiKey.mockResolvedValue(undefined);
    // Skip the older v2 / capability migrations — not under test here.
    mockStoreItems.set('app_model_migration_v2_done', true);
    mockStoreItems.set('app_capability_v1_done', true);
  });

  it('moves entry.apiKey to auth.json via setProviderAuth and strips it from the entry', async () => {
    mockLoadModels.mockResolvedValue({
      entries: [makeEntry({ apiKey: 'sk-legacy-123' })],
      activeModelIds: EMPTY_ACTIVE,
    });

    const store = makeStore();
    await store.dispatch(loadModelsThunk());

    // "My Provider" is not a builtin display name → dash-fallback id
    expect(mockInitGlobalRegistry).toHaveBeenCalled();
    expect(mockSetApiKey).toHaveBeenCalledWith('my-provider', 'sk-legacy-123');

    const state = store.getState().model;
    expect(state.entries[0].apiKey).toBeUndefined();
    expect(state.entries[0].name).toBe('My Provider');

    // Re-persisted without the key
    expect(mockSaveModels).toHaveBeenCalled();
    const persisted = mockSaveModels.mock.calls.at(-1)![0] as ModelEntry[];
    expect(persisted[0].apiKey).toBeUndefined();
    expect('apiKey' in persisted[0]).toBe(false);
  });

  it('is idempotent — entries without apiKey are left untouched and setProviderAuth is not called', async () => {
    mockLoadModels.mockResolvedValue({
      entries: [makeEntry()],
      activeModelIds: EMPTY_ACTIVE,
    });

    const store = makeStore();
    await store.dispatch(loadModelsThunk());

    expect(mockSetApiKey).not.toHaveBeenCalled();
    expect(mockSaveModels).not.toHaveBeenCalled();
    expect(store.getState().model.entries[0].name).toBe('My Provider');
  });

  it('does not block startup when setProviderAuth fails — entry is still stripped', async () => {
    mockSetApiKey.mockRejectedValue(new Error('sidecar down'));
    mockLoadModels.mockResolvedValue({
      entries: [makeEntry({ apiKey: 'sk-legacy-123' })],
      activeModelIds: EMPTY_ACTIVE,
    });

    const store = makeStore();
    await store.dispatch(loadModelsThunk());

    expect(store.getState().model.entries[0].apiKey).toBeUndefined();
  });

  it('leaves whitespace-only apiKey entries alone', async () => {
    mockLoadModels.mockResolvedValue({
      entries: [makeEntry({ apiKey: '   ' })],
      activeModelIds: EMPTY_ACTIVE,
    });

    const store = makeStore();
    await store.dispatch(loadModelsThunk());

    expect(mockSetApiKey).not.toHaveBeenCalled();
  });
});

describe('persistModels D-1 strip', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('never writes apiKey to store.bin even when the in-memory entry carries one', async () => {
    const store = configureStore({
      reducer: { model: modelReducer },
      preloadedState: {
        model: {
          entries: [makeEntry({ apiKey: 'sk-form-typed' })],
          activeModelIds: EMPTY_ACTIVE,
          activeModelByCapability: {},
          validationStatus: {},
        } as ModelState,
      },
    });

    await store.dispatch(persistModels());

    expect(mockSaveModels).toHaveBeenCalled();
    const persisted = mockSaveModels.mock.calls.at(-1)![0] as ModelEntry[];
    expect(persisted).toHaveLength(1);
    expect('apiKey' in persisted[0]).toBe(false);
    // In-memory state keeps the key (transient form value) — only disk is stripped.
    expect(store.getState().model.entries[0].apiKey).toBe('sk-form-typed');
  });
});
