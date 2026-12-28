/**
 * Δ175 —— 被停用账号在「模型管理」页**看不到任何提示**。
 *
 * ── 缺陷 A：`fetchOfficialModels` 把 `account_disabled` 塌成 `no-api-key` ──
 * 它的 401/403 分支只放过两个 reason：
 *
 *   if (reason === 'gateway-unavailable' || reason === 'model-not-allowed') { … }
 *   return { ok: false, reason: 'no-api-key', error: '登录已失效，请重新登录' };
 *
 * 而 `appAuth` 对被平台停用的账号发的是
 * `401 + { error: { code: 'account_disabled' } }`（`GATEWAY_ERROR_CODES_BY_AUTH_FAILURE`
 * 的 `USER_INACTIVE`，Δ42 / 需求 D）⇒ `classifyGatewayError` 正确返回
 * `account-disabled` ⇒ **在这个 `return` 上被丢掉**，用户被归因成「登录已失效」。
 *
 * ⭐⭐ 这正是 `GATEWAY_ERROR_REASONS` 里那段注释明令禁止的事：
 *   「让一个被停用的用户去『重新配置 API Key』是错误的引导 ——
 *     他已经配好了，照着做只会反复失败」。
 * ⇒ 注释站在栅栏正确的一侧，**这条函数没照做**。
 *
 * ⚠️ 既有那条 401 测试为什么没抓到：它用 `json: async () => ({})` ——
 *   **空 body**。空 body 时 `classifyGatewayError('{}')` 返回 null，
 *   于是落到 `no-api-key` 恰好「对」。而服务端对被停用账号**发的是带 code 的 body**。
 *   ⇒ 又一次「夹具是生产产不出的值」（Δ171 那一族）：守卫绿着，缺陷也在。
 *
 * ── 缺陷 B：开关只渲染 3 个 reason，其余静默丢弃 ──────────────────────
 * `syncReason` 的类型是 `LlmSetupReason | null`（14 个值），
 * 而 `OfficialGatewaySwitch` 只写了 `gateway-unavailable` /
 * `gateway-not-in-rollout` / `model-not-allowed` 三条分支。
 * 缺陷 A 修好之后 `account-disabled` 就能到达这儿 —— 而这儿**没有它的分支**。
 *
 * `GATEWAY_BUBBLE_COPY['account-disabled']`
 * （'⚠️ 该账号已被停用，官方算力无法使用。请联系客服了解详情。'）
 * 是 Δ143 专门为它写的 —— 写好了，却没有任何界面读它。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../tauri', () => ({ invoke: vi.fn() }));

import { fetchOfficialModels } from '../officialGateway';
import { invoke } from '../../tauri';
import { stubAccountServiceViaFetch } from '../../../test-utils/accountProxy';

const originalFetch = globalThis.fetch;

/** appAuth 对被停用账号的真实响应体（`app/middleware/auth/appAuth.js` 的 gateway 形状）。 */
const disabledBody = {
  error: {
    message: 'This account has been disabled. Contact support.',
    type: 'forbidden_request_error',
    param: null,
    code: 'account_disabled',
  },
};

/** appAuth 对无效/过期凭证的真实响应体（同一个函数里的 `INVALID_TOKEN`）。 */
const invalidTokenBody = {
  error: {
    message: 'Invalid or expired credentials for the ddn-hub gateway.',
    type: 'invalid_request_error',
    param: null,
    code: 'invalid_api_key',
  },
};

describe('Δ175 fetchOfficialModels 的 401 归因不得塌缩', () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn();
    // ⭐ v1.0.34 / plan 119 —— 账号服务走 sidecar 代理（见 accountFetch）。
    stubAccountServiceViaFetch(vi.mocked(invoke));
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('① ⭐ 账号被停用 ⇒ reason 必须是 account-disabled，不是 no-api-key', async () => {
    (globalThis.fetch as never as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false, status: 401, json: async () => disabledBody,
    });

    const result = await fetchOfficialModels({ token: 't', baseUrl: 'https://x.test' });

    expect(result.ok).toBe(false);
    expect(
      result.reason,
      '平台主动停用被说成「登录已失效」⇒ 用户会去重新登录，而那永远修不好；'
      + '且 account-disabled 的文案早就写好了（Δ143），只是没人读它',
    ).toBe('account-disabled');
    expect(result.reason, '不得塌成 no-api-key').not.toBe('no-api-key');
  });

  it('② ⚠️ 反向对照：凭证真的无效时，仍必须是 no-api-key', async () => {
    // 没有这条，① 可能是一条「401 一律返回 account-disabled」的断言。
    (globalThis.fetch as never as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false, status: 401, json: async () => invalidTokenBody,
    });

    const result = await fetchOfficialModels({ token: 't', baseUrl: 'https://x.test' });
    expect(result.reason).toBe('no-api-key');
  });

  it('③ ⚠️ 反向对照：body 读不出来时，仍落到 no-api-key（不得编造停用）', async () => {
    // 「不知道」不许变成一个具体的坏消息 —— 与「不知道 ≠ 0」同一条铁律。
    (globalThis.fetch as never as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false, status: 401, json: async () => { throw new Error('bad json'); },
    });

    const result = await fetchOfficialModels({ token: 't', baseUrl: 'https://x.test' });
    expect(result.reason, 'body 读不出来时不得说「被停用」').not.toBe('account-disabled');
    expect(result.reason).toBe('no-api-key');
  });
});
