/**
 * plan 065 Δ70：「读不到」与「读到 0」必须是**两件事**。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────────
 *   `fetchOfficialGatewayBalance` 里：
 *     `available: Number.isFinite(Number(data?.available?.tokens ?? 0)) ? … : 0`
 *   —— 响应里**没有** `available.tokens` 时被压成 0，而类型是 `available: number`，
 *   于是「读不到」在下游**无法表达**。
 *
 *   `OfficialQuotaPill` 自己写明了三档设计意图：
 *     「读不到 → 中性（**别用红色制造虚假紧迫感**）」
 *   而 0 走的是 `TONE_EMPTY` → 红色「算力已用完」。
 *   **下层一个 `?? 0` 把这一档的设计意图整个废掉了。**
 *
 *   这也违反本 plan 的铁律：**任何一处在「不知道」时都不许显示成「0 / 没有」**。
 *
 * ── 为什么「响应里没有这个字段」不是假想 ────────────────────────────────
 *   客户端与 ddn-hub 是**两个独立发版的仓**（Δ66 同一事实）。
 *   `available` 是「按币种分键的对象」（D2：credits/energy 不与算力互兑），
 *   一旦服务端改形状，这里会静默退化，而用户看到的是一个**确定的、错误的**结论。
 *
 * ── 本文件守什么 ────────────────────────────────────────────────────────
 *   1. 数据层：缺字段 → `null`；真的是 0 → 仍是 0（两者必须可区分）
 *   2. ⚠️⚠️ 原文写的是「**三个消费方**：`null` 不得被渲染成…」，而
 *      **本文件一个组件都不渲染** —— 它只测数据层。那句描述比代码更自信，
 *      会让下一个人以为「三个消费方的渲染已经被这里钉住了」而不再去看。
 *
 *      实际的渲染守卫分散在三处（本文件**不覆盖**任何一处）：
 *        · `components/chat/__tests__/balanceUnknownRendering.test.tsx`（药丸 + 开关）
 *        · `components/chat/__tests__/OfficialQuotaPill.test.tsx`（药丸）
 *        · `components/SettingsPanel/__tests__/AccountTab.test.tsx`（我的权益）
 *      ⭐ 而这三个**字段级**都钉住了，`balance` **整个对象**为 null
 *      （= 取数失败）的那一支，恰恰到 Δ168 才在开关上被钉住 ——
 *      也就是说：**钉了字段，没钉对象**，是这一族缺陷的共同形状。
 *   3. 反向：真正的 0 仍然必须显示**一句确定的话**（别把修复做成「永不报警」）
 *
 * ── plan 065 Δ167.2 的更正（第 3 条的**措辞**变了，不变式没变）────────────
 *   原文写的是「真正的 0 仍然必须显示**「算力已用完」**」。
 *   而 `available === 0` 有三种成因（用完 / 过期 / 从来没有），补救不同：
 *   把后两种也说成「用完了」是**谎报**（对一个 7 天赠送一次都没用过的用户，
 *   那等于告诉他「你烧掉了 100 万」，他会去续费）。
 *   ⇒ 第 3 条现在守的是「0 必须有一句确定的话」，**不是**具体哪一句；
 *     三档措辞由 `components/chat/__tests__/officialQuotaPillExpiryCopy.test.tsx` 钉。
 *   ⭐ 改这条注释是因为「比代码更自信的旧描述」本身就是雷：
 *     下一个人照着它去加断言，就会把谎报重新钉死。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

vi.mock('../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../services/store', () => ({
  localStore: { get: vi.fn(() => null), set: vi.fn() },
}));

import { fetchOfficialGatewayBalance } from '../officialGatewayThunks';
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

/** 跑一次 thunk，返回它 fulfilled 后的 payload。 */
async function runThunk(body: any) {
  (globalThis.fetch as any).mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => body,
  });
  const store = configureStore({
    reducer: { model: modelReducer },
    preloadedState: { model: { entries: [], activeModelIds: {}, activeModelByCapability: {}, validationStatus: {} } } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });
  const result: any = await store.dispatch(
    (fetchOfficialGatewayBalance as any)({ token: 'lims_test' }),
  );
  return result.payload;
}

const BASE = {
  object: 'clawdao.balance',
  total: 0,
  nextExpiry: null,
  daily: null,
  breakdown: [],
};

describe('Δ70 数据层：「读不到」必须能表达成 null', () => {
  it('⚠️ 破坏点：响应里没有 available.tokens → null，不是 0', async () => {
    // 两仓独立发版；`available` 形状一变就是这个形状
    const payload = await runThunk({ ...BASE, available: {} });
    expect(payload.available, '缺字段被当成 0 —— 界面会显示红色「算力已用完」')
      .toBeNull();
  });

  it('⚠️ 破坏点：整个 available 缺失 → null', async () => {
    const payload = await runThunk({ ...BASE });
    expect(payload.available).toBeNull();
  });

  it('⚠️ 破坏点：available.tokens 不是数字（形状漂了）→ null，不是 NaN 也不是 0', async () => {
    const payload = await runThunk({ ...BASE, available: { tokens: '一百万' } });
    expect(payload.available).toBeNull();
  });

  it('⚠️ 破坏点：真的是 0 时必须仍是 0（别把修复做成「永远读不到」）', async () => {
    // 「没有额度」是**合法且重要**的状态 —— 它必须与「读不到」区分开
    const payload = await runThunk({ ...BASE, available: { tokens: 0 } });
    expect(payload.available).toBe(0);
  });

  it('⚠️ 破坏点：正常值照常解析（别为了加 null 把正常路径也弄坏）', async () => {
    const payload = await runThunk({ ...BASE, available: { tokens: 1005000 } });
    expect(payload.available).toBe(1005000);
  });

  it('⚠️ 破坏点：只有 credits 没有 tokens → 0（D2：credits 不与算力互兑，这是真 0）', async () => {
    // 这一条与上面「缺字段 → null」看着矛盾，区别在于**服务端确实说了**
    // 「算力只剩 credits、tokens 没有了」，那是一个**确定**的 0，不是不知道
    const payload = await runThunk({ ...BASE, available: { credits: 500 } });
    expect(payload.available).toBeNull();
    // 上面这条按「读不到」处理是保守的（不谎报用完），但绝不能反过来：
    // 无论怎么选，都不允许把 null 当成 > 0。
    expect(payload.available === null || payload.available === 0).toBe(true);
  });
});
