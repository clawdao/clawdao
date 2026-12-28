/**
 * v1.0.26 — Goal 状态指示器（plan 29 §7.2 / Stage 3 S3-3）。
 *
 * 在 Sidebar session 行内显示的小圆点 + 标签，标识该 session 有 goal。
 * 数据源是 Redux goal slice 镜像（`bySession`），由 fetchAllGoals 填充。
 *
 * @module components/GoalPanel/GoalIndicator
 */

import React from 'react';
import { useAppSelector } from '../../store/hooks';
import { selectGoalBySession } from '../../store/slices/goalSlice';
import { goalStatusDotClass, goalStatusLabel } from './format';

interface Props {
  sessionId: string;
}

export const GoalIndicator: React.FC<Props> = ({ sessionId }) => {
  const goal = useAppSelector((s) => selectGoalBySession(s, sessionId));
  if (!goal) return null;
  return (
    <span
      className="inline-flex items-center gap-1 shrink-0"
      title={`目标：${goal.objective}（${goalStatusLabel(goal.status)}）`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${goalStatusDotClass(goal.status)}`} />
      <span className="text-[10px] text-claude-textTertiary">
        {goalStatusLabel(goal.status)}
      </span>
    </span>
  );
};
