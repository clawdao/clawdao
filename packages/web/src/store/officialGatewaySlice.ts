/**
 * officialGateway slice — official-gateway UI state.
 *
 * Planning: clawdao docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md
 *   §0.0 Δ9.
 *
 * Scope is deliberately tiny. The model/employee state already lives in
 * their own slices (and is mutated by the shared
 * `setOfficialGatewayMode` action — see `officialGatewayMode.ts`).
 * What is left here is only what has no other home: the last balance
 * probe the pill renders.
 *
 * Note there is no `enabled` flag here on purpose. A second copy of the
 * switch state would be a second source of truth that could disagree
 * with `model.activeModelIds.llm`, and "the switch says on but employees
 * didn't move" is exactly the half-applied state we engineered against.
 * The UI reads the switch from the model slice.
 */
import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import { fetchOfficialGatewayBalance, syncOfficialGatewayCatalog } from './officialGatewayThunks';
import type { OfficialBalanceItem } from './officialGatewayThunks';
import type { LlmSetupReason } from '../services/llm/llmSetupPrompt';

export interface OfficialGatewayBalance {
  /**
   * ⚠️ plan 065 Δ70：`null` = **读不到**，与「读到 0」是两件事。
   * 消费方必须分开处理 —— 把 null 当 0 会让界面显示红色的「算力已用完」，
   * 也就是用一个**确定的错误结论**回答一个「不知道」的问题。
   * 详见 `officialGatewayThunks.ts` 里同名字段的说明。
   */
  available: number | null;
  nextExpiry: string | null;
  dailyCap: number | null;
  dailyUsed: number | null;
  items: OfficialBalanceItem[];
}

export interface OfficialGatewayState {
  balance: OfficialGatewayBalance | null;
  /**
   * 最近一次余额读取**失败的具体原因**（2026-11）。
   *
   * ⚠️ 为什么它必须有值：服务端成功时永远返回明确数字（含 `0`），
   *   所以 `balance === null` 必然对应网络 / HTTP / 解析三类具体故障之一。
   *   只显示「正在读取…」等于把可修的故障变成不可诊断的。
   *   `null` 表示「最近一次是成功的」或「还没读过」，不是「读不到」。
   */
  balanceError: string | null;
  /** 'idle' until the first probe settles; a failed probe leaves it 'idle'. */
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  /**
   * Why the last catalog sync failed, if it did.
   *
   * Its whole job is to surface `gateway-unavailable` at startup: when the
   * operator never set ENTITLEMENT_GATEWAY_ALLOWED_MODELS, the server is
   * fail-closed and every model 503s. Without this the user finds out by
   * sending a message and getting an error, with no idea it's a platform
   * problem rather than their own setup.
   */
  syncReason: LlmSetupReason | null;
}

const initialState: OfficialGatewayState = {
  balance: null,
  balanceError: null,
  status: 'idle',
  error: null,
  syncReason: null,
};

const officialGatewaySlice = createSlice({
  name: 'officialGateway',
  initialState,
  reducers: {
    /**
     * 余额读取失败的具体原因（2026-11）。
     *
     * 由 store 通过 `registerBalanceErrorSink` 派发 —— thunk 里拿不到
     * HTTP 状态码 / 网络异常文案，只能经由 sink 回流（见 thunks 里的注释）。
     * `null` = 最近一次不是失败。
     */
    balanceErrorRecorded: (state, action: PayloadAction<string | null>) => {
      state.balanceError = action.payload;
    },
    clearBalance: (state) => {
      state.balance = null;
      state.status = 'idle';
      state.error = null;
      state.balanceError = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(syncOfficialGatewayCatalog.fulfilled, (state, action) => {
        state.syncReason = action.payload.ok ? null : (action.payload.reason ?? null);
      })
      .addCase(fetchOfficialGatewayBalance.pending, (state) => {
        state.status = 'loading';
        // 清掉上一轮的原因：正在重试时还挂着旧原因，会把已经修好的问题显示出来。
        state.balanceError = null;
      })
      .addCase(fetchOfficialGatewayBalance.fulfilled, (state, action: PayloadAction<OfficialGatewayBalance | null>) => {
        if (action.payload) {
          state.balance = action.payload;
          state.status = 'ready';
          state.error = null;
          state.balanceError = null;
        } else {
          // A null payload means "couldn't read it". Keep whatever we last
          // knew rather than blanking the pill — a stale number is more
          // useful than no number, and the gateway is the authority that
          // actually enforces quota at request time.
          state.status = state.balance ? 'ready' : 'error';
          if (!state.balance) state.error = '无法读取算力余额';
        }
      })
      .addCase(fetchOfficialGatewayBalance.rejected, (state) => {
        state.status = state.balance ? 'ready' : 'error';
        if (!state.balance) state.error = '无法读取算力余额';
        // ⚠️ thunk 被拒绝 ⇒ 这一次读**确实**失败。
        //   若 thunk 内部已经记下更具体的原因（网络 / HTTP / 解析），
        //   那个更具体，不许被这句兜底文案覆盖。
        if (!state.balanceError) state.balanceError = '余额读取被中断，请重试';
      });
  },
});

export const { clearBalance, balanceErrorRecorded } = officialGatewaySlice.actions;
export default officialGatewaySlice.reducer;
export type { OfficialBalanceItem };

/**
 * ⭐⭐⭐ 界面该显示的余额失败原因 —— **整个客户端只有这一个定义**。
 *
 * ── 2026-10-16 实测事故 ──────────────────────────────────────────────────────
 *   现象：用户报「算力余额获取失败」，界面上写的是
 *     「余额获取失败：无法读取算力余额」—— 一句**没有任何诊断价值**的兜底。
 *
 *   查下来的结论不是「原因没查到」，而是**原因查到了但没人显示**：
 *   thunk 里 `recordBalanceError()` 三条路径（网络异常 / 非 2xx / 响应不是合法
 *   JSON）都**如实**写进了 `state.balanceError`，其中一条正好是这次的真因
 *   （「账号服务响应不是合法 JSON」⇒ 服务端返回的是 HTML 兜底页）。
 *
 *   而 `MemberBenefitsModal` 与 `OfficialGatewaySwitch` 两处都写成
 *     `useSelector(s => s.officialGateway.error)`
 *   —— 读的是那个**兜底**字段。甚至后者把变量命名为 `balanceError`
 *   （看起来在读具体原因，实际读的是 `.error`），
 *   于是读代码的人**以为**具体原因已经接上了。
 *
 *   ⇒ `balanceError` 字段在整个客户端**零消费者**：一整套为了「不把失败原因
 *     吞掉」而写的机制（2026-11 注释里的那三条），产出的文案没有一个字
 *     到达用户界面。
 *
 * ── 为什么抽成函数而不是让两处各写一次 `??` ────────────────────────────────
 *   §10 单一机制。这条判据一旦散成两份，下一个组件就会再写一遍
 *   `.error`，第三处再漏一次具体原因 —— 而那正是本次事故的形状：
 *   **每一处单独看都合理，合起来就是没人显示。**
 *
 * 语义：`balanceError` 有值 ⇒ 最近一次失败**有具体原因**，用它；
 * 否则退回 `error`（兜底文案，或干脆没有 ⇒ 返回 null）。
 */
export function pickBalanceError(
  state: Pick<OfficialGatewayState, 'error' | 'balanceError'>,
): string | null {
  return state.balanceError ?? state.error;
}
