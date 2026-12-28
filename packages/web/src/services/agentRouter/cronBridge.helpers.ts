/**
 * Helper functions for cronBridge — extracted for testability.
 *
 * v1.0.10 阶段 1 拆分。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 */
import { store } from '../../store';
import type { TaskItem } from '../../store/slices/taskQueue.slice';
import type { ChatRuntimePrefs } from '../chat/types';
import { generateId } from '@clawdao/shared-utils';
import { DEDUP_WINDOW_MS, type RouterContext } from './types';

interface EmployeeLite {
  id: string;
  role?: string;
  title?: string;
  agentId?: string;
}

/**
 * Resolve the best target employee for a due task.
 *
 * Priority: payload.assigneeId → first director/CEO → first employee with
 * agentId → first employee overall.
 */
export function resolveTargetEmployeeId(payloadAssigneeId?: string | null): string {
  const state = store.getState() as { employee: { items: EmployeeLite[] } };
  const employees = state.employee.items || [];
  if (payloadAssigneeId) return payloadAssigneeId;
  const director = employees.find(e => e.role === 'director' || e.title?.toLowerCase().includes('ceo'));
  if (director) return director.id;
  const withAgent = employees.find(e => e.agentId);
  if (withAgent) return withAgent.id;
  return employees[0]?.id ?? 'ceo-director';
}

/**
 * ⭐ v1.0.34 / plan 109 —— **此刻用户正在看的 CEO 会话 id**（任务的归属会话）。
 *
 * 用途：定时 / cron 任务到期时，把它记进任务条目 ⇒
 * 任务开始与结束的通知**落在同一个会话**（用户中途切会话也不会拆散）。
 */
export function currentCeoSessionId(): string | null {
  const state = store.getState() as {
    ceoChat?: { activeSessionId?: string | null };
  };
  return state.ceoChat?.activeSessionId ?? null;
}

/**
 * Build a TaskItem for a due task, regardless of which path emitted it
 * (Rust `task:scheduled:due` or Pi Gateway `cron:task:due` SSE).
 *
 * ⭐ v1.0.34 / plan 109 —— `originSessionId` = **这条任务的归属会话**
 * （= 入队这一刻用户正在看的那次对话）⇒ 通知不会因为用户中途切会话而拆散。
 */
export function buildTaskItem(
  taskId: string,
  content: string,
  name: string,
  targetEmployeeId: string,
  assignerId: string,
  prefix: string,
  originSessionId?: string | null,
  /**
   * ⭐ v1.0.35 / plan 133 —— **执行参数**（授权 / 能力 / 思考 / 浏览器）。
   *
   * 为什么必须带：定时任务是**无人值守**的 ⇒ 若不显式带 `alwaysApprove`，
   * 审批门会按「交互回合」处理 ⇒ `bash` / `write` / `edit` 每次等满 60s
   * 等一个**没人能点的**弹窗 ⇒ 3 次超时后熔断 ⇒ 任务停在「授权超时」。
   * （真机取证 2026-11-19：`task_executions.result` 原文「连续两次授权超时（各 60 秒）」。）
   */
  runtimePrefs?: ChatRuntimePrefs,
): TaskItem {
  return {
    id: `${prefix}-${taskId}-${Date.now()}`,
    scheduledTaskId: taskId,
    // ⭐ v1.0.35 / plan 134 —— **本次执行的唯一标识**。
    //
    // 为什么每次执行都要一个自己的 runId：
    //   plan 133 让「一任务一会话」（`task-<taskId>`）⇒ 同一任务的多次执行
    //   **共用**一个会话 ⇒ 执行历史里「点第 3 期」看到的却是 1~3 期累积的内容。
    //   plan 134 改成「**每次执行一个会话**」⇒ 会话 key 必须带 runId。
    //
    // ⚠️ 长度：`generateId()` ≈ 15 字符（base36 时间戳 + 6 位随机）
    //   ⇒ 会话 key 会变成 JSONL **文件名** ⇒ 必须短
    //   （Windows MAX_PATH 260 是真约束，见 cross-platform 分册）。
    runId: generateId(),
    content: content || name || '定时任务',
    assignerId,
    assigneeId: targetEmployeeId,
    priority: 'normal',
    status: 'pending',
    dependsOn: [],
    executionLogs: [],
    createdAt: new Date().toISOString(),
    type: 'distribution',
    source: 'direct',
    ...(originSessionId ? { originSessionId } : {}),
    ...(runtimePrefs ? { runtimePrefs } : {}),
  };
}

/**
 * Track a taskId in the dedup window. Returns `true` if the task was
 * already seen in the last DEDUP_WINDOW_MS (caller should skip).
 */
export function markRecentTask(context: RouterContext, taskId: string): boolean {
  if (context.recentDueTaskIds.has(taskId)) {
    return true;
  }
  context.recentDueTaskIds.add(taskId);
  setTimeout(() => context.recentDueTaskIds.delete(taskId), DEDUP_WINDOW_MS);
  return false;
}
