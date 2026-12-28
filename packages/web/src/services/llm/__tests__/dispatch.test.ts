/**
 * dispatch.test.ts — Plan 037-A v3 统一 LLM dispatch 单元测试。
 *
 * 钉住 037-A §4 的行为契约：
 *   - 选模型走 resolveModelConfig 4 步 fallback（尊重 activeModelIds.llm）
 *   - modelOverride.entryId 绕过 resolver
 *   - provider id 走 providerIdFromDisplayName（MiniMax (CN) → minimax-cn）
 *   - entry.baseUrl / apiKey 直达 wire（registry 空时 entry 兜底）
 *   - chatParams 三层合并：entry < USE_CASE_DEFAULTS < per-call
 *   - per-use-case timeoutMs → AbortSignal.timeout
 *   - 不双重包装 retry（/api/llm/chat 恰好 1 次调用）
 *   - 无 enabled entry 时抛带 useCase + activeModelIds.llm 的清晰错误
 *   - llmEmbed 走 client.embed，无硬编码 model id
 *
 * 网络层 mock 在 fetchWithAuth（chat/auth 路径）与 global fetch（embed
 * 直连 provider 路径）两个 seam 上。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ModelEntry } from '../catalog';
import type { ModelState } from '../../../store/modelSlice';
import type { Employee } from '@clawdao/shared-types';

const fetchWithAuthMock = vi.fn();
vi.mock('../../http/gatewayService', () => ({
  fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args),
}));

import { llmComplete, llmEmbed, USE_CASE_DEFAULTS, type LlmDispatchContext, type LlmUseCase } from '../dispatch';
import { __resetForTest } from '../providerAuth';

// ── fixtures ──────────────────────────────────────────────────────────

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function makeEntry(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'api-llm-openai-1',
    name: 'OpenAI',
    type: 'llm',
    category: 'api',
    enabled: true,
    models: ['gpt-4o'],
    defaultModel: 'gpt-4o',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-entry-key',
    ...overrides,
  } as ModelEntry;
}

function makeState(entries: ModelEntry[], activeLlm: string | null = null): ModelState {
  return {
    entries,
    activeModelIds: { llm: activeLlm, stt: null, tts: null, vision: null, image: null },
    activeModelByCapability: {},
    validationStatus: {},
  } as ModelState;
}

function makeCtx(modelState: ModelState, ceo: Employee | null = null): LlmDispatchContext {
  return { ceo, employees: ceo ? [ceo] : [], modelState };
}

function chatCallBody(): Record<string, unknown> {
  const call = fetchWithAuthMock.mock.calls.find((c) => c[0] === '/api/llm/chat');
  expect(call, 'expected a /api/llm/chat call').toBeDefined();
  return JSON.parse((call![1] as RequestInit).body as string);
}

function chatCallCount(): number {
  return fetchWithAuthMock.mock.calls.filter((c) => c[0] === '/api/llm/chat').length;
}

const CHAT_OK = { success: true, text: 'OK', usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 } };

beforeEach(() => {
  fetchWithAuthMock.mockReset();
  __resetForTest();
  fetchWithAuthMock.mockImplementation(async (path: string) => {
    if (path === '/api/auth/list') return jsonResponse({ providers: [] });
    if (path === '/api/llm/chat') return jsonResponse(CHAT_OK);
    throw new Error(`unexpected fetchWithAuth path: ${path}`);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// ── llmComplete ───────────────────────────────────────────────────────

describe('llmComplete', () => {
  it('respects activeModelIds.llm over first-enabled entry', async () => {
    const openai = makeEntry();
    const minimax = makeEntry({
      id: 'api-llm-minimax-1',
      name: 'MiniMax (CN)',
      models: ['MiniMax-M3'],
      defaultModel: 'MiniMax-M3',
      baseUrl: 'https://api.minimaxi.com/v1',
    });
    // OpenAI first — a naive "first enabled" pick would take it.
    const ctx = makeCtx(makeState([openai, minimax], 'api-llm-minimax-1'));

    const result = await llmComplete({ useCase: 'generic', prompt: 'hi' }, ctx);

    const body = chatCallBody();
    expect(body.model).toBe('MiniMax-M3');
    expect(result.resolved.entryId).toBe('api-llm-minimax-1');
    expect(result.resolved.model).toBe('MiniMax-M3');
    expect(result.text).toBe('OK');
    expect(result.usage?.totalTokens).toBe(3);
  });

  it('modelOverride.entryId bypasses the resolver chain', async () => {
    const openai = makeEntry();
    const other = makeEntry({ id: 'api-llm-other-1', name: 'DeepSeek', models: ['deepseek-v4-flash'], defaultModel: 'deepseek-v4-flash' });
    const ctx = makeCtx(makeState([openai, other], 'api-llm-openai-1'));

    const result = await llmComplete(
      { useCase: 'generic', prompt: 'hi', modelOverride: { entryId: 'api-llm-other-1' } },
      ctx,
    );

    expect(chatCallBody().model).toBe('deepseek-v4-flash');
    expect(result.resolved.entryId).toBe('api-llm-other-1');
  });

  it('derives the wire provider id via providerIdFromDisplayName (MiniMax (CN) → minimax-cn)', async () => {
    const minimax = makeEntry({ id: 'api-llm-minimax-1', name: 'MiniMax (CN)' });
    const ctx = makeCtx(makeState([minimax]));

    const result = await llmComplete({ useCase: 'generic', prompt: 'hi' }, ctx);

    expect(chatCallBody().provider).toBe('minimax-cn');
    expect(result.resolved.provider).toBe('minimax-cn');
  });

  it('sends entry.baseUrl and entry apiKey on the wire', async () => {
    const entry = makeEntry({ baseUrl: 'https://custom.example.com/v1', apiKey: 'sk-custom' });
    const ctx = makeCtx(makeState([entry]));

    await llmComplete({ useCase: 'generic', prompt: 'hi' }, ctx);

    const body = chatCallBody();
    expect(body.baseUrl).toBe('https://custom.example.com/v1');
    expect(body.apiKey).toBe('sk-custom');
  });

  it('merges chatParams: entry.chatParams < USE_CASE_DEFAULTS < per-call', async () => {
    const entry = makeEntry({ chatParams: { temperature: 0.9, top_p: 0.5 } });
    const ctx = makeCtx(makeState([entry]));

    await llmComplete(
      { useCase: 'cron-trigger', prompt: 'hi', chatParams: { temperature: 0.1 } },
      ctx,
    );

    const params = chatCallBody().chatParams as Record<string, unknown>;
    // per-call wins over use-case default (0.3) and entry default (0.9)
    expect(params.temperature).toBe(0.1);
    // use-case default fills what per-call didn't specify
    expect(params.max_tokens).toBe(256);
    // entry default survives when no layer overrides it
    expect(params.top_p).toBe(0.5);
  });

  it('applies per-use-case timeoutMs (cron-trigger=30s, tool-rec=15s) via AbortSignal.timeout', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    const ctx = makeCtx(makeState([makeEntry()]));

    await llmComplete({ useCase: 'cron-trigger', prompt: 'hi' }, ctx);
    expect(spy).toHaveBeenCalledWith(30_000);

    spy.mockClear();
    await llmComplete({ useCase: 'tool-rec', prompt: 'hi' }, ctx);
    expect(spy).toHaveBeenCalledWith(15_000);

    spy.mockClear();
    await llmComplete({ useCase: 'tool-rec', prompt: 'hi', timeoutMs: 5_000 }, ctx);
    expect(spy).toHaveBeenCalledWith(5_000);
  });

  it('does NOT double-wrap retry: exactly one /api/llm/chat call on success', async () => {
    const ctx = makeCtx(makeState([makeEntry()]));
    await llmComplete({ useCase: 'generic', prompt: 'hi' }, ctx);
    expect(chatCallCount()).toBe(1);
  });

  it('does NOT retry unrecognized failures itself (single call, error propagates)', async () => {
    fetchWithAuthMock.mockImplementation(async (path: string) => {
      if (path === '/api/auth/list') return jsonResponse({ providers: [] });
      if (path === '/api/llm/chat') return jsonResponse({ success: false, error: 'vendor exploded' });
      throw new Error(`unexpected: ${path}`);
    });
    const ctx = makeCtx(makeState([makeEntry()]));

    await expect(llmComplete({ useCase: 'generic', prompt: 'hi' }, ctx)).rejects.toThrow('vendor exploded');
    expect(chatCallCount()).toBe(1);
  });

  it('throws a clear error naming the useCase and activeModelIds.llm when no enabled entry', async () => {
    const ctx = makeCtx(makeState([], 'gone-entry-id'));

    await expect(llmComplete({ useCase: 'cron-trigger', prompt: 'hi' }, ctx)).rejects.toThrow(
      /useCase 'cron-trigger'.*activeModelIds\.llm=gone-entry-id/,
    );
    // no network call should have happened
    expect(chatCallCount()).toBe(0);
  });

  it('throws when the only entry is disabled', async () => {
    const ctx = makeCtx(makeState([makeEntry({ enabled: false })]));
    await expect(llmComplete({ useCase: 'strategy', prompt: 'hi' }, ctx)).rejects.toThrow(/no enabled LLM entry/);
  });
});

describe('USE_CASE_DEFAULTS', () => {
  it('pins the full 7-use-case defaults table (037-A §2)', () => {
    expect(USE_CASE_DEFAULTS).toEqual({
      'cron-trigger': { timeoutMs: 30_000, maxTokens: 256, temperature: 0.3 },
      'task-decomp': { timeoutMs: 60_000, maxTokens: 2048, temperature: 0.5 },
      'strategy': { timeoutMs: 60_000, maxTokens: 4096, temperature: 0.7 },
      'tool-rec': { timeoutMs: 15_000, maxTokens: 512, temperature: 0.3 },
      'memory-embed': { timeoutMs: 30_000, maxTokens: 0, temperature: 0 },
      'metadata-gen': { timeoutMs: 60_000, maxTokens: 400, temperature: 0.3 },
      'generic': { timeoutMs: 60_000, maxTokens: 1024, temperature: 0.7 },
    });
    // exhaustive over the LlmUseCase union
    const allUseCases: LlmUseCase[] = [
      'cron-trigger', 'task-decomp', 'strategy', 'tool-rec', 'memory-embed', 'metadata-gen', 'generic',
    ];
    expect(Object.keys(USE_CASE_DEFAULTS).sort()).toEqual([...allUseCases].sort());
  });
});

// ── llmEmbed ──────────────────────────────────────────────────────────

describe('llmEmbed', () => {
  const EMBED_OK = {
    data: [
      { embedding: [0.3, 0.4], index: 1 },
      { embedding: [0.1, 0.2], index: 0 },
    ],
    usage: { prompt_tokens: 5, total_tokens: 5 },
  };

  function stubEmbedFetch(): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async () => jsonResponse(EMBED_OK));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('routes through client.embed with the resolved provider route and model', async () => {
    const fetchMock = stubEmbedFetch();
    const entry = makeEntry({
      name: 'MiniMax (CN)',
      baseUrl: 'https://api.minimaxi.com/v1',
      apiKey: 'sk-mm',
      models: ['embo-01'],
      defaultModel: 'embo-01',
    });
    const ctx = makeCtx(makeState([entry]));

    const result = await llmEmbed({ useCase: 'memory-embed', input: ['hello', 'world'] }, ctx);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.minimaxi.com/v1/embeddings');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-mm');
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('embo-01');
    expect(body.input).toEqual(['hello', 'world']);
    // vectors re-ordered by index
    expect(result.vectors).toEqual([[0.1, 0.2], [0.3, 0.4]]);
    expect(result.usage).toEqual({ promptTokens: 5, totalTokens: 5 });
    expect(result.resolved).toEqual({ provider: 'minimax-cn', model: 'embo-01' });
  });

  it('uses the resolved entry model — no hardcoded model id', async () => {
    const fetchMock = stubEmbedFetch();
    const ctx = makeCtx(makeState([makeEntry({ defaultModel: 'my-embed-model' })]));

    await llmEmbed({ useCase: 'memory-embed', input: ['x'] }, ctx);

    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.model).toBe('my-embed-model');
    expect(body.model).not.toBe('text-embedding-3-small');
  });

  it('applies the memory-embed timeoutMs via AbortSignal.timeout', async () => {
    stubEmbedFetch();
    const spy = vi.spyOn(AbortSignal, 'timeout');
    const ctx = makeCtx(makeState([makeEntry()]));

    await llmEmbed({ useCase: 'memory-embed', input: ['x'] }, ctx);

    expect(spy).toHaveBeenCalledWith(30_000);
  });

  it('throws a clear error when no enabled entry', async () => {
    const ctx = makeCtx(makeState([], null));
    await expect(llmEmbed({ useCase: 'memory-embed', input: ['x'] }, ctx)).rejects.toThrow(
      /useCase 'memory-embed'.*activeModelIds\.llm=null/,
    );
  });
});
