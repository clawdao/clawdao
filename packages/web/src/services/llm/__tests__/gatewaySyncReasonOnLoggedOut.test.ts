/**
 * Δ176 —— 「登录态翻转时解锁重试」是一个**永远不会触发**的机制。
 *
 * ── 缺陷 ──────────────────────────────────────────────────────────────
 * `OfficialGatewaySwitch` 里写着：
 *
 *   // 登录态翻转时解锁重试：没登录时的失败原因必然是 `no-api-key`，
 *   // 用户刚登录完如果还被 `retriedRef` 挡住，就得手动刷新页面才能看到模型列表。
 *
 * 而紧跟着的守卫是 `if (!ready || !syncReason || retriedRef.current) return;`
 * ⇒ **`syncReason` 为 null 就直接 return。**
 *
 * 查「没登录时的失败原因」到底是什么：
 *
 *   `fetchOfficialModels()` 无 token 时
 *     → `{ ok: false, models: [], error: '未登录 DDN 账号' }` —— **没有 `reason`**
 *   `officialGatewaySlice` 的 fulfilled
 *     → `state.syncReason = payload.ok ? null : (payload.reason ?? null)`
 *     ⇒ **`null`**
 *
 * ⇒ 注释里那个前提（失败原因**必然**是 `no-api-key`）**不成立**：
 *   它是 `null`，于是
 *     · 解锁逻辑等一个永远不会到来的非空 `syncReason`；
 *     · 登录完成后 `!syncReason` 继续 return，**目录永不再同步**。
 *
 * ⭐ 而启动时那次同步（`App.tsx` 的 bootstrap）已经跑完了。
 *   ⇒ **首启未登录 → 登录 → 官方模型下拉一直空着**，
 *     直到用户重启应用。用户看到的是一个空列表、没有任何说明。
 *
 * ⭐ 这是「**能力写好、接线漏了**」的典型：`retriedRef` 的重置、登录态翻转的
 *   监听、那句解释性注释，全都在；唯独少一个字段。
 *
 * ── 修法：一个字段 ────────────────────────────────────────────────────
 * 无 token 时返回 `reason: 'no-api-key'`。这不是新造语义 ——
 * 「未登录」本来就等于 `no-api-key`（Δ143 的文案正是「访问凭证无效或未配置，
 * 请重新登录或配置凭证后继续」），而且 `GATEWAY_ERROR_REASONS` 里
 * `no-api-key` 的定义就是凭证这条线。
 * ⇒ 补上之后，**既有的解锁机制按它注释里写的方式开始工作**。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../tauri', () => ({ invoke: vi.fn() }));

import { fetchOfficialModels } from '../officialGateway';
import { invoke } from '../../tauri';
import { stubAccountServiceViaFetch } from '../../../test-utils/accountProxy';

const originalFetch = globalThis.fetch;

describe('Δ176 未登录时的失败必须带 reason，否则解锁重试永不触发', () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn();
    // ⭐ v1.0.34 / plan 119 —— 账号服务走 sidecar 代理（见 accountFetch）。
    stubAccountServiceViaFetch(vi.mocked(invoke));
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('① ⭐ 无 token ⇒ reason 必须是 no-api-key（不得是 undefined）', async () => {
    const result = await fetchOfficialModels({ token: null, baseUrl: 'https://x.test' });

    expect(result.ok).toBe(false);
    // ⭐ 这条断了，`OfficialGatewaySwitch` 的 `!syncReason` 就永远成立 ⇒
    //   「登录态翻转解锁重试」成为一段永不执行的代码。
    expect(
      result.reason,
      '无 token 时不带 reason ⇒ slice 落成 null ⇒ 登录后目录永不再同步，'
      + '首启未登录的用户会一直看到空的模型下拉',
    ).toBe('no-api-key');
  });

  it('② 该失败仍然不许打网络（既有不变式）', async () => {
    await fetchOfficialModels({ token: null, baseUrl: 'https://x.test' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('③ ⚠️ 反向对照：带着 token 时，reason 仍由响应体决定', async () => {
    (globalThis.fetch as never as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({
        error: {
          message: 'This account has been disabled. Contact support.',
          type: 'forbidden_request_error', param: null, code: 'account_disabled',
        },
      }),
    });

    const result = await fetchOfficialModels({ token: 't', baseUrl: 'https://x.test' });
    expect(result.reason, '带上凭证后不得被无 token 那条覆盖').toBe('account-disabled');
  });
});
