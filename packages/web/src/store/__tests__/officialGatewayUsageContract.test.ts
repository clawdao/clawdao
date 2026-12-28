/**
 * `GET /v1/usage` 的**失败契约**（plan 065 Δ47）。
 *
 * 为什么单独一个文件：AccountTab 的组件测试把整个 thunk 模块 mock 掉了，
 * 所以它**测不到** thunk 到底会不会 reject。Δ47 的变异验证里
 * 「把 `throw` 改回 `return null`」那条在组件测试上跑出 0 红 ——
 * 不是因为那个改动无害，而是因为那个文件根本够不着它。
 * 变异验证抓出的「无牙」，反过来指出了这里缺一个测试。
 *
 * ── 这个契约为什么重要 ────────────────────────────────────────────────────
 * `return null` 与 `rejected` 的区别在界面上是**两句话**：
 *   return null → AccountTab 渲染「暂无用量数据」=「你这个周期没消耗」
 *   rejected   → AccountTab 渲染「用量加载失败」=「我没查出来」
 *
 * 后者才是事实。网络抖动、token 过期、服务端 500 全都落在后者。
 * 一旦这里退回 `return null`，用户看到的就是「我的赠送算力没用掉」，
 * 于是反复重登，而真正的原因没有任何地方能看到。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

vi.mock('../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../services/store', () => ({
  localStore: { get: vi.fn(() => null), set: vi.fn() },
}));
vi.mock('../../services/ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://ddn.test',
}));
vi.mock('../../services/accountBridge', () => ({
  getDdnHubAuthHeaders: vi.fn(async () => ({ Authorization: 'Bearer test-token' })),
  getDdnHubAuthToken: vi.fn(async () => 'test-token'),
  getCurrentDaoId: vi.fn(async () => 'dao-1'),
}));

import { fetchOfficialGatewayUsage } from '../officialGatewayThunks';
import { invoke } from '../../services/tauri';
import { stubAccountServiceViaFetch } from '../../test-utils/accountProxy';
import modelReducer from '../modelSlice';

const makeStore = () =>
  configureStore({
    reducer: { model: modelReducer },
    preloadedState: {
      model: {
        entries: [],
        activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
        activeModelByCapability: {},
        validationStatus: {},
      },
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });

const originalFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = vi.fn();
  // ⭐ v1.0.34 / plan 119 —— 账号服务走 sidecar 代理（见 accountFetch）。
  stubAccountServiceViaFetch(vi.mocked(invoke));
});
afterEach(() => { globalThis.fetch = originalFetch; });

const usage = () => makeStore().dispatch(
  fetchOfficialGatewayUsage({ token: 'test-token', baseUrl: 'https://ddn.test' }) as any,
);

describe('fetchOfficialGatewayUsage — 失败必须 reject，不能静默 return null', () => {
  it('HTTP 500 → rejected（而不是 payload=null）', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: false, status: 500 });
    const action: any = await usage();
    // 破坏①：改回 `return null` → 本条会红。
    //   payload=null 会让界面显示「暂无用量数据」，
    //   而真相是服务端 500 —— 用户会以为自己的赠送没到账。
    expect(fetchOfficialGatewayUsage.rejected.match(action)).toBe(true);
  });

  it('HTTP 401（token 过期）→ 同样是 rejected', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: false, status: 401 });
    const action: any = await usage();
    // 破坏②：同上。401 是最常见的真实故障（会话过期），
    //   恰恰最需要用户在界面上看见「需要重新登录」。
    expect(fetchOfficialGatewayUsage.rejected.match(action)).toBe(true);
  });

  it('网络异常 / 超时 → rejected', async () => {
    (globalThis.fetch as any).mockRejectedValue(new Error('network down'));
    const action: any = await usage();
    // 破坏③：把 catch 写成 `catch { return null }` → 本条会红。
    expect(fetchOfficialGatewayUsage.rejected.match(action)).toBe(true);
  });

  it('没有 ddn-hub 凭证 → fulfilled + null（**合法空值**，不是故障）', async () => {
    const { getDdnHubAuthHeaders } = await import('../../services/accountBridge');
    (getDdnHubAuthHeaders as any).mockResolvedValueOnce({});
    (globalThis.fetch as any).mockResolvedValue({
      ok: true, json: async () => ({ tokens: 0, byModel: [] }),
    });
    // ⚠️ 这里**必须不传 token**：`args.token` 非空时 thunk 走
    //   `headers = { Authorization: Bearer <token> }` 分支，
    //   压根不会去读会话 —— 那条「没凭证」的路径根本没被走到。
    //   （第一版传了 token，用例红在 payload 不是 null，
    //     症状看着像代码错，其实是测试没走到那条分支。）
    const action: any = await makeStore().dispatch(
      fetchOfficialGatewayUsage({ baseUrl: 'https://ddn.test' }) as any,
    );
    // 这条与上面三条**方向相反**，是刻意钉住的：
    //   「没登录」是正常状态，报成「加载失败」会让用户以为系统坏了。
    //   所以两类必须分开：没凭证 → fulfilled+null；查不到 → rejected。
    expect(fetchOfficialGatewayUsage.fulfilled.match(action)).toBe(true);
    expect(action.payload).toBeNull();
    // 破坏④：无凭证也去发请求 → 本条会红（多余一次网络往返 + 401 噪音）。
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('成功时返回结构完整的用量对象', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        tokens: 12345,
        byModel: [ { modelKey: 'gpt-4o', tokens: 12345 } ],
        from: '2026-09-30T00:00:00.000Z',
        to: '2026-09-30T23:59:59.000Z',
      }),
    });
    const action: any = await usage();
    // 破坏⑤：成功路径被改坏 → 本条会红。
    expect(fetchOfficialGatewayUsage.fulfilled.match(action)).toBe(true);
    expect(action.payload.tokens).toBe(12345);
    expect(action.payload.byModel).toHaveLength(1);
  });
});
