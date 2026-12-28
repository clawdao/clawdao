/**
 * services/llm/storage — 037-C store.bin key 迁移测试。
 *
 * 迁移策略（幂等）：load 先读新 key（`clawdao.*.v1`）；miss 则读旧 key
 * （`app_*`）并把值写入新 key；save 只写新 key。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const backing = new Map<string, unknown>();

vi.mock('../../store', () => ({
  localStore: {
    getItem: vi.fn(async (key: string) => (backing.has(key) ? backing.get(key) : null)),
    setItem: vi.fn(async (key: string, value: unknown) => {
      backing.set(key, value);
    }),
  },
}));

import {
  loadModels,
  saveModels,
  saveActiveModels,
  loadActiveModelByCapability,
  saveActiveModelByCapability,
} from '../storage';
import type { ModelEntry } from '../catalog';

const NEW_ENTRIES_KEY = 'clawdao.models.v1';
const NEW_ACTIVE_KEY = 'clawdao.activeModels.v1';
const NEW_CAP_KEY = 'clawdao.activeModelByCapability.v1';
const LEGACY_ENTRIES_KEY = 'app_model_entries';
const LEGACY_ACTIVE_KEY = 'app_active_models';
const LEGACY_CAP_KEY = 'app_active_entry_by_capability_v1';

const sampleEntry = {
  id: 'api-llm-openai-1',
  name: 'OpenAI',
  type: 'llm',
  category: 'api',
  models: ['gpt-4o'],
  enabled: true,
} as ModelEntry;

beforeEach(() => {
  backing.clear();
  vi.clearAllMocks();
});

describe('loadModels — legacy key migration', () => {
  it('reads the new keys directly when present (no migration write)', async () => {
    backing.set(NEW_ENTRIES_KEY, [sampleEntry]);
    backing.set(NEW_ACTIVE_KEY, { llm: sampleEntry.id, stt: null, tts: null, vision: null, image: null });

    const result = await loadModels();

    expect(result.entries).toEqual([sampleEntry]);
    expect(result.activeModelIds.llm).toBe(sampleEntry.id);
    // New keys hit → legacy keys never read, nothing migrated
    expect(backing.has(LEGACY_ENTRIES_KEY)).toBe(false);
    expect(backing.has(LEGACY_ACTIVE_KEY)).toBe(false);
  });

  it('migrates legacy entries + active models into the new keys', async () => {
    backing.set(LEGACY_ENTRIES_KEY, [sampleEntry]);
    backing.set(LEGACY_ACTIVE_KEY, { llm: sampleEntry.id, stt: null, tts: null, vision: null, image: null });

    const result = await loadModels();

    expect(result.entries).toEqual([sampleEntry]);
    expect(result.activeModelIds.llm).toBe(sampleEntry.id);
    // Write-through migration to the new keys
    expect(backing.get(NEW_ENTRIES_KEY)).toEqual([sampleEntry]);
    expect(backing.get(NEW_ACTIVE_KEY)).toEqual({ llm: sampleEntry.id, stt: null, tts: null, vision: null, image: null });
  });

  it('is idempotent — second load hits the new keys and ignores the legacy ones', async () => {
    backing.set(LEGACY_ENTRIES_KEY, [sampleEntry]);

    await loadModels();
    // Simulate the legacy key drifting after migration — new key must win
    backing.set(LEGACY_ENTRIES_KEY, []);

    const second = await loadModels();
    expect(second.entries).toEqual([sampleEntry]);
  });

  it('prefers the new key when both new and legacy exist', async () => {
    const newer = { ...sampleEntry, id: 'api-llm-openai-2' };
    backing.set(NEW_ENTRIES_KEY, [newer]);
    backing.set(LEGACY_ENTRIES_KEY, [sampleEntry]);

    const result = await loadModels();
    expect(result.entries).toEqual([newer]);
  });

  it('returns defaults on an empty store', async () => {
    const result = await loadModels();
    expect(result.entries).toEqual([]);
    expect(result.activeModelIds).toEqual({ llm: null, stt: null, tts: null, vision: null, image: null });
  });
});

describe('capability-keyed record — legacy key migration', () => {
  it('migrates the legacy capability record into the new key', async () => {
    backing.set(LEGACY_CAP_KEY, { 'text-generation': 'api-llm-openai-1' });

    const record = await loadActiveModelByCapability();

    expect(record).toEqual({ 'text-generation': 'api-llm-openai-1' });
    expect(backing.get(NEW_CAP_KEY)).toEqual({ 'text-generation': 'api-llm-openai-1' });
  });

  it('returns an empty object when neither key exists', async () => {
    expect(await loadActiveModelByCapability()).toEqual({});
  });
});

describe('save paths — new keys only', () => {
  it('saveModels / saveActiveModels write only the new keys', async () => {
    await saveModels([sampleEntry]);
    await saveActiveModels({ llm: 'x', stt: null, tts: null, vision: null, image: null });
    await saveActiveModelByCapability({ 'text-generation': 'x' });

    expect(backing.get(NEW_ENTRIES_KEY)).toEqual([sampleEntry]);
    expect(backing.get(NEW_ACTIVE_KEY)).toEqual({ llm: 'x', stt: null, tts: null, vision: null, image: null });
    expect(backing.get(NEW_CAP_KEY)).toEqual({ 'text-generation': 'x' });
    expect(backing.has(LEGACY_ENTRIES_KEY)).toBe(false);
    expect(backing.has(LEGACY_ACTIVE_KEY)).toBe(false);
    expect(backing.has(LEGACY_CAP_KEY)).toBe(false);
  });
});
