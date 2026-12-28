/**
 * v1.0.26 — 编排看板展示工具（plan 31 §8 / Stage E）。
 *
 * 纯函数，可单测：状态文案 / 状态点样式 / 进度计算 / 耗时格式化。
 *
 * @module components/OrchestrationPanel/format
 */

import type {
  OrchestrationSubStrategy,
  StrategyStatus,
  SubStrategyStatus,
} from '@clawdao/shared-types';

export function strategyStatusLabel(status: StrategyStatus): string {
  switch (status) {
    case 'pending':
      return '待执行';
    case 'running':
      return '执行中';
    case 'completed':
      return '已完成';
    case 'failed':
      return '失败';
    case 'awaiting_ceo':
      return '待审批';
    case 'cancelled':
      return '已取消';
  }
}

export function strategyStatusDotClass(status: StrategyStatus): string {
  switch (status) {
    case 'running':
      return 'bg-blue-500';
    case 'completed':
      return 'bg-green-500';
    case 'failed':
      return 'bg-red-500';
    case 'awaiting_ceo':
      return 'bg-amber-500';
    case 'cancelled':
      return 'bg-gray-400';
    default:
      return 'bg-claude-textTertiary';
  }
}

export function subStatusLabel(status: SubStrategyStatus): string {
  switch (status) {
    case 'pending':
      return '待执行';
    case 'running':
      return '执行中';
    case 'completed':
      return '已完成';
    case 'failed':
      return '失败';
    case 'skipped':
      return '已跳过';
    case 'retrying':
      return '重试中';
    case 'awaiting_ceo':
      return '待介入';
  }
}

/** 子任务状态符号（plan 31 §8.1：○ 待执行 ◉ 执行中 ✔ 完成 ✖ 失败） */
export function subStatusIcon(status: SubStrategyStatus): string {
  switch (status) {
    case 'completed':
      return '✔';
    case 'running':
      return '◉';
    case 'retrying':
      return '◉';
    case 'failed':
      return '✖';
    case 'skipped':
      return '⤼';
    case 'awaiting_ceo':
      return '⚑';
    default:
      return '○';
  }
}

export function subStatusTextClass(status: SubStrategyStatus): string {
  switch (status) {
    case 'completed':
      return 'text-green-600';
    case 'running':
    case 'retrying':
      return 'text-blue-600';
    case 'failed':
      return 'text-red-600';
    case 'awaiting_ceo':
      return 'text-amber-600';
    default:
      return 'text-claude-textSecondary';
  }
}

export interface StrategyProgress {
  completed: number;
  total: number;
  /** 0~100 */
  percent: number;
}

/** 策略进度：completed + skipped 都算「已走完」的步骤。 */
export function strategyProgress(subs: OrchestrationSubStrategy[]): StrategyProgress {
  const total = subs.length;
  const completed = subs.filter((s) => s.status === 'completed' || s.status === 'skipped').length;
  return {
    completed,
    total,
    percent: total === 0 ? 0 : Math.round((completed / total) * 100),
  };
}

export function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}秒`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}分${seconds % 60}秒`;
}

/** 子任务耗时（未开始返回 null）。 */
export function subDurationMs(sub: OrchestrationSubStrategy): number | null {
  if (sub.startedAt == null) return null;
  const end = sub.completedAt ?? Date.now();
  return Math.max(0, end - sub.startedAt);
}
