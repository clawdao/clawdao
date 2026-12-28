/**
 * plan 065 §0.0 Δ37 — 客户端侧官方网关幂等键。
 *
 * ── 补的是 D5 里一直没落地的那一半 ──────────────────────────────────────
 * D5 冻结的是「客户端每次请求带 `idempotency-key`（turn 级 UUID），
 * 服务端落在 `entitlement_consumption.consumption_key` 上，同 key 重放只记一次」。
 * 服务端那一半在 Δ13~Δ30 做完了，**客户端这一半一直是空的** ——
 * 全仓 grep `idempotency_key` / `x-idempotency-key` 零命中，
 * 于是每次请求都退化到服务端的随机 `requestId`，
 * 传输层重试会被当成新调用再记一笔。
 *
 * ── 这几条守的是三件「错了但不会报错」的事 ──────────────────────────────
 *   1. **只对官方网关发**。发给 OpenAI / Anthropic 等第三方厂商，
 *      等于把我们内部的调用 id 泄露出去 —— 而这条不会报任何错。
 *   2. **重试之间是同一个键**。这是幂等的全部意义：
 *      重试 = 同一次调用，不是两次调用。键每次都变的话，
 *      幂等形同虚设，而且**测试会一直是绿的**。
 *   3. **粒度是一次模型调用，不是一个用户回合**。CEO 编排下一个回合会
 *      展开成很多次模型调用；共用一个键会让第 2 次起全部命中幂等而
 *      **不扣费**（服务端 `record()` 命中既有记录就不扣）= 白送。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ProviderConfig } from '../catalog';
import { OFFICIAL_GATEWAY_PROVIDER_ID } from '../officialGateway';

const fetchWithAuthMock = vi.fn();
vi.mock('../../http/gatewayService', () => ({
  fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args),
}));

// 官方网关的 bearer 走的是「按调用取、不落盘」的路（ADR-045 §2.1），
// 这里给一个有值和一个空值两种，分别对应「已登录」和「未登录」。
const resolveKeyMock = vi.fn();
vi.mock('../officialGateway', async () => {
  const actual = await vi.importActual<typeof import('../officialGateway')>('../officialGateway');
  return {
    ...actual,
    resolveOfficialGatewayChatApiKey: () => resolveKeyMock(),
  };
});

import { llmClient } from '../client';

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

// ⚠️ 必须用 `providerId`，不能用 `id`。
//   `resolveProviderRoute` 的取值顺序是 `providerId` → 显示名 mangling → `id`，
//   而「DDN 官方算力」经 `providerIdFromDisplayName` 会被剥成 `ddn-`
//   （非 ASCII 全被 `[^a-z0-9-]` 去掉）—— 正是 officialGateway.test.ts 记的那个坑。
//   真实链路靠 `buildOfficialGatewayEntry` 显式写下的 `providerId: 'ddn-official'`。
//   `id` 是 ModelEntry 的行 id（"api-llm-…"），上不了线。
const gatewayProvider: ProviderConfig = {
  providerId: OFFICIAL_GATEWAY_PROVIDER_ID,
  id: 'api-llm-ddn-official',
  name: 'DDN 官方算力',
  category: 'llm',
  baseUrl: 'https://api.limschain.com',
  models: [ 'ddn-chat-pro' ],
  enabled: true,
} as unknown as ProviderConfig;

const thirdPartyProvider: ProviderConfig = {
  id: 'openai',
  name: 'OpenAI',
  category: 'llm',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-third-party',
  models: [ 'gpt-4o' ],
  enabled: true,
} as unknown as ProviderConfig;

const baseOpts = {
  model: 'ddn-chat-pro',
  messages: [ { role: 'user' as const, content: '你好' } ],
};

/** 取出每次 fetchWithAuth 调用实际发出的 body。 */
function sentBodies(): any[] {
  return fetchWithAuthMock.mock.calls.map(c => JSON.parse(String(c[1]?.body)));
}

beforeEach(() => {
  fetchWithAuthMock.mockReset();
  fetchWithAuthMock.mockResolvedValue(jsonResponse({ success: true, text: 'hi' }));
  resolveKeyMock.mockReset();
  resolveKeyMock.mockResolvedValue('lims_test_token');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Δ37 官方网关幂等键', () => {
  it('官方网关请求带上幂等键', async () => {
    await llmClient.chat({ provider: gatewayProvider, ...baseOpts });

    expect(fetchWithAuthMock).toHaveBeenCalledTimes(1);
    const [body] = sentBodies();
    expect(typeof body.idempotencyKey).toBe('string');
    expect(body.idempotencyKey.length).toBeGreaterThan(0);
  });

  it('第三方厂商**不发**这个头（不能把内部调用 id 泄露出去）', async () => {
    await llmClient.chat({ provider: thirdPartyProvider, model: 'gpt-4o', ...baseOpts });

    const [body] = sentBodies();
    // 破坏①：把这个判断去掉 → 本条会红
    expect(body.idempotencyKey).toBeUndefined();
  });

  it('两次独立调用拿到**不同**的键（否则第二次会被当成重试而不扣费）', async () => {
    await llmClient.chat({ provider: gatewayProvider, ...baseOpts });
    await llmClient.chat({ provider: gatewayProvider, ...baseOpts });

    const [a, b] = sentBodies();
    expect(a.idempotencyKey).toBeTruthy();
    expect(b.idempotencyKey).toBeTruthy();
    // 破坏②：改成固定值/按回合缓存 → 本条会红
    expect(a.idempotencyKey).not.toBe(b.idempotencyKey);
  });

  it('调用方显式传键时用它，而不是自己生成（上层自己重试就靠这个）', async () => {
    await llmClient.chat({
      provider: gatewayProvider, ...baseOpts, idempotencyKey: 'my-stable-key',
    });

    expect(sentBodies()[0].idempotencyKey).toBe('my-stable-key');
  });

  it('空串 / 纯空格的显式键被忽略，退回自动生成（空键不是合法幂等键）', async () => {
    await llmClient.chat({ provider: gatewayProvider, ...baseOpts, idempotencyKey: '   ' });
    const [body] = sentBodies();
    expect(body.idempotencyKey).toBeTruthy();
    expect(body.idempotencyKey).not.toBe('   ');
  });

  it('未登录时**仍然**带键（这次会 401 不落账，但键先占住）', async () => {
    resolveKeyMock.mockResolvedValue(null);
    fetchWithAuthMock.mockResolvedValue(jsonResponse({ error: 'unauthorized' }, 401));

    await expect(
      llmClient.chat({ provider: gatewayProvider, ...baseOpts }),
    ).rejects.toBeTruthy();

    const [body] = sentBodies();
    expect(body.idempotencyKey).toBeTruthy();
  });
});

// ⚠️ Δ240 补标 **G-3**（验收门槛 §7「自适应重试不重复扣费」的客户端那一半）。
//   此前本文件通篇只引 Δ37，服务端那一半在
//   `server/test/app/model/entitlementConsumptionIndexContract.test.js`
//   （`UNIQUE (user_id, consumption_key)`）—— 两半都没写「G-3」，
//   于是「grep G-3 查覆盖」查不到任何东西。**覆盖一直在，索引不在。**
describe('Δ37 重试期间键必须稳定（幂等的全部意义）（G-3）', () => {
  // `callWithAdaptiveRetry` 只在厂商报**参数类**错误时重试，并且会改写
  // `chatParams` 后重发。要验的就是：改参数时**不能**把键也换了。
  it('同一逻辑动作的第 2 次 attempt 复用同一个键', async () => {
    fetchWithAuthMock
      .mockResolvedValueOnce(
        jsonResponse({ success: false, error: 'max_tokens is too large' }, 400),
      )
      .mockResolvedValueOnce(jsonResponse({ success: true, text: 'hi' }));

    await llmClient.chat({ provider: gatewayProvider, ...baseOpts });

    expect(fetchWithAuthMock).toHaveBeenCalledTimes(2);
    const [first, second] = sentBodies();
    // 破坏③：在 callGatewayOnce 里每次现生成 → 本条会红
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
  });

  it('重试会改写 chatParams，但键不变（两件事互不干扰）', async () => {
    fetchWithAuthMock
      .mockResolvedValueOnce(
        jsonResponse({ success: false, error: 'max_tokens is too large' }, 400),
      )
      .mockResolvedValueOnce(jsonResponse({ success: true, text: 'hi' }));

    await llmClient.chat({
      provider: gatewayProvider, ...baseOpts, chatParams: { max_tokens: 999999 },
    });

    const [first, second] = sentBodies();
    expect(second.chatParams).not.toEqual(first.chatParams);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
  });
});

// ── plan 065 G-11「按会话」：sessionId **只**发给官方网关 ──────────────────
describe('G-11 会话标识只发给官方网关', () => {
  it('官方网关请求带上 sessionId', async () => {
    await llmClient.chat({ provider: gatewayProvider, ...baseOpts, sessionId: 'abc-123' });
    expect(sentBodies()[0].sessionId).toBe('abc-123');
  });

  it('⚠️ 第三方厂商**绝不**收到这个字段（那是我们的内部标识）', async () => {
    // 破坏点：把 sessionId 挪出 `isOfficialGatewayProviderId` 分支
    // （比如图省事塞进 buildRequest）→ 本条会红。
    // 外发后果不是报错，是**泄露内部会话结构**给 OpenAI / DeepSeek。
    await llmClient.chat({ provider: thirdPartyProvider, model: 'gpt-4o', ...baseOpts, sessionId: 'abc-123' });
    expect(sentBodies()[0].sessionId).toBeUndefined();
  });

  it('空白 sessionId 被当成「没传」（不能落成空串桶）', async () => {
    await llmClient.chat({ provider: gatewayProvider, ...baseOpts, sessionId: '   ' });
    expect(sentBodies()[0].sessionId).toBeUndefined();
  });
});
