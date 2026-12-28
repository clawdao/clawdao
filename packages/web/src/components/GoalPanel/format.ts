/**
 * v1.0.26 — GoalPanel 展示辅助（纯函数，可测）。
 *
 * @module components/GoalPanel/format
 */

import type { SessionGoalStatus } from '../../services/goal/types';

/** 状态 → 中文标签 */
export function goalStatusLabel(status: SessionGoalStatus): string {
  switch (status) {
    case 'active':
      return '进行中';
    case 'paused':
      return '已暂停';
    case 'blocked':
      return '受阻';
    case 'usage_limited':
      return '额度受限';
    case 'budget_limited':
      return '预算耗尽';
    case 'complete':
      return '已完成';
  }
}

/** 状态 → 指示灯颜色类名（Tailwind） */
export function goalStatusDotClass(status: SessionGoalStatus): string {
  switch (status) {
    case 'active':
      return 'bg-emerald-500';
    case 'paused':
      return 'bg-amber-500';
    case 'blocked':
    case 'usage_limited':
    case 'budget_limited':
      return 'bg-red-500';
    case 'complete':
      return 'bg-claude-accent';
  }
}

/** 秒 → 「X 小时 Y 分钟」紧凑格式 */
export function formatDurationSeconds(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`;
  if (minutes > 0) return `${minutes} 分 ${seconds} 秒`;
  return `${seconds} 秒`;
}

/** token 预算使用百分比（0-100）；无预算返回 null */
export function budgetUsagePercent(tokensUsed: number, tokenBudget: number | null): number | null {
  if (tokenBudget == null || tokenBudget <= 0) return null;
  return Math.min(100, Math.round((tokensUsed / tokenBudget) * 100));
}
