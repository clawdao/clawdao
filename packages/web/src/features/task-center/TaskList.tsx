/**
 * v2.10 调度任务列表组件
 * 增强版：添加立即执行、执行历史展开查看
 */
import React, { useState } from 'react';
import {
  ClockIcon, CheckCircleIcon, XCircleIcon,
  PlayIcon, PauseIcon, TrashIcon,
  ArrowPathIcon, BoltIcon,
  ChevronDownIcon, ChevronUpIcon,
} from '@heroicons/react/24/solid';
import type { ScheduledTask, TaskExecution } from './taskCenter.thunks';
// ⭐ v1.0.35 / plan 134 —— 执行历史**共享组件**（唯一实现）。
//   `formatDateTime` 也从共享组件取 ⇒ 全仓只有一份时间格式化口径（不漂移）。
import { ExecutionHistoryPanel, formatDateTime } from './components/ExecutionHistoryPanel';
// ⭐ 状态口径**复用** canonical 层（本文件**不再**自己写一份状态映射 —— 单一机制原则）。
import { CANONICAL_STATUS_LABEL, toCanonicalFromScheduled } from './unifiedTask';

interface TaskListProps {
  tasks: ScheduledTask[];
  onToggle: (task: ScheduledTask) => void;
  onEdit: (task: ScheduledTask) => void;
  onDelete: (task: ScheduledTask) => void;
  onTrigger: (task: ScheduledTask) => void;
  onViewHistory?: (task: ScheduledTask) => void;
  expandedHistories?: Record<string, TaskExecution[]>;
  onToggleHistory?: (taskId: string) => void;
}


/** 把 intervalSeconds 转成最易读的「值 + 单位」字符串 */
function formatIntervalSeconds(total: number): string {
  if (total >= 86400 && total % 86400 === 0) return `${total / 86400}天`;
  if (total >= 3600 && total % 3600 === 0) return `${total / 3600}小时`;
  if (total >= 60 && total % 60 === 0) return `${total / 60}分钟`;
  return `${total}秒`;
}

/** 把 onceAt 时间格式化为「今天 HH:mm」/「明天 HH:mm」/「MM-DD HH:mm」 */
function formatOnceAt(iso: string): string {
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() &&
                    d.getMonth() === now.getMonth() &&
                    d.getDate() === now.getDate();
    const tomorrow = new Date(now); tomorrow.setDate(tomorrow.getDate() + 1);
    const isTomorrow = d.getFullYear() === tomorrow.getFullYear() &&
                       d.getMonth() === tomorrow.getMonth() &&
                       d.getDate() === tomorrow.getDate();
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (sameDay) return `今天 ${hm}`;
    if (isTomorrow) return `明天 ${hm}`;
    return `${d.getMonth() + 1}-${d.getDate()} ${hm}`;
  } catch {
    return iso;
  }
}

function formatNextRun(task: ScheduledTask): string {
  if (!task.nextRun) return '—';
  const d = new Date(task.nextRun);
  const now = Date.now();
  const diff = d.getTime() - now;
  if (diff < 0) {
    // 区分"首跑未执行"和"已执行且下一次已到期"
    return task.runCount === 0 ? '待执行' : '已到期';
  }
  if (diff < 60000) return '即将执行';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}分钟后`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}小时后`;
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function TriggerIcon({ type }: { type: string }) {
  switch (type) {
    case 'interval': return <ArrowPathIcon className="w-3.5 h-3.5 text-blue-500" />;
    case 'cron': return <ClockIcon className="w-3.5 h-3.5 text-purple-500" />;
    default: return <ClockIcon className="w-3.5 h-3.5 text-gray-400" />;
  }
}

/**
 * 状态徽章。
 *
 * ⚠️⚠️ 2026-11-18 —— **去掉「进行中」这个谎报**（与 `unifiedTask.ts` 同一处修复）。
 *
 * 旧实现的兜底分支是「除 completed / failed / cancelled 外 ⇒ 蓝色『进行中』」，
 * 而 `scheduled_tasks.status` 建表即 `'active'`、之后**永不改变**
 * ⇒ 每个已启用的定时/循环任务都被标成「进行中」—— 可它压根没在跑。
 *
 * ⇒ 现在兜底走 canonical 层：已启用 + 有排期 ⇒ 「待触发」；其余 ⇒ 「待处理」。
 *   （终态 / 失败次数的既有展示保持不变。）
 */
function StatusBadge({ task }: { task: ScheduledTask }) {
  const { status, failCount } = task;
  if (status === 'completed') return (
    <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full bg-green-100 text-green-700">
      <CheckCircleIcon className="w-3 h-3" /> 完成
    </span>
  );
  if (status === 'failed' || failCount > 0) return (
    <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full bg-red-100 text-red-700">
      <XCircleIcon className="w-3 h-3" /> 失败 {failCount > 0 ? `×${failCount}` : ''}
    </span>
  );
  if (status === 'cancelled') return (
    <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500">
      已取消
    </span>
  );
  const canonical = toCanonicalFromScheduled(status, task.enabled, task.nextRun);
  return (
    <span className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full ${
      canonical === 'scheduled' ? 'bg-amber-100 text-amber-700' : 'bg-gray-100 text-gray-500'
    }`}>
      <ClockIcon className="w-3 h-3" /> {CANONICAL_STATUS_LABEL[canonical]}
    </span>
  );
}

export const TaskList: React.FC<TaskListProps> = ({
  tasks, onToggle, onEdit, onDelete, onTrigger,
  expandedHistories, onToggleHistory,
}) => {
  return (
    <ul className="divide-y divide-claude-border">
      {tasks.map((task) => {
        const isExpanded = expandedHistories?.[task.id] !== undefined;
        return (
          <li key={task.id} className="px-4 py-3 hover:bg-claude-surfaceInset/50 transition-colors">
            {/* 行首：图标 + 名称 + 状态 */}
            <div className="flex items-start gap-2">
              <div className="mt-0.5">
                <TriggerIcon type={task.triggerType} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-claude-text truncate">{task.name}</span>
                  <StatusBadge task={task} />
                </div>
                {/* 内容预览 */}
                <p className="text-[11px] text-claude-textSecondary mt-0.5 truncate">
                  {task.content.slice(0, 60)}{task.content.length > 60 ? '...' : ''}
                </p>
              </div>
            </div>

            {/* 行尾：下次执行 + 操作按钮 */}
            <div className="flex items-center gap-2 mt-2 ml-5 flex-wrap">
              {task.triggerType === 'cron' && task.triggerConfig.cronExpression && (
                <span className="text-[10px] text-claude-textSecondary font-mono">
                  ⏱ {task.triggerConfig.cronExpression}
                </span>
              )}
              {task.triggerType === 'interval' && task.triggerConfig.intervalSeconds && (
                <span className="text-[10px] text-claude-textSecondary">
                  ⏱ 每 {formatIntervalSeconds(task.triggerConfig.intervalSeconds)}
                </span>
              )}
              {task.triggerType === 'once' && task.triggerConfig.onceAt && (
                <span className="text-[10px] text-claude-textSecondary">
                  🕐 {formatOnceAt(task.triggerConfig.onceAt)}
                </span>
              )}
              <span className="text-[10px] text-claude-textSecondary flex items-center gap-1">
                <ClockIcon className="w-3 h-3" />
                {task.nextRun ? formatNextRun(task) : '—'}
              </span>
              {task.runCount > 0 && (
                <span className="text-[10px] text-claude-textSecondary">
                  已执行 {task.runCount} 次
                </span>
              )}
              <div className="ml-auto flex items-center gap-1">
                {/* 立即执行 */}
                <button
                  onClick={() => onTrigger(task)}
                  title="立即执行"
                  className="p-1 rounded hover:bg-amber-50 transition-colors text-amber-500"
                >
                  <BoltIcon className="w-3.5 h-3.5" />
                </button>
                {/* 启用/禁用（暂停） */}
                <button
                  onClick={() => onToggle(task)}
                  title={task.enabled ? '暂停' : '启用'}
                  className="p-1 rounded hover:bg-claude-surfaceInset transition-colors"
                >
                  {task.enabled ? (
                    <PauseIcon className="w-3.5 h-3.5 text-claude-textSecondary" />
                  ) : (
                    <PlayIcon className="w-3.5 h-3.5 text-green-500" />
                  )}
                </button>
                {/* 执行历史 */}
                <button
                  onClick={() => onToggleHistory?.(task.id)}
                  title="执行历史"
                  className={`p-1 rounded transition-colors ${
                    isExpanded ? 'bg-claude-accent/10 text-claude-accent' : 'hover:bg-claude-surfaceInset text-claude-textSecondary'
                  }`}
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </button>
                {/* 编辑 */}
                <button
                  onClick={() => onEdit(task)}
                  title="编辑"
                  className="p-1 rounded hover:bg-claude-surfaceInset transition-colors text-claude-textSecondary"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                  </svg>
                </button>
                {/* 删除 */}
                <button
                  onClick={() => onDelete(task)}
                  title="删除"
                  className="p-1 rounded hover:bg-red-50 transition-colors text-red-400"
                >
                  <TrashIcon className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* 优先级 + 触发模式标签 */}
            <div className="flex items-center gap-1.5 mt-1.5 ml-5">
              <span className={`text-[10px] px-1.5 py-0.5 rounded ${
                task.priority === 'high' ? 'bg-red-50 text-red-500' :
                task.priority === 'low' ? 'bg-gray-100 text-gray-500' :
                'bg-blue-50 text-blue-500'
              }`}>
                {task.priority === 'high' ? '🔴高' : task.priority === 'low' ? '🟡低' : '🔵普通'}
              </span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary">
                {task.triggerType === 'once' ? '一次性' : task.triggerType === 'interval' ? '间隔执行' : `Cron: ${task.triggerConfig.cronExpression ?? ''}`}
              </span>
            </div>

            {/* 执行历史展开 —— ⭐ v1.0.35 / plan 134：
                抽成**共享组件** `ExecutionHistoryPanel`（任务中心主视图 `UnifiedTaskList`
                也用它）⇒ 一处实现、两处可见，不会出现两份各写各的。 */}
            {isExpanded && (
              <div className="mt-2 ml-5 p-2 rounded-lg bg-gray-50 border border-claude-border">
                <ExecutionHistoryPanel
                  taskId={task.id}
                  executions={expandedHistories?.[task.id] ?? []}
                />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
};
