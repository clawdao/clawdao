/**
 * `store/slices/dispatchWake.slice.ts` —— **待唤醒的派工回报**（+ 自动续跑链深）。
 *
 * ⭐ v1.0.34 / plan 112。
 *
 * ## 它解决什么
 *
 * 派工是**异步**的（fix-43）⇒ CEO 回合在派工那一刻就结束了 ⇒
 * 回报到达时**没有任何回合在跑** ⇒ 没人接 ⇒ 老板页静止（真机：5 小时 4 分钟）。
 *
 * ⇒ 这里存「哪些会话有回报还没被消费」，由 `useCeoChat` 订阅并**发起续跑**。
 *
 * ## 为什么是独立 slice（而不是塞进 `dispatch.slice`）
 *
 * - `dispatch.slice` 是**展示投影**（任务 Tab 的列表），它的条目**没有执行权**；
 * - 本 slice 的条目**带执行权**（会触发一轮真实的 CEO 回合）
 *   ⇒ 两者混在一起 ⇒ 「展示投影」这个纯读语义被污染
 *   ⇒ 复刻 fix-39 的教训（「只有一条派工链路」，别造第二份真相源）。
 *
 * ⭐ 单一真相源纪律：**回报事件只有一条**（sidecar 的 `dispatch.completed`），
 * 本 slice 只是它的**另一份投影**（按会话索引），不产生新的回报。
 *
 * @module store/slices/dispatchWake
 */

import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { DispatchReportNotice } from '../../services/chat/dispatchWake';

export interface DispatchWakeState {
  /**
   * 待唤醒的回报（**按会话 id** 索引）。
   *
   * ⭐ 为什么按会话：一个会话可能同时有多个在途派工
   * ⇒ 回报一条条到 ⇒ 每个会话只保留**最新一条**待唤醒的即可
   * （更早的那条正文已经落进会话 JSONL 了，不会丢）。
   *
   * ⭐⭐ v1.0.36 / plan 145 —— 这个表是**全局**的（不只 active 会话）：
   *   派工回报落在**发起派工的那个会话** ⇒ 用户此刻在看别的会话时，
   *   回报照样进表 ⇒ 那个会话空闲时照样能被唤醒（**后台执行**）。
   */
  pending: Record<string, DispatchReportNotice>;
  /**
   * 每个会话**连续自动续跑**的次数（链深）。
   *
   * ⭐ 用户的**手动发言**会把它清零（人的介入 = 新的一轮授权）。
   */
  chain: Record<string, number>;
}

const initialState: DispatchWakeState = {
  pending: {},
  chain: {},
};

const slice = createSlice({
  name: 'dispatchWake',
  initialState,
  reducers: {
    /** 收到派工回报 ⇒ 记成「待唤醒」。 */
    dispatchReportArrived: (state, action: PayloadAction<DispatchReportNotice>) => {
      const notice = action.payload;
      if (!notice?.sessionId || !notice?.dispatchId) return;
      // ⭐⭐ v1.0.36 / plan 145 —— **被取代的回报不唤醒**。
      //
      // ⚠️ 为什么：「被取代」= CEO 自己刚派了新的单，旧单的失败是**预期内**的
      //   ⇒ 若把它当「员工失败」唤醒，CEO 会被自己的旧单叫醒 → 再派一轮
      //   → 再取代一次 ⇒ **自激循环**（真机 2026-11-23 出现过连派三次）。
      //   ⇒ 但这条回报**照常显示**（用户需要看见「这单被接管了」）——
      //   「显示」与「唤醒」是**两件事**（显示在桥接里，唤醒在这里）。
      if (notice.superseded) return;
      // ⭐ 幂等：同一 dispatchId 重复到达（重连重放）⇒ 不覆盖更新的那条。
      const existing = state.pending[notice.sessionId];
      if (existing && existing.dispatchId === notice.dispatchId) return;
      state.pending[notice.sessionId] = notice;
    },

    /** 回报已被消费（唤醒已发起）⇒ 从待唤醒里摘掉。 */
    dispatchReportConsumed: (state, action: PayloadAction<{ sessionId: string }>) => {
      delete state.pending[action.payload.sessionId];
    },

    /** ⭐ 发起了一次自动续跑 ⇒ 链深 +1。 */
    autoWakeStarted: (state, action: PayloadAction<{ sessionId: string }>) => {
      const sid = action.payload.sessionId;
      state.chain[sid] = (state.chain[sid] ?? 0) + 1;
    },

    /** ⭐ 用户手动发言 ⇒ 链深清零（新一轮授权）。 */
    userTurnSpoke: (state, action: PayloadAction<{ sessionId: string }>) => {
      state.chain[action.payload.sessionId] = 0;
    },
  },
});

export const {
  dispatchReportArrived,
  dispatchReportConsumed,
  autoWakeStarted,
  userTurnSpoke,
} = slice.actions;

/** reducer（与其它 slice 的命名约定一致）。 */
export const dispatchWakeReducer = slice.reducer;

export default slice.reducer;

/** 空表（引用稳定 ⇒ 避免 `useSelector` 每次渲染都变）。 */
const EMPTY_PENDING: Record<string, DispatchReportNotice> = {};

/** 空链深表（引用稳定 ⇒ 同上）。 */
const EMPTY_CHAIN: Record<string, number> = {};

/** 取某个会话的待唤醒回报。 */
export function selectPendingDispatchReport(
  state: { dispatchWake?: DispatchWakeState },
  sessionId: string | null | undefined,
): DispatchReportNotice | null {
  if (!sessionId) return null;
  return state.dispatchWake?.pending?.[sessionId] ?? null;
}

/**
 * ⭐⭐ v1.0.36 / plan 145 —— 取**全部**会话的待唤醒回报（**按会话 id** 索引）。
 *
 * ## 为什么要这一条（而不是只用 `selectPendingDispatchReport`）
 *
 * 旧唤醒 effect 只读「**当前会话**」的待唤醒回报 ⇒ 派工回报落在别的会话时
 * ⇒ 永远读不到 ⇒ 永远不唤醒 ⇒ 用户只能**手动点一下那个会话**才醒
 * （真机 2026-11-23：「一定要手动点击那个 session 会话，才能看到派工返回
 * 唤醒的 CEO 开始执行，而不是在后台执行」）。
 *
 * ⭐ 这里返回的是**记录本身**（引用稳定）⇒ `useSelector` 不会每次渲染都
 *   拿到新对象（否则 ⇒ 无限重渲染）。
 */
export function selectPendingDispatchReportsBySession(
  state: { dispatchWake?: DispatchWakeState },
): Record<string, DispatchReportNotice> {
  return state.dispatchWake?.pending ?? EMPTY_PENDING;
}

/**
 * ⭐⭐ v1.0.36 / plan 145 —— 取**全部**会话的自动续跑链深（按会话 id 索引）。
 *
 * ⭐ 同样是**引用稳定**的返回值（空表用模块级常量兜底）。
 */
export function selectAutoWakeChainBySession(
  state: { dispatchWake?: DispatchWakeState },
): Record<string, number> {
  return state.dispatchWake?.chain ?? EMPTY_CHAIN;
}

/** 取某个会话的自动续跑链深。 */
export function selectAutoWakeChain(
  state: { dispatchWake?: DispatchWakeState },
  sessionId: string | null | undefined,
): number {
  if (!sessionId) return 0;
  return state.dispatchWake?.chain?.[sessionId] ?? 0;
}
