/**
 * v1.0.26 — Session 内 Goal 进度条（plan 29 §Stage 3 S3-4）。
 *
 * 挂在 Session 头部下方的一行紧凑进度显示：状态 + token 消耗 + 用时。
 * 无 goal 时不渲染任何内容。
 *
 * @module components/SessionPanel/GoalProgress
 */

import React from 'react';
import { useAppSelector } from '../../store/hooks';
import { selectGoalBySession } from '../../store/slices/goalSlice';
import {
  budgetUsagePercent,
  formatDurationSeconds,
  goalStatusDotClass,
  goalStatusLabel,
} from '../GoalPanel/format';

interface Props {
  sessionId: string;
}

export const GoalProgress: React.FC<Props> = ({ sessionId }) => {
  const goal = useAppSelector((s) => selectGoalBySession(s, sessionId));
  if (!goal) return null;

  const percent = budgetUsagePercent(goal.tokensUsed, goal.tokenBudget);

  return (
    <div
      className="px-3 py-1.5 border-b border-claude-border bg-claude-surface/60 flex items-center gap-2 text-xs text-claude-textSecondary"
      title={goal.objective}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${goalStatusDotClass(goal.status)}`} />
      <span className="shrink-0">{goalStatusLabel(goal.status)}</span>
      <span className="truncate text-claude-textTertiary">{goal.objective}</span>
      {percent != null && (
        <span className="shrink-0 w-20 h-1 rounded-full bg-claude-border overflow-hidden">
          <span
            className={`block h-full rounded-full ${
              goal.status === 'budget_limited' ? 'bg-red-500' : 'bg-claude-accent'
            }`}
            style={{ width: `${percent}%` }}
          />
        </span>
      )}
      <span className="shrink-0 tabular-nums">
        {goal.tokensUsed.toLocaleString()}
        {goal.tokenBudget != null ? `/${goal.tokenBudget.toLocaleString()}` : ''} tok
      </span>
      <span className="shrink-0 text-claude-textTertiary">
        {formatDurationSeconds(goal.timeUsedSeconds)}
      </span>
    </div>
  );
};
