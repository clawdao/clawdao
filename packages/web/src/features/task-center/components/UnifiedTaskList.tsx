/**
 * `features/task-center/components/UnifiedTaskList.tsx` —— 统一任务列表（plan 122 W6）
 *
 * ## 为什么不是直接复用 `TaskList.tsx`
 *
 * `TaskList.tsx`（276 行）只认 `ScheduledTask` —— 它渲染的是**定义层**：
 * 运行时队列项没有 `triggerType` / `triggerConfig`，托管承接单更没有这些字段。
 * 硬塞进 `TaskList` 会变成一堆 `as any` 和 `?.` 兜底（= 第三套口径）。
 *
 * ⇒ 分工：
 * - **`TaskList.tsx`** 保留给组织画布（`OrgTaskPanel`，只列本组织定义层）—— **数据契约不变**
 *   （仍吃 `ScheduledTask`）；但它的状态徽章**已改为复用 canonical 口径层**
 *   （`unifiedTask.ts`），不再自己写一份「进行中」映射（2026-11-18 修：旧的兜底分支
 *   把所有 `'active'` 的定时任务都标成「进行中」⇒ 谎报）；
 * - **本组件**渲染 `UnifiedTask[]`（三层合并后的统一形状），**操作仍然复用**
 *   `taskCenter.thunks.ts` 的 CRUD（不新造 CRUD —— 设计底稿 §6「净新增逻辑只有六处」）。
 *
 * ⚠️ 托管承接单（`source === 'managed'`）的行**不给本地编辑/删除**：
 *   它的托管事实在**服务端**（`auto_manage`），本地删了也删不掉服务端的托管关系 ⇒
 *   只能显示「到「发现 › 反馈」里改托管」。这一条是「三端共享同一份事实」的必然结果。
 *
 * @module features/task-center/components/UnifiedTaskList
 */
import React, { useState } from 'react';
import {
  ArrowPathIcon,
  BoltIcon,
  CheckCircleIcon,
  ClockIcon,
  PauseIcon,
  PlayIcon,
  TrashIcon,
  XCircleIcon,
} from '@heroicons/react/24/solid';

import { invoke } from '../../../services/tauri';
import {
  CANONICAL_STATUS_LABEL,
  MG_MODE_LABEL,
  QUEUE_REASON_LABEL,
  type UnifiedTask,
} from '../unifiedTask';
// ⭐ v1.0.36 / plan 138 —— **时间线事实**（本次开始于 / 已跑多久 / 逾期多久）。
//   真机取证 2026-11-21：运行中的卡片把「上一轮遗留的 next_run」标成「下次」，
//   也没有「本次开始于」⇒ 用户把「下次 11/21 06:00」读成「06:00 就开跑了」。
import { computeScheduleTruth } from '../scheduleTruth';
// ⭐ 远端 12 态的中文标签 —— 与 Issue 工作台**同一张表**（不另造第二份文案）
import { ISSUE_STATUS_META } from '../../feedback/constants';
// ⭐ v1.0.35 / plan 134 —— 执行历史**共享组件**（唯一实现；`TaskList` 也用它）。
import { ExecutionHistoryPanel } from './ExecutionHistoryPanel';
// ⭐ 2026-12-11 —— 承接单的执行历史（sidecar 侧 `managed_issue_executions`，形状与定时任务一致）。
import { ManagedExecutionHistory } from './ManagedExecutionHistory';
// ⭐ 2026-12-11 —— 按项目名找本机仓库（只建议、不自动绑定）。
import { matchProjectByName, type MatchableProject } from '../projectMatch';

/** 状态徽章配色（**唯一**一份映射）。 */
function statusBadgeClass(status: UnifiedTask['status']): string {
  switch (status) {
    case 'running':
      return 'bg-claude-blue/10 text-claude-blue';
    case 'failed':
      return 'bg-claude-error/10 text-claude-error';
    case 'done':
      return 'bg-claude-accent/10 text-claude-accent';
    case 'verifying':
      return 'bg-claude-purple/10 text-claude-purple';
    case 'queued':
    case 'scheduled':
      return 'bg-claude-warning/10 text-claude-warning';
    default:
      return 'bg-claude-surfaceInset text-claude-textSecondary';
  }
}

/** 来源标记。 */
function sourceBadge(task: UnifiedTask) {
  if (task.source === 'managed') {
    return (
      <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] bg-claude-purple/10 text-claude-purple whitespace-nowrap">
        承接单
      </span>
    );
  }
  if (task.source === 'queue') {
    return (
      <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] bg-claude-blue/10 text-claude-blue whitespace-nowrap">
        运行时
      </span>
    );
  }
  return (
    <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] bg-claude-surfaceInset text-claude-textSecondary whitespace-nowrap">
      定时
    </span>
  );
}

/** 触发方式的中文标签。 */
function kindLabel(task: UnifiedTask): string {
  if (task.source === 'managed') return task.autoManage?.mgMode ? MG_MODE_LABEL[task.autoManage.mgMode] : '托管';
  switch (task.kind) {
    case 'once':
      return '一次性';
    case 'interval':
      return '间隔执行';
    case 'cron':
      return '循环';
    default:
      return '立即执行';
  }
}

export interface UnifiedTaskListProps {
  tasks: UnifiedTask[];
  /** 高亮的那一条（从日历点过来时用）。 */
  highlightId?: string | null;
  /** 编辑（**只对定义层有效**；其它来源会被忽略）。 */
  onEdit: (task: UnifiedTask) => void;
  onToggle: (task: UnifiedTask) => void;
  onDelete: (task: UnifiedTask) => void;
  onTrigger: (task: UnifiedTask) => void;
  /** 承接任务 Tab：多显示远端状态 / 排期策略 / 本机进度。 */
  showManagedDetail?: boolean;
  /**
   * ⭐ v1.0.36 / plan 138 —— 当前时刻（毫秒）。
   *
   * 默认 `Date.now()`；**测试注入假时钟** ⇒ 时间线文案可断言
   * （否则「已跑 45 分钟」这类断言每次跑都不一样）。
   */
  nowMs?: number;
  /**
   * ⭐ 2026-12-11 —— 承接单被**绑定项目**后通知宿主刷新（面板据此重拉 `managed_issue_list`）。
   */
  onManagedChanged?: () => void;
  /**
   * ⭐ 2026-12-11 —— 本机员工清单（`selectNodes`）。
   *
   * 给了才渲染「指定员工」的行内入口；不给（裸渲染 / 老调用点）⇒ 不渲染，不影响其它行为。
   */
  employees?: Array<{ id: string; name: string }>;
  /**
   * ⭐ 2026-12-11 —— 定时任务「未指定执行员工」时行内直接指定（走 `updateScheduledTask`）。
   * 不给 ⇒ 只显示警示文案（历史行为）。
   */
  onAssignEmployee?: (task: UnifiedTask, employeeId: string) => void;
  /**
   * ⭐ 2026-12-11 —— 本机项目清单（`selectActiveProjects`）：绑定项目时**按名称选仓库**，
   * 不必手敲路径。不给 ⇒ 只剩路径输入框（历史行为）。
   */
  projects?: MatchableProject[];
}

export function UnifiedTaskList({
  tasks,
  highlightId,
  onEdit,
  onToggle,
  onDelete,
  onTrigger,
  showManagedDetail,
  nowMs,
  onManagedChanged,
  employees,
  onAssignEmployee,
  projects,
}: UnifiedTaskListProps) {
  // ⭐ v1.0.36 / plan 138 —— 整列表共用一个「现在」⇒ 同一次渲染里各卡片口径一致。
  const now = nowMs ?? Date.now();
  // ⭐ v1.0.35 / plan 134 —— 展开「执行历史」的那一条（同时只开一条）。
  const [historyTaskId, setHistoryTaskId] = useState<string | null>(null);
  // ⭐ 2026-12-11 —— 承接单「绑定项目」的行内表单（同时只开一条）。
  const [bindTaskId, setBindTaskId] = useState<string | null>(null);
  const [bindPath, setBindPath] = useState('');
  const [bindError, setBindError] = useState<string | null>(null);
  const [bindBusy, setBindBusy] = useState(false);
  /** 按项目名匹配到的本机项目（只提示，不自动绑定）。 */
  const [bindHint, setBindHint] = useState<string | null>(null);

  /**
   * ⭐ 2026-12-11 —— 打开「绑定项目」表单：按项目名在本机项目里找**唯一**命中的那个，
   * 命中就**预填**路径（用户仍要点「绑定」——绑错仓库 = 在错的代码库里真跑一遍）。
   */
  const openBind = (task: UnifiedTask) => {
    setBindTaskId((cur) => (cur === task.id ? null : task.id));
    setBindError(null);
    const hit = projects?.length
      ? matchProjectByName(`${task.name} ${task.content}`, projects)
      : null;
    setBindPath(hit?.path ?? '');
    setBindHint(hit ? `已按项目名匹配到「${hit.name}」，确认无误后点「绑定」` : null);
  };

  const submitBind = async (publicNo: string) => {
    const workdir = bindPath.trim();
    if (!workdir) {
      setBindError('请填写项目仓库的本地路径');
      return;
    }
    setBindBusy(true);
    setBindError(null);
    try {
      await invoke('managed_issue_bind_project', { publicNo, workdir });
      setBindTaskId(null);
      setBindPath('');
      setBindHint(null);
      onManagedChanged?.();
    } catch (err: unknown) {
      setBindError(err instanceof Error ? err.message : String(err));
    } finally {
      setBindBusy(false);
    }
  };

  return (
    <ul className="space-y-2" data-testid="unified-task-list" data-task-count={tasks.length}>
      {tasks.map(task => {
        const key = `${task.source}:${task.id}`;
        const isManaged = task.source === 'managed';
        const isScheduled = task.source === 'scheduled';
        const highlighted = highlightId === task.id || highlightId === task.sourceRef?.publicNo;
        // ⭐ v1.0.36 / plan 138 —— 这条任务在时间线上「该怎么说」。
        const truth = computeScheduleTruth(task, now);
        return (
          <li
            key={key}
            data-testid={`task-row-${task.source}`}
            data-task-id={task.id}
            data-status={task.status}
            className={`bg-claude-surface border rounded-xl px-4 py-3 ${
              highlighted ? 'border-claude-accent ring-1 ring-claude-accent/40' : 'border-claude-border'
            }`}
          >
            <div className="flex items-start gap-3">
              <span
                className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full whitespace-nowrap ${statusBadgeClass(task.status)}`}
              >
                {task.status === 'running' ? <ArrowPathIcon className="w-3 h-3 animate-spin" /> : null}
                {task.status === 'done' ? <CheckCircleIcon className="w-3 h-3" /> : null}
                {task.status === 'failed' ? <XCircleIcon className="w-3 h-3" /> : null}
                {CANONICAL_STATUS_LABEL[task.status]}
              </span>
              {sourceBadge(task)}

              <div className="flex-1 min-w-0">
                <p className="text-sm text-claude-text truncate" title={task.content}>
                  {task.name}
                </p>
                <div className="flex items-center gap-2 mt-0.5 text-[11px] text-claude-textSecondary flex-wrap">
                  <span>{kindLabel(task)}</span>
                  {task.triggerText ? <span>· {task.triggerText}</span> : null}
                  {task.assigneeId || task.assigneeName ? (
                    <span>· {task.assigneeName || task.assigneeId}</span>
                  ) : isScheduled ? (
                    /* ⭐ v1.0.35 / plan 134 —— **定时任务没指定执行员工** ⇒ 显式标注。
                       旧行为：静默兜底到 CEO（`resolveTargetEmployeeId`）⇒
                       用户以为「这活儿是小王做的」，实际是 CEO 做的 ⇒ **静默错配**。
                       ⚠️ 这里**不**改成执行失败：存量任务要继续跑（不打断产出），
                       真正的「假失败」由「指定了但员工没了」那条判据负责（显式失败）。
                       ⭐ 2026-12-11 —— 顺手给出行内「指定员工」入口（用户批注：
                       「最好也指定员工」），不必再开编辑弹窗。 */
                    <span className="text-claude-warning inline-flex items-center gap-1 flex-wrap">
                      · ⚠ 未指定执行员工（由 CEO 代跑）
                      {employees && onAssignEmployee ? (
                        <select
                          value=""
                          onChange={(e) => {
                            const employeeId = e.target.value;
                            if (employeeId) onAssignEmployee(task, employeeId);
                          }}
                          data-testid={`task-assign-employee-${task.id}`}
                          className="px-1 py-0.5 border border-claude-border rounded text-[11px] bg-white text-claude-text"
                        >
                          <option value="">指定员工…</option>
                          {employees.map(emp => (
                            <option key={emp.id} value={emp.id}>
                              {emp.name || emp.id}
                            </option>
                          ))}
                        </select>
                      ) : null}
                    </span>
                  ) : null}
                  {/* ⭐ v1.0.36 / plan 138 —— **运行中**：说清「本次何时开始 / 已跑多久」。
                      真机取证 2026-11-21：以前这里什么都不说，只有一个「运行中」转圈
                      ⇒ 用户无法区分「在跑」和「卡住」，也无法知道这轮跑了多久。 */}
                  {truth.runningStartedAt ? (
                    <span className="inline-flex items-center gap-0.5 text-claude-blue">
                      <ArrowPathIcon className="w-3 h-3 animate-spin" />
                      本次开始于 {formatTime(truth.runningStartedAt)}
                      {truth.elapsedText ? ` · 已跑 ${truth.elapsedText}` : ''}
                    </span>
                  ) : null}
                  {/* ⭐ v1.0.36 / plan 138 —— `next_run` 若是**过期遗留值**（运行中、
                      排期时刻已过）⇒ 它不是「下次」，是上一轮留下的旧排期 ⇒ 不得这么标。
                      （真机现场：运行中却显示「下次 11/21 06:00」，被读成「06:00 就开跑了」。） */}
                  {task.nextRun && !truth.nextRunIsStale ? (
                    <span className="inline-flex items-center gap-0.5">
                      <ClockIcon className="w-3 h-3" />
                      下次 {formatTime(task.nextRun)}
                    </span>
                  ) : null}
                  {/* ⭐ v1.0.36 / plan 138 —— **逾期未执行**：计划时刻已过、却还没开跑。 */}
                  {truth.overdueText ? (
                    <span className="text-claude-warning">· ⚠ 已逾期 {truth.overdueText}未执行</span>
                  ) : null}
                  {task.runCount > 0 ? <span>· 已执行 {task.runCount} 次</span> : null}
                  {task.failCount > 0 ? (
                    <span className="text-claude-error">· 失败 {task.failCount} 次</span>
                  ) : null}
                </div>

                {/* ⭐ 托管承接单：排期策略 / 等待原因 / 远端状态（**展示**用，不参与判据） */}
                {isManaged ? (
                  <div className="mt-1 flex items-center gap-2 text-[11px] text-claude-textSecondary flex-wrap">
                    {task.autoManage?.mgMode ? (
                      <span className="rounded bg-claude-surfaceInset px-1.5 py-0.5">
                        排期：{MG_MODE_LABEL[task.autoManage.mgMode]}
                        {task.autoManage.notBefore ? ` · ${formatTime(task.autoManage.notBefore)}` : ''}
                      </span>
                    ) : null}
                    {task.status === 'queued' ? (
                      <span className="rounded bg-claude-warning/10 text-claude-warning px-1.5 py-0.5">
                        等待：{QUEUE_REASON_LABEL[task.queueReason || 'capacity']}
                      </span>
                    ) : null}
                    {task.remoteStatus ? (
                      <span className="rounded bg-claude-surfaceInset px-1.5 py-0.5" title="远端状态以服务端为准，只用于展示">
                        {/* ⚠️ G8：界面**绝不**出现英文枚举 / 字段名 ⇒ 走**同一张**状态标签表
                            （`feedback/constants.ts` 的 `ISSUE_STATUS_META`，与 Issue 工作台同源）。
                            认不出的状态 ⇒ 回落「状态未知（以服务端为准）」，
                            **不**原样显示英文（`in_progress` / `resolved` 这类上屏就是开发者契约外泄）。 */}
                        远端：{ISSUE_STATUS_META[task.remoteStatus]?.label ?? '状态未知（以服务端为准）'}
                      </span>
                    ) : null}
                    {typeof task.progress === 'number' ? (
                      <span className="text-claude-textTertiary">
                        本机进度 {Math.max(0, Math.min(100, task.progress))}%
                      </span>
                    ) : null}
                    <span className="text-claude-textTertiary">· 进度只在这台电脑上</span>
                  </div>
                ) : null}

                {/* 进度条（运行时 / 托管有数值时） */}
                {typeof task.progress === 'number' && task.status === 'running' ? (
                  <div className="mt-2 h-1 bg-claude-surfaceInset rounded-full overflow-hidden">
                    <div
                      className="h-full bg-claude-accent transition-all"
                      style={{ width: `${Math.max(0, Math.min(100, task.progress))}%` }}
                    />
                  </div>
                ) : null}

                {/* ⭐ v1.0.35 / plan 134 —— 执行历史展开（共享组件）。 */}
                {isScheduled && historyTaskId === task.id ? (
                  <div className="mt-2 p-2 rounded-lg bg-claude-surfaceInset border border-claude-border">
                    <ExecutionHistoryPanel taskId={task.id} />
                  </div>
                ) : null}

                {/* ⭐ 2026-12-11 —— 承接单的执行历史（每次执行一个会话 ⇒ 可点进去看）。 */}
                {isManaged && historyTaskId === task.id ? (
                  <div className="mt-2 p-2 rounded-lg bg-claude-surfaceInset border border-claude-border">
                    <ManagedExecutionHistory publicNo={task.id} />
                  </div>
                ) : null}

                {/* ⭐ 2026-12-11 —— 承接单绑定项目（客户端工具：把找到的仓库路径绑上）。 */}
                {isManaged && bindTaskId === task.id ? (
                  <div className="mt-2 flex items-center gap-2 flex-wrap">
                    {projects && projects.length > 0 ? (
                      <select
                        value={projects.some(p => p.path === bindPath) ? bindPath : ''}
                        onChange={(e) => {
                          setBindPath(e.target.value);
                          setBindHint(null);
                        }}
                        data-testid={`task-bind-project-${task.id}`}
                        className="px-2 py-1 border border-claude-border rounded-lg text-[11px] bg-white text-claude-text"
                      >
                        <option value="">按名称选择本机项目…</option>
                        {projects.map(p => (
                          <option key={p.id} value={p.path}>
                            {p.name} — {p.path}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    <input
                      type="text"
                      value={bindPath}
                      onChange={(e) => setBindPath(e.target.value)}
                      placeholder="项目仓库的本地路径，例如 /Users/me/code/my-app"
                      data-testid={`task-bind-input-${task.id}`}
                      className="flex-1 min-w-[240px] px-2 py-1 border border-claude-border rounded-lg text-[11px] bg-white"
                    />
                    <button
                      type="button"
                      disabled={bindBusy}
                      onClick={() => void submitBind(task.id)}
                      data-testid={`task-bind-confirm-${task.id}`}
                      className="px-2 py-1 rounded-lg text-[11px] bg-claude-accent text-white disabled:opacity-50"
                    >
                      {bindBusy ? '绑定中…' : '绑定'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBindTaskId(null);
                        setBindPath('');
                        setBindError(null);
                        setBindHint(null);
                      }}
                      className="px-2 py-1 rounded-lg text-[11px] text-claude-textSecondary hover:bg-claude-surfaceInset"
                    >
                      取消
                    </button>
                    {bindError ? (
                      <span className="text-[11px] text-claude-error" data-testid={`task-bind-error-${task.id}`}>
                        {bindError}
                      </span>
                    ) : null}
                    {bindHint ? (
                      <span className="text-[11px] text-claude-textSecondary" data-testid={`task-bind-hint-${task.id}`}>
                        {bindHint}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {task.error ? (
                  <p className="text-[11px] text-claude-error mt-1 truncate" title={task.error}>
                    {task.error}
                  </p>
                ) : null}
                {showManagedDetail && task.sourceRef ? (
                  <p className="text-[10.5px] text-claude-textTertiary mt-1">
                    {task.sourceRef.publicNo} · 托管关系存在服务端（网站端与手机端看到的是同一份）
                  </p>
                ) : null}
              </div>

              {/* 操作区 */}
              <div className="flex items-center gap-1 shrink-0">
                {isScheduled ? (
                  <>
                    <button
                      type="button"
                      onClick={() => onTrigger(task)}
                      title="立即执行"
                      data-testid={`task-trigger-${task.id}`}
                      className="p-1 rounded hover:bg-claude-warning/10 text-claude-warning"
                    >
                      <BoltIcon className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggle(task)}
                      title={task.enabled === false ? '启用' : '暂停'}
                      data-testid={`task-toggle-${task.id}`}
                      className="p-1 rounded hover:bg-claude-surfaceInset"
                    >
                      {task.enabled === false ? (
                        <PlayIcon className="w-3.5 h-3.5 text-claude-accent" />
                      ) : (
                        <PauseIcon className="w-3.5 h-3.5 text-claude-textSecondary" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onEdit(task)}
                      title="编辑"
                      data-testid={`task-edit-${task.id}`}
                      className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
                        />
                      </svg>
                    </button>
                    {/* ⭐ v1.0.35 / plan 134 —— 执行历史入口。
                        旧实现：这段 UI 只在 `TaskList`（组织画布）里有，
                        任务中心主视图**一行都没有** ⇒ 用户看不到执行历史。 */}
                    <button
                      type="button"
                      onClick={() =>
                        setHistoryTaskId((cur) => (cur === task.id ? null : task.id))
                      }
                      title="执行历史"
                      data-testid={`task-history-${task.id}`}
                      className={`p-1 rounded transition-colors ${
                        historyTaskId === task.id
                          ? 'bg-claude-accent/10 text-claude-accent'
                          : 'hover:bg-claude-surfaceInset text-claude-textSecondary'
                      }`}
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                        />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(task)}
                      title="删除"
                      data-testid={`task-delete-${task.id}`}
                      className="p-1 rounded hover:bg-claude-error/10 text-claude-error"
                    >
                      <TrashIcon className="w-3.5 h-3.5" />
                    </button>
                  </>
                ) : null}
                {isManaged ? (
                  <>
                    {/* ⭐ 2026-12-11 —— 承接单也要能看执行历史（与定时任务同一个入口）。 */}
                    <button
                      type="button"
                      onClick={() =>
                        setHistoryTaskId((cur) => (cur === task.id ? null : task.id))
                      }
                      title="执行历史"
                      data-testid={`task-history-${task.id}`}
                      className={`p-1 rounded transition-colors ${
                        historyTaskId === task.id
                          ? 'bg-claude-accent/10 text-claude-accent'
                          : 'hover:bg-claude-surfaceInset text-claude-textSecondary'
                      }`}
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                        />
                      </svg>
                    </button>
                    {/* ⭐ 2026-12-11 —— 绑定项目（把找到的本地仓库路径绑到这条单上）。 */}
                    <button
                      type="button"
                      onClick={() => openBind(task)}
                      title="绑定项目（指定这条单在哪个本地仓库执行）"
                      data-testid={`task-bind-${task.id}`}
                      className="px-1.5 py-0.5 rounded text-[10.5px] text-claude-textSecondary hover:bg-claude-surfaceInset"
                    >
                      绑定项目
                    </button>
                    <span className="text-[10.5px] text-claude-textTertiary whitespace-nowrap">
                      到「发现 › 反馈」改托管
                    </span>
                  </>
                ) : null}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** 时间格式化（本地时区；解析失败就原样显示 —— 不抛）。 */
function formatTime(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return iso;
  return new Date(t).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default UnifiedTaskList;
