/**
 * managed-issues/execution.ts —— ⭐ **承接单执行记录**的唯一写入/读取口
 * （2026-12-11 · 对齐定时任务的 `task_executions` 模型）。
 *
 * ## 为什么单独成文件
 *
 * 编排器（`orchestrator.ts`）已经贴着 800 行硬阈值，且「执行历史」是一条**独立职责**
 * （记录每次尝试，而不是编排调度）⇒ 拆出来，编排器只调两个函数。
 *
 * ## 口径
 *
 * - **一次执行一条记录**（`exec_id` 唯一）⇒ 同一条单重跑 N 次就有 N 条；
 * - **每次执行一个会话**（`managed-<publicNo>-<execId>`）⇒ 历史里点第 N 次看到的就是第 N 次的对话
 *   （旧实现固定 `managed-<publicNo>` ⇒ 多次执行写进同一个会话，点了看到的是累积内容）；
 * - `session_key` 走**唯一构造入口** `employeeSessionKeyOf`（不手拼）；
 * - 执行员工走**唯一解析口** `resolveManagedEmployeeId`（本机登记 → 服务端 `auto_manage.assigneeId`
 *   → 环境变量 → 兜底），不再只看环境变量。
 *
 * @module server/managed-issues/execution
 */
import { randomUUID } from 'node:crypto';

import { employeeSessionKeyOf } from '../session-identity';
import { managedSessionIdOf, resolveManagedEmployeeId } from './employee';
import {
  beginManagedExecution,
  finishManagedExecution,
  listManagedExecutions,
  readAutoManageSnapshot,
  type ManagedIssueExecutionRow,
  type ManagedIssueRow,
} from './store';

export interface ManagedRunHandle {
  execId: string;
  employeeId: string;
  sessionId: string;
  sessionKey: string;
}

/** 某条承接单的执行历史（新的在前）。 */
export function managedExecutionHistory(
  publicNo: string,
  limit = 20,
): ManagedIssueExecutionRow[] {
  return listManagedExecutions(publicNo, limit);
}

/**
 * 记「本次执行开始」，返回本次执行的身份（会话 id / 会话 key / 执行人）。
 *
 * ⚠️ 必须在真正发起回合**之前**调用：进程被杀时至少留一条 `running` 记录
 * （`recoverInterruptedRuns` 会把行收敛成失败，历史里也应有对应痕迹）。
 */
export function beginManagedRun(input: {
  row: Pick<ManagedIssueRow, 'public_no' | 'assignee_id' | 'auto_manage_json'>;
  workdir: string;
  startedAt?: string;
}): ManagedRunHandle {
  const execId = randomUUID().replace(/-/g, '').slice(0, 12);
  const employeeId = resolveManagedEmployeeId({
    assigneeId: input.row.assignee_id,
    autoManage: readAutoManageSnapshot(input.row as ManagedIssueRow),
  });
  const sessionId = managedSessionIdOf(input.row.public_no, execId);
  const sessionKey = employeeSessionKeyOf(employeeId, sessionId);
  beginManagedExecution({
    execId,
    publicNo: input.row.public_no,
    employeeId,
    sessionId,
    sessionKey,
    workdir: input.workdir,
    ...(input.startedAt ? { startedAt: input.startedAt } : {}),
  });
  return { execId, employeeId, sessionId, sessionKey };
}

/** 记「本次执行结束」（成功 / 失败 / 取消）。 */
export function endManagedRun(input: {
  execId: string;
  status: 'done' | 'failed' | 'cancelled';
  error?: string | null;
  finishedAt?: string;
}): void {
  finishManagedExecution(input);
}
