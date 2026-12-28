/**
 * `store/slices/dispatch.slice.ts` —— **派工列表**（任务 Tab 的数据源）。
 *
 * ⭐ v1.0.33 / fix-52（用户 2026-10-31 批注）：
 *   「CEO 派工不再走 taskQueue，右侧任务 Tab 里就不再显示当前被分配的任务，
 *     员工执行过程中也看不到任何提示……还是希望派工之后能在任务 Tab 看到」
 *
 * ## 为什么单独一个 slice（而不是塞回 taskQueue）
 *
 * fix-39 已拍板**只有一条派工链路**（sidecar 原生 `dispatch_to_employee`），
 * `taskQueue` 是前端自己的队列（应用安装 / 定时任务 / 组织聊天）。
 * 把派工塞回 taskQueue = 又造一份真相源（fix-39 删掉的正是这个）。
 *
 * ⇒ 这里只是 sidecar 事件的**只读投影**：
 *   `dispatch.started` / `dispatch.completed`（SSE）
 *   + `GET /api/dispatches/active`（刷新/重连后恢复）
 *
 * ⚠️ 本 slice 里的条目**不能**用来驱动执行（没有执行权），只用于展示与跳转。
 *
 * @module store/slices/dispatch.slice
 */

import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { listActiveDispatches, type DispatchRow } from '../../services/http/gatewayService';
import type { ExecStep } from '../../services/chat/types';

export type DispatchItem = DispatchRow;

export interface DispatchState {
  items: DispatchItem[];
  /** 最近一次成功拉取的时刻（诊断用）。 */
  loadedAt?: string;
  loading: boolean;
  error?: string;
  /**
   * 「清除已完成」的时刻。轮询会**重新拉回** sidecar 的最近完成列表 ⇒
   * 不做这个水位，用户点了清除 8 秒后它们又会冒出来。
   */
  clearedFinishedAt?: string;
}

const initialState: DispatchState = {
  items: [],
  loading: false,
};

/** 从 sidecar 拉一次快照（轮询 / 进入 CEO 页时）。 */
export const refreshDispatches = createAsyncThunk('dispatch/refresh', async () => {
  const { dispatches } = await listActiveDispatches();
  return dispatches;
});

const slice = createSlice({
  name: 'dispatch',
  initialState,
  reducers: {
    /** SSE `dispatch.started`：立刻插入（不等轮询）。 */
    dispatchStarted: (state, action: PayloadAction<DispatchItem>) => {
      const next = action.payload;
      const idx = state.items.findIndex((it) => it.dispatchId === next.dispatchId);
      if (idx >= 0) state.items[idx] = { ...state.items[idx], ...next };
      else state.items.unshift(next);
    },
    /** SSE `dispatch.completed`：按 id 收敛状态（找不到就忽略 —— 可能是历史事件）。 */
    dispatchCompleted: (
      state,
      action: PayloadAction<{ dispatchId: string; ok: boolean; error?: string; at?: string }>,
    ) => {
      const item = state.items.find((it) => it.dispatchId === action.payload.dispatchId);
      if (!item) return;
      item.status = action.payload.ok ? 'done' : 'failed';
      item.endedAt = action.payload.at ?? new Date().toISOString();
      if (action.payload.error) item.error = action.payload.error;
    },
    /** 清掉已完成的展示项（不动 sidecar 内存）。 */
    clearFinishedDispatches: (state) => {
      state.clearedFinishedAt = new Date().toISOString();
      state.items = state.items.filter((it) => it.status === 'running' || it.status === 'queued');
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(refreshDispatches.pending, (state) => {
        state.loading = true;
      })
      .addCase(refreshDispatches.fulfilled, (state, action) => {
        state.loading = false;
        const watermark = state.clearedFinishedAt;
        const incoming = watermark
          ? action.payload.filter(
              (it) =>
                !(
                  (it.status === 'done' || it.status === 'failed') &&
                  it.endedAt &&
                  it.endedAt <= watermark
                ),
            )
          : action.payload;
        state.items = incoming;
        state.loadedAt = new Date().toISOString();
        state.error = undefined;
      })
      .addCase(refreshDispatches.rejected, (state, action) => {
        state.loading = false;
        // ⚠️ 轮询失败**不清空**列表（网络抖动不该让任务消失）
        state.error = action.error?.message;
      });
  },
});

export const {
  dispatchStarted,
  dispatchCompleted,
  clearFinishedDispatches,
} = slice.actions;

export const dispatchReducer = slice.reducer;

/**
 * 「在途」判据（`running` + `queued`）—— **全前端只此一份**。
 *
 * 会话行角标、员工行角标、轨道 Tab 角标必须用同一个判据，
 * 否则同一屏上两个数字会对不上（v1.0.38 真机 bug，见
 * `computeEmployeeTabBadgeCount` 的注释）。
 */
export const isRunningDispatch = (
  d: Pick<DispatchItem, 'status'> | null | undefined,
): boolean => d?.status === 'running' || d?.status === 'queued';

/**
 * 在途派工**单数** —— 一条派工算一单。
 *
 * ⚠️ 刻意**不**按 `employeeId` / `employeeSessionKey` 去重，也**不**因为缺
 *   `employeeSessionKey` 就把这一单丢掉：这两种「收敛」都会让角标比列表小。
 */
export function countRunningDispatches(
  items?: readonly DispatchItem[] | null,
): number {
  if (!items) return 0;
  let n = 0;
  for (const it of items) if (isRunningDispatch(it)) n += 1;
  return n;
}

/**
 * 左栏「员工」Tab 的角标数字 = **在跑的会话数 + 在途派工单数**。
 *
 * ## 为什么曾经显示 1（用户 2026-12-08 截图：「明明 2 个任务，怎么显示 1？」）
 *
 * 旧实现（`App.tsx`）把派工那一半算成
 * `new Set(items.map(d => d.employeeSessionKey).filter(isString)).size`：
 *   ① **按 `employeeSessionKey` 去重** ⇒ 同一员工 / 同一任务会话上的 2 单只算 1；
 *   ② **缺 key 的条目被整条丢弃** ⇒ 那一单不是算 1，而是算 0。
 * 而「会话行」「员工行」两侧的红色角标是**按单**数的（`running` + `queued`
 * 逐条累加）⇒ 列表里 2 条、Tab 上 1 个。
 *
 * ⇒ 口径统一为「按单」：列表里能看到几条在途派工，Tab 上就是几。
 *   （「在跑的会话」仍然是**会话数**，那是另一个数据源 `chatTaskRegistry`，
 *     两者天然不重叠：被派工的任务会话不进前端 registry。）
 */
export function computeEmployeeTabBadgeCount(opts: {
  /** `chatTaskRegistry` 里在跑的非 CEO 会话数。 */
  runningSessionCount: number;
  /** `dispatch.items`（sidecar 事件投影）。 */
  dispatchItems?: readonly DispatchItem[] | null;
}): number {
  const sessions = Number.isFinite(opts.runningSessionCount) ? opts.runningSessionCount : 0;
  return Math.max(0, sessions) + countRunningDispatches(opts.dispatchItems);
}

/** 进行中的派工（含排队）。 */
export const selectRunningDispatches = (state: { dispatch: DispatchState }): DispatchItem[] =>
  state.dispatch.items.filter(isRunningDispatch);

/** ⭐ fix-52 —— 某个会话上的「进行中派工」数量（会话行红色数字角标）。 */
export const selectRunningDispatchCountForSession = (
  state: { dispatch?: DispatchState },
  sessionKey: string | null | undefined,
): number =>
  sessionKey
    ? (state.dispatch?.items ?? []).filter(
        (it) =>
          (it.employeeSessionKey === sessionKey || it.sessionKey === sessionKey) &&
          isRunningDispatch(it),
      ).length
    : 0;

/** 某个员工会话是不是正在被派工执行（SessionPanel 的「执行中」徽章用）。 */
export const selectRunningDispatchForSession = (
  state: { dispatch?: DispatchState },
  sessionKey: string | null | undefined,
): DispatchItem | undefined =>
  sessionKey
    ? (state.dispatch?.items ?? []).find(
        (it) =>
          (it.employeeSessionKey === sessionKey || it.sessionKey === sessionKey) &&
          isRunningDispatch(it),
      )
    : undefined;

/**
 * ⭐ v1.0.36 / plan 146 —— 某个会话上**正在等**的派工（「观察中」状态条的数据源）。
 *
 * ## 为什么需要它（用户反馈 2026-11-23）
 *
 * 「派工之后主会话一直在观察，体验很好」—— 但以前等待期间**主会话是死的**：
 * 派工工具立刻返回「已派工」，回合就结束了，界面上一动不动 ⇒ 用户以为系统死了。
 *
 * ⇒ 现在：会话底部挂一条「⏳ 正在等待 Zuckerberg 完成派工 · 2:14」，
 *   回报到达后（`dispatch.completed` ⇒ 状态收敛成 done/failed）自动消失。
 *
 * ⚠️ 数据源**只有一处**：`dispatch.items`（`dispatch.started` 插进来、
 *   `dispatch.completed` 收敛状态）⇒ 与任务 Tab 看到的是**同一份**真相。
 */
export const selectWaitingDispatchesForSession = (
  state: { dispatch?: DispatchState },
  sessionKey: string | null | undefined,
): DispatchItem[] =>
  sessionKey
    ? (state.dispatch?.items ?? []).filter(
        (it) =>
          (it.sessionKey === sessionKey || it.employeeSessionKey === sessionKey) &&
          isRunningDispatch(it),
      )
    : [];

/**
 * ⭐ v1.0.34 / plan 089 —— 某次派工的**会话级**执行步骤全集。
 *
 * ## 数据源只有一处
 *
 * 被派工的任务会话（`employeeSessionKey`）的执行步骤落在
 * **`chatSession.sessions[taskKey].meta.execSteps`**（由
 * `refreshSessionExecSteps` 周期从任务会话的 JSONL 重建）⇒
 * 派工卡片与被派工会话的气泡读的是**同一份** ⇒ 不会漂移。
 *
 * ⚠️ 这里**不按 messageId 过滤**：卡片要的是**整条任务**的时间线
 * （气泡那侧才按 `msg.id` 过滤，见 `ChatBubble` 的 `effectiveSteps`）。
 */
export const selectDispatchExecSteps = (
  state: {
    chatSession?: { sessions?: Record<string, { meta?: { execSteps?: ExecStep[] } } | undefined> };
  },
  dispatchItem: DispatchItem | undefined,
): ExecStep[] => {
  const key = dispatchItem?.employeeSessionKey;
  if (!key) return NO_EXEC_STEPS;
  return state.chatSession?.sessions?.[key]?.meta?.execSteps ?? NO_EXEC_STEPS;
};

/** 稳定空数组（`?? []` 每次新建引用 ⇒ 会让 `useSelector` 每次都判定为「变了」）。 */
const NO_EXEC_STEPS: ExecStep[] = [];
