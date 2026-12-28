/**
 * v1.0.26 — 审批弹窗 Redux slice（plan 32 §6.2 / Stage C C-4）。
 *
 * ⭐⭐ v1.0.34 / plan 085 W4 —— **单槽改队列**。
 *
 * 旧实现只有一个 `currentId` / `currentRequest` 槽位：第 2 个审批一到就
 * **顶掉**第 1 个（第 1 个的 Promise 仍挂着、用户再也点不到它）⇒ 等它
 * 自己超时。084 §3 #12 已把这条钉成「不一致」：问答是 FIFO 队列 + 上限 3，
 * 审批是单槽覆盖 ⇒ 两套语义并存。
 *
 * ⇒ 现在与问答**同一口径**：FIFO 队列、上限 {@link APPROVAL_QUEUE_MAX}（3）、
 *   面板显示「还有 N 个待审批」。**超限不再静默丢弃**（084 #14 的口径）：
 *   `approvalService` 在入队前判容量，满则**立即**按「超时」结算
 *   （fail-closed：审批不放行）+ 用户可见 toast。
 *
 * 队列条目 = `{ id, request }`；`selectApprovalDialog` 仍返回队首，
 * 兼容既有消费方（ApprovalDialog）。
 *
 * @module store/slices/approvalSlice
 */
import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
// ⭐ v1.0.33 / fix-46 —— 请求类型扩成「共享类型 ∪ 安装请求」
//   （安装请求定义在 web 包内，见 services/security/install-approval-request）。
import type { AnyApprovalRequest } from '../../services/security/install-approval-request';

/** 队列上限（与 `askQuestion.slice` 的 `maxQueueSize: 3` 同口径）。 */
export const APPROVAL_QUEUE_MAX = 3;

export interface PendingApproval {
  id: string;
  request: AnyApprovalRequest;
}

export interface ApprovalState {
  /** FIFO 队列。队首 = 当前展示的那一个。 */
  queue: PendingApproval[];
}

const initialState: ApprovalState = {
  queue: [],
};

const approvalSlice = createSlice({
  name: 'approval',
  initialState,
  reducers: {
    showDialog(state, action: PayloadAction<PendingApproval>) {
      const next = action.payload;
      // 幂等：SSE 重放 / 双挂载可能重复投递同一个 id。
      if (state.queue.some((q) => q.id === next.id)) return;
      // 最后一道兜底（正常路径由 approvalService 先判容量并立即结算）。
      if (state.queue.length >= APPROVAL_QUEUE_MAX) {
        console.warn(
          `[approval] queue full (${state.queue.length}/${APPROVAL_QUEUE_MAX}); dropping ${next.id}`,
        );
        return;
      }
      state.queue.push(next);
    },
    /** 关掉**某一个**（决策完成 / 超时 / 取消）。队列里其它条目不受影响。 */
    removeDialog(state, action: PayloadAction<{ id: string }>) {
      state.queue = state.queue.filter((q) => q.id !== action.payload.id);
    },
    /** 全清（cancelAll / 测试 / 会话中止）。 */
    resetDialog(state) {
      state.queue = [];
    },
  },
});

export const { showDialog, removeDialog, resetDialog } = approvalSlice.actions;

/**
 * 队首（当前应展示的审批）+ 还有几个在排队。
 *
 * ⚠️ `pendingCount` = **队首之外**的数量（UI 文案「还有 N 个待审批」）。
 */
export const selectApprovalDialog = (state: {
  approval?: ApprovalState;
}): { id: string | null; request: AnyApprovalRequest | null; pendingCount: number } => {
  const queue = state.approval?.queue ?? [];
  return {
    id: queue[0]?.id ?? null,
    request: queue[0]?.request ?? null,
    pendingCount: Math.max(0, queue.length - 1),
  };
};

/** 整个队列（守卫 / 诊断用）。 */
export const selectApprovalQueue = (state: {
  approval?: ApprovalState;
}): PendingApproval[] => state.approval?.queue ?? [];

export default approvalSlice.reducer;
