/**
 * v1.0.33 / fix-32 W3 — 目标状态的**纯函数**层（文案 / 颜色 / 可用动作 / 用量）。
 *
 * ⭐ 为什么单独成模块：老板页的 `GoalPill` 与会话页的
 * `ActiveGoalStatusLine`（`components/SessionPanel/index.tsx` 内联）都要
 * 同一套口径 ⇒ 放一处 ⇒ **不可能出现「两个界面对同一状态说法不同」**。
 *
 * ⭐ 本模块**零 React、零 store** ⇒ 可单测。
 *
 * @module services/goal/goalStatus
 */

import type { SessionGoal, SessionGoalStatus } from './types';

/** 状态 → 中文标签。 */
export function goalStatusLabel(status: SessionGoalStatus): string {
  switch (status) {
    case 'active':
      return '进行中';
    case 'paused':
      return '已暂停';
    case 'blocked':
      return '已阻塞';
    case 'usage_limited':
      return '用量受限';
    case 'budget_limited':
      return '预算受限';
    case 'complete':
      return '已完成';
    default:
      return status;
  }
}

/** 状态 → 徽标配色（Tailwind 类名）。 */
export function goalStatusClass(status: SessionGoalStatus): string {
  switch (status) {
    case 'active':
      return 'bg-claude-accent/15 text-claude-accent';
    case 'paused':
      return 'bg-yellow-500/15 text-yellow-700';
    case 'blocked':
      return 'bg-red-500/15 text-red-700';
    case 'usage_limited':
    case 'budget_limited':
      return 'bg-orange-500/15 text-orange-700';
    case 'complete':
      return 'bg-green-500/15 text-green-700';
    default:
      return 'bg-claude-border text-claude-text';
  }
}

/** 可否暂停（进行中 / 被阻塞 / 受限）。 */
export function canPauseGoal(status: SessionGoalStatus): boolean {
  return ['active', 'blocked', 'usage_limited', 'budget_limited'].includes(status);
}

/** 可否恢复（已暂停）。 */
export function canResumeGoal(status: SessionGoalStatus): boolean {
  return status === 'paused';
}

/** 可否标记完成（除已完成外都可）。 */
export function canCompleteGoal(status: SessionGoalStatus): boolean {
  return ['active', 'paused', 'blocked', 'usage_limited', 'budget_limited'].includes(status);
}

/** 千/百万级缩写（与 token 药丸同一口径）。 */
export function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/**
 * 目标用量摘要；无预算时返回 null（**不显示 0** ⇒ 「没有」与「零」是两件事）。
 */
export function formatGoalUsage(goal: SessionGoal): string | null {
  if (goal.tokenBudget && goal.tokenBudget > 0) {
    return `${formatCompactTokens(goal.tokensUsed ?? 0)} / ${formatCompactTokens(goal.tokenBudget)} tokens`;
  }
  if (goal.timeUsedSeconds && goal.timeUsedSeconds > 0) {
    const mins = Math.round(goal.timeUsedSeconds / 60);
    return `已用 ${mins} 分钟`;
  }
  return null;
}
