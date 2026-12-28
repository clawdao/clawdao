/**
 * client.test.ts — Plan 037-A：LlmClient 的 timeoutMs 链路与 embed()。
 *
 * 两个 seam：
 *   - chat → fetchWithAuth（mock）：验证 timeoutMs 以 AbortSignal 传入、
 *     超时错误信息可辨识（「超时」而非「无法连接」）。
 *   - embed → global fetch（stub）：验证 POST {baseUrl}/embeddings、
 *     与 chat 相同的 provider/baseUrl/apiKey 解析路径、超时辨识。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ProviderConfig } from '../catalog';

const fetchWithAuthMock = vi.fn();
vi.mock('../../http/gatewayService', () => ({
  fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args),
}));

import { llmClient } from '../client';

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

const provider: ProviderConfig = {
  id: 'row-id-not-wire-id',
  name: 'MiniMax (CN)',
  category: 'llm',
  baseUrl: 'https://api.minimaxi.com/v1',
  apiKey: 'sk-test',
  models: ['MiniMax-M3'],
  enabled: true,
};

beforeEach(() => {
  fetchWithAuthMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('llmClient.chat timeoutMs', () => {
  it('passes an AbortSignal to fetchWithAuth when timeoutMs is set', async () => {
    fetchWithAuthMock.mockResolvedValue(jsonResponse({ success: true, text: 'hi' }));
    const spy = vi.spyOn(AbortSignal, 'timeout');

    await llmClient.chat({
      provider,
      model: 'MiniMax-M3',
      messages: [{ role: 'user', content: 'hi' }],
      timeoutMs: 1234,
    });

    expect(spy).toHaveBeenCalledWith(1234);
    const init = fetchWithAuthMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('sends no signal when timeoutMs is unset (legacy behavior)', async () => {
    fetchWithAuthMock.mockResolvedValue(jsonResponse({ success: true, text: 'hi' }));
    const spy = vi.spyOn(AbortSignal, 'timeout');

    await llmClient.chat({
      provider,
      model: 'MiniMax-M3',
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(spy).not.toHaveBeenCalled();
    const init = fetchWithAuthMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeUndefined();
  });

  it('surfaces a distinguishable 超时 error on AbortSignal.timeout abort', async () => {
    fetchWithAuthMock.mockRejectedValue(new DOMException('The operation timed out', 'TimeoutError'));

    await expect(
      llmClient.chat({
        provider,
        model: 'MiniMax-M3',
        messages: [{ role: 'user', content: 'hi' }],
        timeoutMs: 8000,
      }),
    ).rejects.toThrow(/超时（8000ms）/);
  });

  it('keeps the generic sidecar-unreachable message for non-timeout failures', async () => {
    fetchWithAuthMock.mockRejectedValue(new Error('fetch failed'));

    await expect(
      llmClient.chat({
        provider,
        model: 'MiniMax-M3',
        messages: [{ role: 'user', content: 'hi' }],
        timeoutMs: 8000,
      }),
    ).rejects.toThrow(/无法连接到 Agent服务/);
  });
});

describe('llmClient.embed', () => {
  const EMBED_OK = {
    data: [{ embedding: [0.1, 0.2, 0.3], index: 0 }],
    usage: { prompt_tokens: 3, total_tokens: 3 },
  };

  function stubFetch(body: unknown = EMBED_OK, status = 200): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async () => jsonResponse(body, status));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('POSTs {baseUrl}/embeddings reusing the chat provider route (name-derived id, entry key)', async () => {
    const fetchMock = stubFetch();

    const result = await llmClient.embed({
      provider,
      model: 'embo-01',
      input: ['a', 'b'],
      timeoutMs: 5000,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.minimaxi.com/v1/embeddings');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    expect(JSON.parse(init.body as string)).toEqual({ model: 'embo-01', input: ['a', 'b'] });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(result.vectors).toEqual([[0.1, 0.2, 0.3]]);
    expect(result.usage).toEqual({ promptTokens: 3, totalTokens: 3 });
  });

  it('omits the Authorization header when no apiKey resolves', async () => {
    const fetchMock = stubFetch();

    await llmClient.embed({
      provider: { ...provider, apiKey: undefined },
      model: 'embo-01',
      input: ['a'],
    });

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('falls back to the OpenAI default baseUrl when the entry carries none', async () => {
    const fetchMock = stubFetch();

    await llmClient.embed({
      provider: { ...provider, baseUrl: undefined },
      model: 'text-embedding-3-large',
      input: ['a'],
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/embeddings');
  });

  it('surfaces a distinguishable 超时 error on abort', async () => {
    const fetchMock = vi.fn(async () => {
      throw new DOMException('The operation timed out', 'TimeoutError');
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      llmClient.embed({ provider, model: 'embo-01', input: ['a'], timeoutMs: 3000 }),
    ).rejects.toThrow(/超时（3000ms）/);
  });

  it('throws on HTTP error and on missing embedding data', async () => {
    stubFetch('rate limited', 429);
    await expect(llmClient.embed({ provider, model: 'm', input: ['a'] })).rejects.toThrow(/HTTP 429/);

    stubFetch({ data: [] });
    await expect(llmClient.embed({ provider, model: 'm', input: ['a'] })).rejects.toThrow(/缺少 embedding/);
  });
});
