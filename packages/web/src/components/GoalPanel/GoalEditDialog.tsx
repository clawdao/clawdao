/**
 * v1.0.26 — Goal 编辑对话框（plan 29 §7.3 / Stage 3 S3-2）。
 *
 * 用户修改 objective（复用 `update_goal_objective` IPC 校验规则：
 * 非空、≤4000 字符）。预算修改沿用「新建 goal」语义 —— Rust 侧没有
 * 单独的预算更新命令（plan 29 §5.1 未定义），此处只读展示。
 *
 * @module components/GoalPanel/GoalEditDialog
 */

import React, { useEffect, useState } from 'react';
import { useAppDispatch } from '../../store/hooks';
import { createGoal, updateGoalObjective } from '../../store/slices/goalSlice';
import { goalService } from '../../services/goal/GoalService';
import type { SessionGoal } from '../../services/goal/types';
import { SEED_GOALS } from '../../services/goal/seedGoals';
import type { PlanItem } from '@clawdao/shared-types';
import { goalStatusLabel } from './format';

const OBJECTIVE_MAX_LEN = 4000;

interface Props {
  /** 传入已有 goal → 编辑模式；null → 新建模式 */
  goal: SessionGoal | null;
  open: boolean;
  onClose: () => void;
  /** 新建模式必填：目标归属的 session */
  sessionId?: string;
}

export const GoalEditDialog: React.FC<Props> = ({ goal, open, onClose, sessionId }) => {
  const dispatch = useAppDispatch();
  const [draft, setDraft] = useState(goal?.objective ?? '');
  const [budgetDraft, setBudgetDraft] = useState('');
  const [selectedPlan, setSelectedPlan] = useState<PlanItem[] | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(goal?.objective ?? '');
      setBudgetDraft('');
      setSelectedPlan(undefined);
      setError(null);
    }
  }, [open, goal?.objective]);

  if (!open) return null;
  const isCreate = goal == null;

  const trimmed = draft.trim();
  const budgetParsed = budgetDraft.trim() === '' ? undefined : Number(budgetDraft);
  const budgetValid =
    budgetParsed === undefined || (Number.isFinite(budgetParsed) && budgetParsed > 0);
  const canSave = isCreate
    ? trimmed.length > 0 &&
      trimmed.length <= OBJECTIVE_MAX_LEN &&
      budgetValid &&
      typeof sessionId === 'string' &&
      sessionId.length > 0
    : trimmed.length > 0 &&
      trimmed.length <= OBJECTIVE_MAX_LEN &&
      trimmed !== goal.objective;

  const handleSave = async () => {
    try {
      if (isCreate) {
        // v1.0.28 — 新建前先用 getGoal（Rust 权威）判断：已有未完成目标时
        // 复用 updateObjective（等价替换 objective），避免误报
        // "session already has an unfinished goal"（应用重启后 Redux 镜像为空，
        // 但 DB 可能残留 active goal）。
        const existing = await goalService.getGoal(sessionId!);
        if (existing && existing.status !== 'complete') {
          await dispatch(
            updateGoalObjective({ sessionId: sessionId!, payload: { objective: trimmed } }),
          ).unwrap();
        } else {
          await dispatch(
            createGoal({
              sessionId: sessionId!,
              payload: { objective: trimmed, tokenBudget: budgetParsed, planSteps: selectedPlan },
            }),
          ).unwrap();
        }
      } else {
        await dispatch(
          updateGoalObjective({ sessionId: goal.sessionId, payload: { objective: trimmed } }),
        ).unwrap();
      }
      onClose();
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={onClose}
    >
      <div
        className="w-[480px] max-w-[90vw] rounded-lg bg-claude-surface border border-claude-border shadow-lg p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-sm font-semibold text-claude-text mb-3">
          {isCreate ? '新建目标' : '编辑目标'}
        </h3>

        {isCreate && (
          <div className="mb-3">
            <div className="text-xs text-claude-textSecondary mb-1.5">从模板开始：</div>
            <div className="flex flex-wrap gap-1.5">
              {SEED_GOALS.map((seed) => (
                <button
                  key={seed.title}
                  onClick={() => {
                    setDraft(seed.objective);
                    setBudgetDraft(
                      seed.suggestedTokenBudget != null
                        ? String(seed.suggestedTokenBudget)
                        : '',
                    );
                    setSelectedPlan(seed.initialPlan);
                  }}
                  className="px-2 py-1 text-xs rounded-full border border-claude-border text-claude-textSecondary hover:border-claude-accent hover:text-claude-accent"
                >
                  {seed.title}
                </button>
              ))}
            </div>
          </div>
        )}

        <label className="block text-xs text-claude-textSecondary mb-1">目标描述</label>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={5}
          className="w-full rounded border border-claude-border bg-claude-bg px-2 py-1.5 text-sm text-claude-text focus:outline-none focus:border-claude-accent resize-y"
          autoFocus
        />
        <div className="flex justify-between text-[11px] text-claude-textTertiary mt-1">
          <span>
            状态：
            <span className="text-claude-textSecondary">
              {goal ? goalStatusLabel(goal.status) : '新建'}
            </span>
          </span>
          <span>
            {trimmed.length} / {OBJECTIVE_MAX_LEN}
          </span>
        </div>

        {isCreate && (
          <div className="mt-3">
            <label className="block text-xs text-claude-textSecondary mb-1">
              Token 预算（可选，留空表示不限）
            </label>
            <input
              value={budgetDraft}
              onChange={(e) => setBudgetDraft(e.target.value)}
              inputMode="numeric"
              placeholder="例如 10000"
              className="w-full rounded border border-claude-border bg-claude-bg px-2 py-1.5 text-sm text-claude-text focus:outline-none focus:border-claude-accent"
            />
            {!budgetValid && (
              <div className="mt-1 text-xs text-red-500">预算必须是正整数</div>
            )}
          </div>
        )}

        {error && <div className="mt-2 text-xs text-red-500">{error}</div>}

        <div className="flex justify-end gap-2 mt-4">
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-sm rounded border border-claude-border text-claude-textSecondary hover:bg-claude-border/50"
          >
            取消
          </button>
          <button
            onClick={() => void handleSave()}
            disabled={!canSave}
            className="px-3 py-1.5 text-sm rounded bg-claude-accent text-white disabled:opacity-40 hover:opacity-90"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
};
