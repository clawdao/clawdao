/**
 * Ollama 每模型能力：分类 / 过滤 / 探测（v1.0.34）。
 *
 * 现场问题（2026-11 用户实测）：CEO 模型选成本地 Ollama 的
 * `x/flux2-klein:latest`（图像生成模型，`/api/show` ⇒ `capabilities:["image"]`），
 * 发消息收到裸 400 `does not support chat`。
 *
 * 守卫目标：
 *   G1  能力分类：image/embedding ⇒ 非对话；completion/tools/vision/thinking ⇒
 *       对话；**未知/空 ⇒ fail-open（可用）**
 *   G1b 过滤只作用于 Ollama 系条目（别的 provider 一个模型都不能少）
 *   G5  探测超时 / 失败 / 老 Ollama 不回 capabilities ⇒ fail-open（不隐藏）
 *   G4a 探测结果按模型写进 `modelMeta[modelId].capabilities`（mock fetch，2 个模型）
 *
 * 这里只测**纯函数 + 探测**；「写入 Redux 并落盘」的接线在
 * `store/__tests__/modelCapabilityRefresh.test.ts`。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ModelEntry } from '../catalog';
import {
  __clearOllamaCapabilityCache,
  fetchOllamaModelCapabilities,
  filterChatCapableEntries,
  isChatCapableModel,
  isChatCapableOllamaCapabilities,
  isOllamaFamilyEntry,
  mergeCapabilitiesIntoEntry,
  ollamaRootFromBaseUrl,
  probeOllamaCapabilities,
} from '../ollamaCapabilities';

function makeEntry(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'api-llm-ollama-1',
    name: 'Ollama',
    type: 'llm',
    category: 'api',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: [],
    enabled: true,
    ...overrides,
  };
}

/** `/api/show` 的响应体（Ollama 的真实形状：只有 capabilities 数组）。 */
function showResponse(capabilities?: string[]) {
  return {
    ok: true,
    status: 200,
    json: async () => (capabilities ? { capabilities } : {}),
  } as unknown as Response;
}

describe('G1 isChatCapableOllamaCapabilities — 能力分类', () => {
  it('image-only（`x/flux2-klein:latest` 的真实能力）⇒ 非对话', () => {
    expect(isChatCapableOllamaCapabilities(['image'])).toBe(false);
  });

  it('embedding-only ⇒ 非对话', () => {
    expect(isChatCapableOllamaCapabilities(['embedding'])).toBe(false);
  });

  it('image + embedding（多个已知非对话能力）⇒ 非对话', () => {
    expect(isChatCapableOllamaCapabilities(['image', 'embedding'])).toBe(false);
  });

  it.each(['completion', 'tools', 'vision', 'thinking'])(
    '%s ⇒ 对话可用',
    (cap) => {
      expect(isChatCapableOllamaCapabilities([cap])).toBe(true);
    },
  );

  it('Ollama 真实对话模型能力（completion+tools+thinking）⇒ 对话可用', () => {
    expect(isChatCapableOllamaCapabilities(['completion', 'tools', 'thinking'])).toBe(true);
  });

  it('对话能力与非对话能力同时出现 ⇒ 以对话优先（能聊就不隐藏）', () => {
    expect(isChatCapableOllamaCapabilities(['image', 'completion'])).toBe(true);
  });

  it('⚠️ fail-open：空数组 / undefined / null ⇒ 可用', () => {
    expect(isChatCapableOllamaCapabilities([])).toBe(true);
    expect(isChatCapableOllamaCapabilities(undefined)).toBe(true);
    expect(isChatCapableOllamaCapabilities(null)).toBe(true);
  });

  it('⚠️ fail-open：只有未知能力词 ⇒ 可用（不因新词藏掉今天还能用的模型）', () => {
    expect(isChatCapableOllamaCapabilities(['audio'])).toBe(true);
    expect(isChatCapableOllamaCapabilities(['image', 'audio'])).toBe(true);
  });
});

describe('G1b isChatCapableModel / filterChatCapableEntries — 只作用于 Ollama 系', () => {
  it('Ollama 条目：capabilities=["image"] 的模型 ⇒ 不可对话', () => {
    const entry = makeEntry({
      models: ['llama3', 'x/flux2-klein:latest'],
      modelMeta: {
        'llama3': { capabilities: ['completion', 'tools'] },
        'x/flux2-klein:latest': { capabilities: ['image'] },
      },
    });
    expect(isChatCapableModel(entry, 'llama3')).toBe(true);
    expect(isChatCapableModel(entry, 'x/flux2-klein:latest')).toBe(false);
  });

  it('Ollama 条目：没有 modelMeta ⇒ 未知能力 fail-open（可用）', () => {
    const entry = makeEntry({ models: ['mystery-model'] });
    expect(isChatCapableModel(entry, 'mystery-model')).toBe(true);
  });

  it('非 Ollama 条目即使 modelMeta 写着 image 也不受影响', () => {
    const entry = makeEntry({
      name: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      providerId: 'openai',
      models: ['gpt-4o'],
      modelMeta: { 'gpt-4o': { capabilities: ['image'] } },
    });
    expect(isChatCapableModel(entry, 'gpt-4o')).toBe(true);
    expect(filterChatCapableEntries([entry])).toEqual([entry]);
  });

  it('filterChatCapableEntries 剔除已知非对话模型，保留未知能力模型', () => {
    const entry = makeEntry({
      models: ['llama3', 'x/flux2-klein:latest', 'mystery-model'],
      modelMeta: {
        'llama3': { capabilities: ['completion', 'tools'] },
        'x/flux2-klein:latest': { capabilities: ['image'] },
      },
    });
    const [filtered] = filterChatCapableEntries([entry]);
    expect(filtered.models).toEqual(['llama3', 'mystery-model']);
    // 不修改原对象（Redux 不可变）
    expect(entry.models).toEqual(['llama3', 'x/flux2-klein:latest', 'mystery-model']);
  });

  it('没有剔除时返回**原数组引用**（避免无谓 re-render）', () => {
    const entries = [makeEntry({ models: ['llama3'] })];
    expect(filterChatCapableEntries(entries)).toBe(entries);
  });
});

describe('isOllamaFamilyEntry / ollamaRootFromBaseUrl', () => {
  it('识别 Ollama 条目的四种历史形态', () => {
    expect(isOllamaFamilyEntry(makeEntry({ name: 'Ollama', baseUrl: undefined }))).toBe(true);
    expect(isOllamaFamilyEntry(makeEntry({ name: '本地模型', providerId: 'ollama', baseUrl: undefined }))).toBe(true);
    expect(
      isOllamaFamilyEntry(makeEntry({ name: '自定义', validation: { strategy: 'ollama-tags' }, baseUrl: undefined })),
    ).toBe(true);
    expect(
      isOllamaFamilyEntry(makeEntry({ name: '自定义', baseUrl: 'http://localhost:11434/v1' })),
    ).toBe(true);
  });

  it('不把别的 provider 误判成 Ollama', () => {
    expect(isOllamaFamilyEntry(makeEntry({ name: 'DeepSeek', baseUrl: 'https://api.deepseek.com' }))).toBe(false);
  });

  it('从 OpenAI 兼容 baseUrl 还原原生 API root（与 /api/tags 探测同一条规则）', () => {
    expect(ollamaRootFromBaseUrl('http://127.0.0.1:11434/v1')).toBe('http://127.0.0.1:11434');
    expect(ollamaRootFromBaseUrl('http://127.0.0.1:11434/v1/')).toBe('http://127.0.0.1:11434');
    expect(ollamaRootFromBaseUrl('http://127.0.0.1:11434')).toBe('http://127.0.0.1:11434');
    expect(ollamaRootFromBaseUrl('')).toBe('');
  });
});

describe('G4a fetchOllamaModelCapabilities — mock fetch，2 个模型', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    __clearOllamaCapabilityCache();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('POST {root}/api/show，按模型返回 capabilities（含 /v1 剥离）', async () => {
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const { model } = JSON.parse(String(init.body));
      if (model === 'x/flux2-klein:latest') return showResponse(['image']);
      return showResponse(['completion', 'tools', 'thinking']);
    });

    const caps = await fetchOllamaModelCapabilities('http://127.0.0.1:11434/v1', [
      'llama3',
      'x/flux2-klein:latest',
    ]);

    expect(caps).toEqual({
      'llama3': ['completion', 'tools', 'thinking'],
      'x/flux2-klein:latest': ['image'],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // 原生 API 在 root，不能打到 /v1/api/show
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      'http://127.0.0.1:11434/api/show',
      'http://127.0.0.1:11434/api/show',
    ]);
    const bodies = fetchMock.mock.calls.map((c) => JSON.parse(String(c[1].body)));
    expect(bodies).toEqual([{ model: 'llama3' }, { model: 'x/flux2-klein:latest' }]);
  });

  it('单个模型失败不影响其它模型：失败者返回 null', async () => {
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const { model } = JSON.parse(String(init.body));
      if (model === 'broken') return { ok: false, status: 500, json: async () => ({}) } as unknown as Response;
      return showResponse(['completion']);
    });

    const caps = await fetchOllamaModelCapabilities('http://127.0.0.1:11434', ['broken', 'ok-model']);
    expect(caps.broken).toBeNull();
    expect(caps['ok-model']).toEqual(['completion']);
  });

  it('成功结果有缓存：同一模型第二次不再发请求', async () => {
    fetchMock.mockResolvedValue(showResponse(['completion']));
    await fetchOllamaModelCapabilities('http://127.0.0.1:11434', ['llama3']);
    await fetchOllamaModelCapabilities('http://127.0.0.1:11434', ['llama3']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('G5 探测失败 ⇒ fail-open（不隐藏任何模型）', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    __clearOllamaCapabilityCache();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Ollama 不可达（fetch reject）⇒ 全部 null，不抛错', async () => {
    fetchMock.mockRejectedValue(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
    const caps = await fetchOllamaModelCapabilities('http://127.0.0.1:11434', ['llama3', 'x/flux2-klein:latest']);
    expect(caps).toEqual({ 'llama3': null, 'x/flux2-klein:latest': null });
  });

  it('老版本 Ollama 不回 capabilities 字段 ⇒ null（未知，不是非对话）', async () => {
    fetchMock.mockResolvedValue(showResponse(undefined));
    const caps = await fetchOllamaModelCapabilities('http://127.0.0.1:11434', ['llama3']);
    expect(caps.llama3).toBeNull();
  });

  it('探测失败后选择器判定仍为「可用」（fail-open 端到端）', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    const entry = makeEntry({ models: ['x/flux2-klein:latest'] });

    const probes = await probeOllamaCapabilities([entry]);
    // 探测失败 ⇒ 不产出任何条目结果（不会写 null 覆盖）
    expect(probes).toEqual([]);
    // 没有能力元数据 ⇒ 选择器不能隐藏（旧实现允许它，但错误文案会兜底）
    expect(isChatCapableModel(entry, 'x/flux2-klein:latest')).toBe(true);
  });
});

describe('G4b probeOllamaCapabilities / mergeCapabilitiesIntoEntry', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    __clearOllamaCapabilityCache();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('只探测 Ollama 条目且只探测缺能力的模型（幂等）', async () => {
    fetchMock.mockResolvedValue(showResponse(['image']));
    const ollama = makeEntry({
      models: ['x/flux2-klein:latest', 'known'],
      modelMeta: { known: { capabilities: ['completion'] } },
    });
    const openai = makeEntry({
      id: 'openai-1',
      name: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      models: ['gpt-4o'],
    });

    const probes = await probeOllamaCapabilities([ollama, openai]);
    expect(probes).toEqual([
      { entryId: 'api-llm-ollama-1', capabilities: { 'x/flux2-klein:latest': ['image'] } },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('历史条目没有 baseUrl ⇒ 用 Ollama 默认地址探测（只读，猜错也只是失败 fail-open）', async () => {
    fetchMock.mockResolvedValue(showResponse(['image']));
    const legacy = makeEntry({ baseUrl: undefined, models: ['x/flux2-klein:latest'] });

    const probes = await probeOllamaCapabilities([legacy]);

    expect(probes).toEqual([
      { entryId: 'api-llm-ollama-1', capabilities: { 'x/flux2-klein:latest': ['image'] } },
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:11434/api/show');
  });

  it('mergeCapabilitiesIntoEntry 写入 capabilities 且保留用户显式设的窗口', () => {
    const entry = makeEntry({
      models: ['llama3'],
      modelMeta: { llama3: { contextWindow: 32_000 } },
    });
    const merged = mergeCapabilitiesIntoEntry(entry, { llama3: ['completion', 'tools'] });
    expect(merged?.modelMeta?.llama3).toEqual({
      contextWindow: 32_000,
      capabilities: ['completion', 'tools'],
    });
    // 原对象不被修改
    expect(entry.modelMeta?.llama3).toEqual({ contextWindow: 32_000 });
  });

  it('能力未变化 ⇒ 返回 null（调用方据此跳过落盘）', () => {
    const entry = makeEntry({
      models: ['llama3'],
      modelMeta: { llama3: { capabilities: ['completion'] } },
    });
    expect(mergeCapabilitiesIntoEntry(entry, { llama3: ['completion'] })).toBeNull();
  });
});
