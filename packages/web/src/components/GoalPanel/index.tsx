/**
 * v1.0.26 — GoalPanel（plan 29 §7.1 / Stage 3 S3-1）。
 *
 * 单 session 的目标管理面板：状态、objective、token/时间消耗、
 * 操作（编辑 / 暂停-恢复 / 暂停延续 / 取消目标）。
 *
 * @module components/GoalPanel
 */

import React, { useEffect, useState } from 'react';
import { useAppDispatch } from '../../store/hooks';
import {
  clearGoal,
  fetchGoal,
  pauseGoal,
  resumeGoal,
} from '../../store/slices/goalSlice';
import { goalService } from '../../services/goal/GoalService';
import type { SessionGoal } from '../../services/goal/types';
import {
  budgetUsagePercent,
  formatDurationSeconds,
  goalStatusDotClass,
  goalStatusLabel,
} from './format';
import { GoalEditDialog } from './GoalEditDialog';

export { GoalEditDialog } from './GoalEditDialog';
export { GoalIndicator } from './GoalIndicator';

interface Props {
  goal: SessionGoal;
}

export const GoalPanel: React.FC<Props> = ({ goal }) => {
  const dispatch = useAppDispatch();
  const [editing, setEditing] = useState(false);
  const [deferred, setDeferred] = useState<boolean | null>(null);

  // 挂载时探测 deferral 状态（操作后本地翻转）。
  useEffect(() => {
    let cancelled = false;
    goalService
      .hasDeferral(goal.sessionId)
      .then((v) => {
        if (!cancelled) setDeferred(v);
      })
      .catch(() => {
        if (!cancelled) setDeferred(false);
      });
    return () => {
      cancelled = true;
    };
  }, [goal.sessionId]);

  const percent = budgetUsagePercent(goal.tokensUsed, goal.tokenBudget);
  const isActive = goal.status === 'active';
  const isComplete = goal.status === 'complete';

  const handleTogglePause = () => {
    if (isActive) {
      void dispatch(pauseGoal({ sessionId: goal.sessionId }));
    } else {
      void dispatch(resumeGoal({ sessionId: goal.sessionId }));
    }
  };

  const handleToggleDeferral = async () => {
    if (deferred) {
      await goalService.clearDeferral(goal.sessionId);
      setDeferred(false);
    } else {
      await goalService.setDeferral(goal.sessionId);
      setDeferred(true);
    }
  };

  const handleClear = async () => {
    await dispatch(clearGoal({ sessionId: goal.sessionId }));
  };

  return (
    <div className="rounded-lg border border-claude-border bg-claude-surface p-4">
      <div className="flex items-center gap-2">
        <span className={`w-2 h-2 rounded-full ${goalStatusDotClass(goal.status)}`} />
        <span className="text-sm font-medium text-claude-text">
          {goalStatusLabel(goal.status)}
        </span>
        <span className="ml-auto text-[11px] text-claude-textTertiary font-mono">
          {goal.goalId.slice(0, 8)}
        </span>
      </div>

      <p className="mt-2 text-sm text-claude-text whitespace-pre-wrap break-words">
        {goal.objective}
      </p>

      <div className="mt-3">
        <div className="flex justify-between text-xs text-claude-textSecondary">
          <span>Token 消耗</span>
          <span>
            {goal.tokensUsed.toLocaleString()}
            {goal.tokenBudget != null ? ` / ${goal.tokenBudget.toLocaleString()}` : '（不限）'}
          </span>
        </div>
        {percent != null && (
          <div className="mt-1 h-1.5 rounded-full bg-claude-border overflow-hidden">
            <div
              className={`h-full rounded-full ${
                goal.status === 'budget_limited' ? 'bg-red-500' : 'bg-claude-accent'
              }`}
              style={{ width: `${percent}%` }}
            />
          </div>
        )}
        {goal.status === 'budget_limited' && (
          <div className="mt-1 text-xs text-red-500">
            预算已耗尽，目标自动进入 budget_limited；恢复请提高预算后重建目标。
          </div>
        )}
        <div className="mt-1 text-xs text-claude-textSecondary">
          用时：{formatDurationSeconds(goal.timeUsedSeconds)}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          onClick={() => setEditing(true)}
          className="px-2.5 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-border/50"
        >
          编辑目标
        </button>
        {!isComplete && (
          <button
            onClick={handleTogglePause}
            className="px-2.5 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-border/50"
          >
            {isActive ? '暂停' : '恢复'}
          </button>
        )}
        {isActive && (
          <button
            onClick={() => void handleToggleDeferral()}
            className="px-2.5 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-border/50"
          >
            {deferred ? '恢复自动延续' : '暂停自动延续'}
          </button>
        )}
        <button
          onClick={() => void handleClear()}
          className="px-2.5 py-1 text-xs rounded border border-red-300 text-red-500 hover:bg-red-50"
        >
          取消目标
        </button>
      </div>

      <GoalEditDialog goal={goal} open={editing} onClose={() => setEditing(false)} />
    </div>
  );
};

/** 无 goal 会话的空状态 + 新建入口。 */
export const GoalEmptyPanel: React.FC<{ sessionId: string; onCreated?: () => void }> = ({
  sessionId,
  onCreated,
}) => {
  const dispatch = useAppDispatch();
  const [creating, setCreating] = useState(false);
  return (
    <div className="rounded-lg border border-dashed border-claude-border p-6 text-center">
      <p className="text-sm text-claude-textSecondary">该会话还没有持续目标。</p>
      <button
        onClick={() => setCreating(true)}
        className="mt-3 px-3 py-1.5 text-sm rounded bg-claude-accent text-white hover:opacity-90"
      >
        新建目标
      </button>
      <GoalEditDialog
        goal={null}
        sessionId={sessionId}
        open={creating}
        onClose={() => {
          setCreating(false);
          void dispatch(fetchGoal({ sessionId }));
          onCreated?.();
        }}
      />
    </div>
  );
};
