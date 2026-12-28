/**
 * G4 / G5 —— 历史条目加载后**自动探测并持久化** Ollama 每模型能力。
 *
 * 现场问题（2026-11 用户实测）：
 * store.bin 里已有的 Ollama 条目形如
 * `{ name: "Ollama", type: "llm", models: ["llama3", "x/flux2-klein:latest"] }`
 * —— 没有 modelMeta，谁都不知道 flux2 是图像生成模型。用户不做任何操作也
 * 必须恢复：加载完成后异步探测 `/api/show`、写进 `modelMeta[model].capabilities`
 * 并落盘；下一次渲染选择器就能过滤掉它，`models.json` 同步也会剔除它。
 *
 * 判据（对应任务 G4 / G5）：
 *   - G4  探测结果写入 modelMeta **且持久化**（mock fetch，2 个模型）；
 *   - G4c 落盘后的 provider 同步里**没有**非对话模型（端到端到 models.json）；
 *   - G5  探测失败 ⇒ fail-open：不写任何 modelMeta、不报错、模型不被隐藏。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import type { ModelEntry } from '../../services/llm/catalog';

const mockLoadModels = vi.hoisted(() => vi.fn());
const mockSaveModels = vi.hoisted(() => vi.fn());
const mockFetchWithAuth = vi.hoisted(() => vi.fn());
const mockStoreItems = vi.hoisted(() => new Map<string, any>());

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
    setItem: vi.fn(async (key: string, val: any) => {
      mockStoreItems.set(key, val);
    }),
  },
}));

vi.mock('../../services/http/gatewayService', () => ({
  getGatewayStatus: vi.fn(async () => ({ status: 'running' })),
  fetchWithAuth: mockFetchWithAuth,
}));

import modelReducer, { loadModelsThunk } from '../modelSlice';
import { __clearOllamaCapabilityCache, isChatCapableModel } from '../../services/llm/ollamaCapabilities';

const EMPTY_ACTIVE = { llm: null, stt: null, tts: null, vision: null, image: null };

/** 用户机器上真实存在的那种历史条目：有 flux2，没有 modelMeta。 */
function legacyOllamaEntry(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'api-llm-ollama-1',
    name: 'Ollama',
    type: 'llm',
    category: 'api',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['llama3', 'x/flux2-klein:latest'],
    defaultModel: 'llama3',
    enabled: true,
    ...overrides,
  };
}

function makeStore() {
  return configureStore({ reducer: { model: modelReducer } });
}

/** `/api/show` mock：flux2 ⇒ image，llama3 ⇒ 对话能力。 */
function mockOllamaShow(fetchMock: ReturnType<typeof vi.fn>) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (!String(url).endsWith('/api/show')) {
      return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
    }
    const { model } = JSON.parse(String(init?.body ?? '{}'));
    const capabilities = model === 'x/flux2-klein:latest'
      ? ['image']
      : ['completion', 'tools', 'thinking'];
    return { ok: true, status: 200, json: async () => ({ capabilities }) } as unknown as Response;
  });
}

describe('modelSlice.refreshModelCapabilities — 历史条目自动补齐', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    __clearOllamaCapabilityCache();
    mockStoreItems.clear();
    vi.clearAllMocks();
    mockFetchWithAuth.mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    // 跳过无关的旧迁移（v2 / capability backfill）
    mockStoreItems.set('app_model_migration_v2_done', true);
    mockStoreItems.set('app_capability_v1_done', true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs?.();
  });

  it('G4 — 加载后异步探测 2 个模型、写进 modelMeta 并持久化', async () => {
    mockOllamaShow(fetchMock);
    mockLoadModels.mockResolvedValue({ entries: [legacyOllamaEntry()], activeModelIds: EMPTY_ACTIVE });

    const store = makeStore();
    await store.dispatch(loadModelsThunk());

    // 探测是异步的（不阻塞加载），等它落地。
    await vi.waitFor(
      () => {
        const entry = store.getState().model.entries[0];
        expect(entry.modelMeta?.['llama3']?.capabilities).toEqual(['completion', 'tools', 'thinking']);
        expect(entry.modelMeta?.['x/flux2-klein:latest']?.capabilities).toEqual(['image']);
      },
      { timeout: 3000 },
    );

    // 落盘：saveModels 的载荷里带着 capabilities（下次启动不用再探测）
    await vi.waitFor(() => expect(mockSaveModels).toHaveBeenCalled(), { timeout: 3000 });
    const persisted = mockSaveModels.mock.calls.at(-1)![0] as ModelEntry[];
    expect(persisted[0].modelMeta?.['x/flux2-klein:latest']?.capabilities).toEqual(['image']);

    // 探测的目标是 Ollama 原生 API root（不能打到 /v1/api/show）
    expect(fetchMock.mock.calls.every(([url]) => String(url) === 'http://127.0.0.1:11434/api/show')).toBe(true);

    // 过滤判据生效：flux2 不可对话、llama3 可对话
    expect(isChatCapableModel(store.getState().model.entries[0], 'x/flux2-klein:latest')).toBe(false);
    expect(isChatCapableModel(store.getState().model.entries[0], 'llama3')).toBe(true);
  });

  it('G4c — 补齐后同步到 sidecar 的 models.json 里没有 flux2（端到端）', async () => {
    mockOllamaShow(fetchMock);
    mockLoadModels.mockResolvedValue({ entries: [legacyOllamaEntry()], activeModelIds: EMPTY_ACTIVE });

    const store = makeStore();
    await store.dispatch(loadModelsThunk());

    await vi.waitFor(() => expect(mockFetchWithAuth).toHaveBeenCalled(), { timeout: 3000 });

    const syncCall = mockFetchWithAuth.mock.calls.find(
      ([url]) => String(url) === '/api/providers/sync',
    );
    expect(syncCall).toBeTruthy();
    const body = JSON.parse(String(syncCall![1]?.body));
    const ollama = body.providers.find((p: any) => p.id === 'ollama');
    expect(ollama.models.map((m: any) => m.id)).toEqual(['llama3']);
  });

  it('G5 — 探测失败 ⇒ fail-open：不写 modelMeta、不隐藏模型、不落盘', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    mockLoadModels.mockResolvedValue({ entries: [legacyOllamaEntry()], activeModelIds: EMPTY_ACTIVE });

    const store = makeStore();
    await store.dispatch(loadModelsThunk());

    // 等探测确实被触发过（setTimeout 0 的异步触发）
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled(), { timeout: 3000 });
    // 再给落盘一拍的机会
    await new Promise((resolve) => setTimeout(resolve, 30));

    const entry = store.getState().model.entries[0];
    expect(entry.modelMeta).toBeUndefined();
    // 没有能力信息 ⇒ 模型仍然可用（绝不因为探测失败把本地模型藏光）
    expect(isChatCapableModel(entry, 'x/flux2-klein:latest')).toBe(true);
    // 没有任何「能力写入」触发落盘
    expect(mockSaveModels).not.toHaveBeenCalled();
  });
});
