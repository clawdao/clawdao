/**
 * plan 065 Δ161 — ⭐ 降级重发**必须复用同一个幂等键**。
 *
 * ── 为什么这条要单独开一个文件 ────────────────────────────────────────────
 * 现有两份测试**各自都成立**，中间那一跳没人覆盖：
 *   · `gatewayIdempotency.test.ts` 钉了「重试期间键必须稳定」，
 *     但它只走 `llmClient.chat()` ⇒ 走的是 `callWithAdaptiveRetry`；
 *   · `client.streamSse.test.ts` 钉了 20 条降级行为，但它用的是
 *     **第三方 provider** ⇒ `buildRoutedRequest` 压根不生成幂等键
 *     （`if (isOfficialGatewayProviderId(req.provider))` 那道门）。
 *   ⇒ 「官方网关 × 流式降级」这个组合，两边都没测。
 *   这正是「两侧测试各自成立 ≠ 中间那一跳被覆盖」。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────────
 * `client.ts` 的降级路径发**两次**请求，而两次各自调 `buildRoutedRequest`：
 *   第 1 次：`:430`  `body: JSON.stringify({ ...(await buildRoutedRequest(options)), stream: true })`
 *   第 2 次：`:483`  `return this.streamViaNonStreaming(options)`
 *                 → `:363 this.chat(options)` → `:287 buildRoutedRequest(options)` **又来一次**
 * 而 `buildRoutedRequest` 的 `:251` 是
 *   `options.idempotencyKey?.trim() || newCallIdempotencyKey()`
 * ⇒ 没显式传键时**每次都现生成一个** ⇒ 两次拿到**两个不同的键**。
 *
 * 服务端按 `(user_id, consumption_key)` 去重 ⇒ 两个键 = 两次独立调用 = **各记一笔**。
 * ⇒ 「用户只发了一条消息，官方网关记了两笔算力」。
 *
 * ⚠️ 而这条降级路径**存在的原因**就是「第一次那个请求可能已经落过账」——
 * Δ151 的注释自己写着「这份回答已经在官方网关侧落过账了（D6）」。
 * 也就是说：**最该靠幂等键兜住的场景，恰恰是幂等键失效的场景。**
 *
 * ── 形状上的证据 ────────────────────────────────────────────────────────
 * `buildRoutedRequest` 的入参注释早就写好了正确的用法：
 *   「调用方显式给了就用它（同一逻辑动作的多次 chat() 调用要共用一个键）」
 * —— 缺的不是机制，是 `streamChat` **没有把第一次拿到的键传下去**。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ProviderConfig } from '../catalog';
import { OFFICIAL_GATEWAY_PROVIDER_ID } from '../officialGateway';

const fetchWithAuthMock = vi.fn();
vi.mock('../../http/gatewayService', () => ({
  fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args),
}));

const resolveKeyMock = vi.fn();
vi.mock('../officialGateway', async () => {
  const actual = await vi.importActual<typeof import('../officialGateway')>('../officialGateway');
  return {
    ...actual,
    resolveOfficialGatewayChatApiKey: () => resolveKeyMock(),
  };
});

import { llmClient } from '../client';
import type { StreamChatOptions } from '../types';

const gatewayProvider: ProviderConfig = {
  providerId: OFFICIAL_GATEWAY_PROVIDER_ID,
  id: 'api-llm-ddn-official',
  name: 'DDN 官方算力',
  category: 'llm',
  baseUrl: 'https://api.limschain.com',
  models: [ 'ddn-chat-pro' ],
  enabled: true,
} as unknown as ProviderConfig;

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
    body: { cancel: async () => {} },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
    body: new ReadableStream({
      start(controller) {
        for (const f of frames) controller.enqueue(encoder.encode(f));
        controller.close();
      },
    }),
  } as unknown as Response;
}

const frame = (event: string, data: unknown) =>
  `data: ${JSON.stringify({ event, data, incremental: true })}\n\n`;

/** 取出每次 fetchWithAuth 调用实际发出的 body。 */
function sentBodies(): any[] {
  return fetchWithAuthMock.mock.calls.map(c => JSON.parse(String(c[1]?.body)));
}

function opts(over: Partial<StreamChatOptions> = {}): StreamChatOptions {
  return {
    provider: gatewayProvider,
    model: 'ddn-chat-pro',
    messages: [ { role: 'user', content: '你好' } ],
    onChunk: () => {},
    ...over,
  } as StreamChatOptions;
}

beforeEach(() => {
  fetchWithAuthMock.mockReset();
  resolveKeyMock.mockReset();
  resolveKeyMock.mockResolvedValue('lims_test_token');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Δ161 降级重发必须复用同一个幂等键', () => {
  it('旧 sidecar 回非 SSE 且不是完整答案 → 重发用**同一个**键', async () => {
    // 第 1 次：ok + application/json + `success:false`
    //   ⇒ `readCompletedJsonAnswer` 返回 null（`:409`）⇒ 走重发。
    // 第 2 次：正常非流式结果。
    fetchWithAuthMock
      .mockResolvedValueOnce(jsonResponse({ success: false, error: 'boom' }))
      .mockResolvedValueOnce(jsonResponse({ success: true, text: 'hi' }));

    await llmClient.streamChat(opts());

    // 前置自证：**确实**发了两次。若只有一次，本组后半段的比较毫无意义。
    expect(fetchWithAuthMock).toHaveBeenCalledTimes(2);

    const [ first, second ] = sentBodies();
    // ⚠️ 破坏点：两次各自 `buildRoutedRequest`（键现生成）→ 不等 → 本条红。
    expect(second.idempotencyKey, '降级重发换了一个幂等键 —— 服务端按 (user_id, consumption_key) '
      + '去重，两个键就是两次独立调用 = 同一个用户回合扣两次算力').toBe(first.idempotencyKey);
    // 反向对照：键必须**非空**。两条都为空时 `toBe` 恒成立 ⇒ 上面那条会假绿。
    expect(first.idempotencyKey).toBeTruthy();
    expect(second.idempotencyKey).toBeTruthy();
  });

  it('sidecar 没起来（fetch 直接抛）→ 重发用**同一个**键', async () => {
    // 这一支走的是 `:441` 的 catch（`isAbortError` 之外），
    // 与上面那条是**不同的代码路径**，但同样会二次 `buildRoutedRequest`。
    fetchWithAuthMock
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValueOnce(jsonResponse({ success: true, text: 'hi' }));

    await llmClient.streamChat(opts());

    expect(fetchWithAuthMock).toHaveBeenCalledTimes(2);
    const [ first, second ] = sentBodies();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(first.idempotencyKey).toBeTruthy();
  });

  it('调用方显式给了键 → 降级后仍然是**那个**键（不被现生成的覆盖）', async () => {
    fetchWithAuthMock
      .mockResolvedValueOnce(jsonResponse({ success: false, error: 'boom' }))
      .mockResolvedValueOnce(jsonResponse({ success: true, text: 'hi' }));

    await llmClient.streamChat(opts({ idempotencyKey: 'turn-stable-1' } as Partial<StreamChatOptions>));

    const [ first, second ] = sentBodies();
    expect(first.idempotencyKey).toBe('turn-stable-1');
    expect(second.idempotencyKey).toBe('turn-stable-1');
  });
});

describe('Δ161 对照组（没有降级时不该有多余的东西）', () => {
  it('真流式正常跑完 → 只发一次，键非空', async () => {
    // 反向对照：证明上面那两条红的是「**多发了第二次**」，
    // 而不是「这个键机制压根不工作」。
    fetchWithAuthMock.mockResolvedValueOnce(
      sseResponse([ frame('chat', { content: '你' }), frame('finish', { content: '你好' }) ]),
    );

    await llmClient.streamChat(opts());

    expect(fetchWithAuthMock).toHaveBeenCalledTimes(1);
    expect(sentBodies()[0].idempotencyKey).toBeTruthy();
  });

  it('用户主动取消（AbortError）→ **不重发**，也就没有第二次的键问题', async () => {
    // 这一条钉住「取消不重发」：取消后退回非流式等于白烧一次算力。
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    fetchWithAuthMock.mockRejectedValueOnce(abort);

    await expect(llmClient.streamChat(opts())).rejects.toBeTruthy();

    expect(fetchWithAuthMock).toHaveBeenCalledTimes(1);
  });
});
