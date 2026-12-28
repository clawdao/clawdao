/**
 * v1.0.26 — BossPage「目标」管理 tab（plan 29 §Stage 3 S3-5）。
 *
 * 全量列出各 session 的持续目标（挂载时 fetchAllGoals 同步 Redux 镜像），
 * 每个 session 一张 GoalPanel；底部提供「为会话新建目标」入口。
 *
 * @module components/BossPage/GoalManagerTab
 */

import React, { useEffect, useMemo, useState } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { fetchAllGoals } from '../../store/slices/goalSlice';
import type { GoalState } from '../../store/slices/goalSlice';
import { GoalEditDialog, GoalPanel } from '../GoalPanel';

export const GoalManagerTab: React.FC = () => {
  const dispatch = useAppDispatch();
  // RootState 是宽松的 {[key: string]: any}，这里显式收窄到 GoalState
  const goals = useAppSelector((s) => (s.goal as GoalState).bySession);
  const sessions = useAppSelector((s) => s.session.sessions);
  const [creatingFor, setCreatingFor] = useState<string | null>(null);

  useEffect(() => {
    void dispatch(fetchAllGoals());
  }, [dispatch]);

  const goalList = useMemo(
    () => Object.values(goals).sort((a, b) => b.updatedAt - a.updatedAt),
    [goals],
  );

  // 新建目标的候选会话：还没有 goal 的 session
  const candidates = useMemo(
    () => sessions.filter((s) => !goals[s.id]),
    [sessions, goals],
  );

  return (
    <div className="p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-claude-text">持续目标</h2>
        <button
          onClick={() => void dispatch(fetchAllGoals())}
          className="px-2.5 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-border/50"
        >
          刷新
        </button>
      </div>

      {goalList.length === 0 && (
        <div className="rounded-lg border border-dashed border-claude-border p-6 text-center text-sm text-claude-textSecondary">
          还没有任何持续目标。
        </div>
      )}

      {goalList.map((goal) => (
        <div key={goal.sessionId}>
          <div className="mb-1 text-[11px] text-claude-textTertiary font-mono">
            session: {goal.sessionId.slice(0, 12)}
          </div>
          <GoalPanel goal={goal} />
        </div>
      ))}

      {candidates.length > 0 && (
        <div className="rounded-lg border border-claude-border bg-claude-surface p-4">
          <h3 className="text-xs font-semibold text-claude-textSecondary mb-2">
            为会话新建目标
          </h3>
          <div className="flex gap-2">
            <select
              value={creatingFor ?? ''}
              onChange={(e) => setCreatingFor(e.target.value || null)}
              className="flex-1 min-w-0 rounded border border-claude-border bg-claude-bg px-2 py-1.5 text-sm text-claude-text"
            >
              <option value="">选择会话…</option>
              {candidates.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title || s.id}
                </option>
              ))}
            </select>
          </div>
          <GoalEditDialog
            goal={null}
            sessionId={creatingFor ?? undefined}
            open={creatingFor != null}
            onClose={() => setCreatingFor(null)}
          />
        </div>
      )}
    </div>
  );
};
