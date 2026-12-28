/**
 * planGuard — Plan 044 (W2) 护栏：会话连续发起工具调用但从未 `update_plan`
 * 时，在下一个 turn 开头注入一次「请先 update_plan」steering（幂等）。
 *
 * 语义：
 *   - `recordToolCall(sessionId)`：工具事件流在每次「工具调用开始」时调用。
 *   - 只要该 session 在 planSlice 已有 plan 快照，护栏即视为满足；plan 落地后
 *     调用 `resetPlan(sessionId)` 清空计数与提醒标记（planBridge.emitPlanUpdated
 *     是唯一写路径，已内置 reset）——下一个无 plan 的多步骤作业会重新计时。
 *   - `takeTurnSteering(sessionId, snapshot)`：每个 turn 开头调用一次，返回：
 *       * 快照存在 → `planProgressPrompt(plan)`（多步任务进度锚点，每 turn 注入）；
 *       * 无快照但工具调用 ≥3 次且本 episode 未提醒 → 一次性「先 update_plan」
 *         steering（返回即标记 fired，幂等）；
 *       * 其余情况 → null（不注入噪音）。
 *
 * 依赖方向：plan → planSteering；不 import planBridge / planSlice（避免循环依赖），
 * 快照由调用方（CEO / 员工会话服务）通过 `planBridge.getPlanSnapshot` 传入。
 */

import type { UpdatePlanArgs } from '@clawdao/shared-types';
import {
  PLAN_MIN_EXPECTED_TOOL_CALLS,
  buildPlanUseRules,
  planProgressPrompt,
} from './planSteering';

interface GuardEntry {
  /** 自上次有 plan（或从未有 plan）以来观察到的工具调用次数。 */
  toolCalls: number;
  /** 本 episode 是否已注入过一次性「先 update_plan」提醒。 */
  reminded: boolean;
}

/** 进程内护栏状态：keyed by sessionId，跨 turn 存活，随 plan 落地重置。 */
const guardState = new Map<string, GuardEntry>();

/** 观察一次工具调用开始（由会话工具事件流调用）。 */
export function recordToolCall(sessionId: string): void {
  if (!sessionId) return;
  const entry = guardState.get(sessionId) ?? { toolCalls: 0, reminded: false };
  entry.toolCalls += 1;
  guardState.set(sessionId, entry);
}

/** plan 落地 / plan 快照存在时清空护栏（新 episode 重新计时）。 */
export function resetPlan(sessionId: string): void {
  if (sessionId) guardState.delete(sessionId);
}

/** 测试辅助：读取某 session 当前累计工具调用数。 */
export function getGuardToolCallCount(sessionId: string): number {
  return guardState.get(sessionId)?.toolCalls ?? 0;
}

/**
 * turn 开头的 steering 注入（唯一入口，幂等）。
 *
 * @returns 需要注入到本轮提示词开头的 steering 文本；无 plan 且未触发护栏时返回 null。
 */
export function takeTurnSteering(
  sessionId: string | undefined | null,
  planSnapshot: UpdatePlanArgs | null,
): string | null {
  if (!sessionId) return null;

  if (planSnapshot && planSnapshot.plan.length > 0) {
    // 多步骤作业进行中 —— 每轮注入共享进度文本，把 agent 锚定在
    // 「每完成一步立即 update_plan」的契约上。
    resetPlan(sessionId);
    return planProgressPrompt(planSnapshot);
  }

  const entry = guardState.get(sessionId);
  if (!entry || entry.reminded) return null;
  if (entry.toolCalls < PLAN_MIN_EXPECTED_TOOL_CALLS) return null;

  entry.reminded = true;
  return (
    '## 提醒：多步骤任务请先 update_plan\n' +
    `你在未建立计划的情况下已连续发起 ${entry.toolCalls} 次工具调用。` +
    '若任务预计需要多次工具调用，请先调用一次 `update_plan` 建立任务清单，' +
    '每完成一步立即更新状态，再继续执行；单次查询类任务不需要计划。\n\n' +
    buildPlanUseRules()
  );
}
