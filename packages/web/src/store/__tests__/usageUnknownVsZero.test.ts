/**
 * plan 065 Δ71：`/v1/usage` 的「读不到」与「读到 0」必须分开。
 *
 * ── 为什么单独成一条，而不是并进 Δ70 ──────────────────────────────────────
 *   Δ70 修的是 `/v1/balance`。这里是**同族的另一条路径**，而 Δ65 的教训
 *   正是「别假设只有一个」—— 修完一条要主动去查兄弟路径。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────────
 *   `fetchOfficialGatewayUsage` 里 `tokens: Number(data?.tokens ?? 0)`：
 *   响应缺字段 / 形状漂了 → 0 → `AccountTab` 渲染成**「共消耗 0 算力」**。
 *
 *   讽刺点（也是本条最值得记的）：**紧挨着上面那段注释**是 Δ47 写的，
 *   原文就是「任何一处在「不知道」的时候都不许显示成「0 / 没有」」——
 *   同一处代码对**同一个问题**用了两套策略：
 *     · 失败路径     → throw（→ rejected）✅ 正确
 *     · 字段缺失路径 → `?? 0`                  ❌ 同一个错，另一种犯法
 *
 * ── 刻意不动的两项（避免无收益的 diff） ──────────────────────────────────
 *   `byModel` 缺字段仍给 `[]`：渲染条件是 `length > 0`，空数组**什么都不显示**，
 *   不会对外宣称「没有分模型消耗」→ 不构成谎报。
 *   `from`/`to` 缺字段仍给 `''`：**全仓无人消费**（`AccountTab` 不渲染期间）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

vi.mock('../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../services/store', () => ({
  localStore: { get: vi.fn(() => null), set: vi.fn() },
}));

import { fetchOfficialGatewayUsage } from '../officialGatewayThunks';
import { invoke } from '../../services/tauri';
import { stubAccountServiceViaFetch } from '../../test-utils/accountProxy';
import modelReducer from '../modelSlice';

const originalFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = vi.fn();
  // ⭐ v1.0.34 / plan 119 —— 账号服务走 sidecar 代理（见 accountFetch）。
  stubAccountServiceViaFetch(vi.mocked(invoke));
});
afterEach(() => { globalThis.fetch = originalFetch; });

async function runThunk(body: any) {
  (globalThis.fetch as any).mockResolvedValue({ ok: true, status: 200, json: async () => body });
  const store = configureStore({
    reducer: { model: modelReducer },
    preloadedState: { model: { entries: [], activeModelIds: {}, activeModelByCapability: {}, validationStatus: {} } } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });
  const result: any = await store.dispatch((fetchOfficialGatewayUsage as any)({ token: 'lims_test' }));
  return result.payload;
}

const BASE = { object: 'clawdao.usage', period: 'day', from: '2026-10-01T00:00:00.000Z', to: '2026-10-02T00:00:00.000Z', byModel: [] };

describe('Δ71 /v1/usage：读不到 ≠ 0', () => {
  it('⚠️ 破坏点：缺 tokens 字段 → null', async () => {
    const payload = await runThunk({ ...BASE });
    expect(payload.tokens, '缺字段被当成 0 → 界面会说「共消耗 0 算力」').toBeNull();
  });

  it('⚠️ 破坏点：tokens 不是数字（形状漂了）→ null，不是 NaN', async () => {
    const payload = await runThunk({ ...BASE, tokens: '很多' });
    expect(payload.tokens).toBeNull();
  });

  it('⚠️ 破坏点：真的是 0 时必须仍是 0（别把修复做成「永远读不到」）', async () => {
    const payload = await runThunk({ ...BASE, tokens: 0 });
    expect(payload.tokens).toBe(0);
  });

  it('⚠️ 破坏点：正常值照常解析', async () => {
    const payload = await runThunk({ ...BASE, tokens: 12345 });
    expect(payload.tokens).toBe(12345);
  });

  it('⚠️ 破坏点：byModel 缺字段仍给 []，但不允许因此把 tokens 也当成 0', async () => {
    const payload = await runThunk({ object: 'clawdao.usage', period: 'day' });
    expect(Array.isArray(payload.byModel)).toBe(true);
    expect(payload.tokens).toBeNull();
  });

  it('前置：失败路径仍然是 throw（Δ47 既有纪律不得被这一刀弄坏）', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    const store = configureStore({
      reducer: { model: modelReducer },
      preloadedState: { model: { entries: [], activeModelIds: {}, activeModelByCapability: {}, validationStatus: {} } } as any,
      middleware: (gDM) => gDM({ serializableCheck: false }),
    });
    // rejected 才是对的：失败必须与「读到 0」分开，让界面能显示「读取失败」。
    // ⚠️ 注意 rejected thunk 的 `dispatch()` **返回 action 对象**而不是 reject
    //   （`createAsyncThunk` 永远 resolve，失败信息在 action 里）——
    //   所以断言要看 `type`，不能写 `.rejects`（那样测的是不存在的 API）。
    const action: any = await store.dispatch((fetchOfficialGatewayUsage as any)({ token: 'lims_test' }));
    expect(String(action?.type || ''), '500 必须落成 rejected，不能被当成读到 0')
      .toBe('officialGateway/fetchUsage/rejected');
  });
});
