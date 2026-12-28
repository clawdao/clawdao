/**
 * v1.0.26 — Todo List Redux Slice（plan 30 §4 / Stage A A-4）。
 *
 * 决策 TDL-2：任务清单**不做 SQLite 持久化**，随会话消息流存在。
 * 重新打开会话时由 planBridge 从消息历史重建（如有需要）。
 *
 * 状态结构（plan 30 §4）：
 *   history: sessionId → plan updates 历史
 *   current: sessionId → 最新一次 update_plan 调用
 *
 * @module store/slices/planSlice
 */

import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { UpdatePlanArgs } from '@clawdao/shared-types';

export interface PlanSliceState {
  history: Record<string, UpdatePlanArgs[]>;
  current: Record<string, UpdatePlanArgs | null>;
}

const initialState: PlanSliceState = {
  history: {},
  current: {},
};

const planSlice = createSlice({
  name: 'plan',
  initialState,
  reducers: {
    /** 收到 plan:updated 时触发（唯一写入路径 —— §10 单一机制） */
    addPlanUpdate(
      state,
      action: PayloadAction<{ sessionId: string; plan: UpdatePlanArgs }>,
    ) {
      const { sessionId, plan } = action.payload;
      if (!state.history[sessionId]) state.history[sessionId] = [];
      state.history[sessionId].push(plan);
      state.current[sessionId] = plan;
    },
    /** 会话关闭 / 删除时清空 */
    clearSessionPlans(state, action: PayloadAction<string>) {
      delete state.history[action.payload];
      delete state.current[action.payload];
    },
    /**
     * ⭐⭐ v1.0.34 / plan 107 —— 从**会话消息流**重建计划快照（重载 / 切回会话）。
     *
     * ## 为什么需要
     *
     * 本 slice 只在内存里（见文件头的 TDL-2），全仓**唯一**写入路径是
     * `planBridge.emitPlanUpdated`（实时镜像）⇒ 重启 / 切走再回来时
     * `current[sessionId]` 是空的 ⇒ 输入框上方的「计划胶囊」消失，
     * 而消息流里的计划卡还在（**两个面不一致**）。
     *
     * 文件头那句「重新打开会话时由 planBridge 从消息历史重建（如有需要）」
     * 从来没实现过 —— 这里补上。
     *
     * ## 语义纪律：**只在空槽位写**
     *
     * 实时快照永远更权威（它带的是模型最新一次同步）。若已经有值还允许
     * 覆盖，一次「切回会话」就会把实时进度**倒退**成磁盘上较早的快照。
     * ⇒ `current[sessionId]` 已有值 ⇒ **不写**（返回原状态）。
     *
     * `history` 也只在没有历史时补一条（不制造假的「计划被更新过 N 次」）。
     */
    restorePlan(
      state,
      action: PayloadAction<{ sessionId: string; plan: UpdatePlanArgs }>,
    ) {
      const { sessionId, plan } = action.payload;
      if (!sessionId) return;
      if (state.current[sessionId]) return; // 实时快照优先
      state.current[sessionId] = plan;
      if (!state.history[sessionId]?.length) {
        state.history[sessionId] = [plan];
      }
    },
  },
});

export const { addPlanUpdate, clearSessionPlans, restorePlan } = planSlice.actions;

// RootState 是宽松的 {[key: string]: any}，这里用可选键兼容。
export const selectCurrentPlan = (
  state: { plan?: PlanSliceState },
  sessionId: string,
): UpdatePlanArgs | null => state.plan?.current[sessionId] ?? null;

export const selectPlanHistory = (
  state: { plan?: PlanSliceState },
  sessionId: string,
): UpdatePlanArgs[] => state.plan?.history[sessionId] ?? [];

export default planSlice.reducer;
