/**
 * v1.0.33 / fix-32 W3 — GoalPill（老板页的「目标」胶囊）。
 *
 * ## 为什么需要它
 *
 * 2026-10-25 用户实测反馈：「这是一个**目标**任务，但是**没有看到目标胶囊**」。
 *
 * ⭐ 取证结论（git 全历史 + 现状普查）：
 * - 目标 UI（`ActiveGoalStatusLine` / `GoalProgress` / `GoalIndicator`）
 *   **全部只挂在「会话」页的 SessionPanel**；
 * - **老板页（CEO chat）从来没有过任何目标展示** —— 输入框上方只有
 *   计划条 / token 药丸 / 体积药丸 / 产物药丸四颗；
 * - 老板页唯一的目标入口藏在「+更多」popover 里的一条普通菜单项
 *   （`ChatInputActions.tsx` 的注释里明写了「CEO 视角没有 ActiveGoalStatusLine」）；
 * - `BossPage` 的「目标」tab 是**从未挂载的死代码**。
 *
 * ⇒ 本组件补上老板页这一块，且**沿用同一行的药丸视觉**（与 PlanStrip 同款），
 * 不引入第二种形态。
 *
 * ## 状态与动作的取值
 *
 * 状态文案 / 颜色 / 可用动作来自 `services/goal/goalStatus.ts`（纯函数），
 * 与会话页的 `ActiveGoalStatusLine` **同源** ⇒ 两处不会出现两套口径。
 *
 * @module components/chat/GoalPill
 */

// ⭐ v1.0.35 / plan 131 —— 确认弹窗（桌面端 `window.confirm` 不弹面板 ⇒ 统一走这一条）。
import { safeConfirm } from '../../services/confirmService';
import React, { useRef, useState } from 'react';
import { ChevronDownIcon, ChevronUpIcon, FlagIcon } from '@heroicons/react/24/outline';
import { useDispatch, useSelector } from 'react-redux';
import {
  clearGoal,
  pauseGoal,
  resumeGoal,
  updateGoalStatus,
} from '../../store/slices/goalSlice';
import type { AppDispatch } from '../../store';
import {
  canCompleteGoal,
  canPauseGoal,
  canResumeGoal,
  formatGoalUsage,
  goalStatusClass,
  goalStatusLabel,
} from '../../services/goal/goalStatus';
import { InputAnchorPopover } from '../common/InputAnchorPopover';

export interface GoalPillProps {
  /**
   * 目标在 `goalSlice.bySession` 里的 key。
   *
   * ⭐ 老板页目前用**单体** key（`CEO_SESSION_KEY`）—— 详见
   * `stage/components/ceo-chat.tsx` 的注释（所有 CEO 会话共用一个目标槽）。
   */
  sessionKey: string | null;
  /** 「编辑目标」回调（老板页 = 进目标模式）。不给就不渲染该动作。 */
  onEdit?: () => void;
}

/**
 * 「目标」药丸 —— 无目标时**不渲染**（与 PlanStrip 一致：没有就不占位）。
 */
export const GoalPill: React.FC<GoalPillProps> = ({ sessionKey, onEdit }) => {
  const dispatch = useDispatch<AppDispatch>();
  const goal = useSelector((s: any) =>
    sessionKey ? s.goal?.bySession?.[sessionKey] ?? null : null,
  );
  const [expanded, setExpanded] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);

  if (!sessionKey || !goal) return null;

  const status = goal.status;
  const usage = formatGoalUsage(goal);

  const handlePause = () => {
    void dispatch(pauseGoal({ sessionId: sessionKey }));
    setExpanded(false);
  };
  const handleResume = () => {
    void dispatch(resumeGoal({ sessionId: sessionKey }));
    setExpanded(false);
  };
  const handleComplete = () => {
    if (!goal.goalId) return;
    void dispatch(
      updateGoalStatus({
        sessionId: sessionKey,
        payload: { status: 'complete', expectedGoalId: goal.goalId },
      }),
    );
    setExpanded(false);
  };
  const handleClear = async () => {
    const ok = await safeConfirm(
      `确定要清除目标「${goal.objective}」？\n清除后会话将不再绑定此目标。`,
      { title: '清除目标', kind: 'warning' },
    );
    if (!ok) {
      setExpanded(false);
      return;
    }
    void dispatch(clearGoal({ sessionId: sessionKey }));
    setExpanded(false);
  };

  return (
    <>
      <div className="flex justify-center select-none">
        <button
          ref={btnRef}
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className={
            'inline-flex items-center gap-1.5 rounded-full border bg-claude-surfaceInset/80 shadow-sm px-2.5 py-1 text-xs text-claude-text transition-all hover:shadow ' +
            (expanded ? 'border-claude-accent/50' : 'border-claude-border')
          }
          aria-expanded={expanded}
          title={expanded ? '收起目标' : '展开目标'}
          data-testid="goal-pill"
        >
          <FlagIcon className="w-3.5 h-3.5 shrink-0 text-claude-accent" />
          <span className="font-medium whitespace-nowrap">目标</span>
          <span className="text-claude-textSecondary truncate max-w-[180px]">
            {goal.objective}
          </span>
          <span
            className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${goalStatusClass(status)}`}
          >
            {goalStatusLabel(status)}
          </span>
          {expanded ? (
            <ChevronUpIcon className="w-3.5 h-3.5 shrink-0 text-claude-textTertiary" />
          ) : (
            <ChevronDownIcon className="w-3.5 h-3.5 shrink-0 text-claude-textTertiary" />
          )}
        </button>
      </div>

      <InputAnchorPopover
        open={expanded}
        onDismiss={() => setExpanded(false)}
        ariaLabel="目标"
        anchor={btnRef.current}
        width={360}
        layer="inline"
        heightCap={typeof window !== 'undefined' ? Math.floor(window.innerHeight * 0.45) : 320}
      >
        <div className="px-3 py-2.5">
          <div
            className="flex items-baseline justify-between gap-3 pb-1.5 pop-rule"
            style={{ borderBottomWidth: 1, borderBottomStyle: 'solid' }}
          >
            <span className="pop-text text-xs font-semibold">当前目标</span>
            <span className="pop-faint text-[10px] tabular-nums">
              <span className={`px-1.5 py-0.5 rounded ${goalStatusClass(status)}`}>
                {goalStatusLabel(status)}
              </span>
            </span>
          </div>

          <p className="mt-2 text-xs text-claude-text whitespace-pre-wrap break-words">
            {goal.objective}
          </p>

          {usage && (
            <p className="mt-1.5 text-[10.5px] font-mono tabular-nums text-claude-textTertiary">
              {usage}
            </p>
          )}

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {onEdit && (
              <button
                type="button"
                onClick={() => {
                  setExpanded(false);
                  onEdit();
                }}
                data-testid="goal-pill-edit"
                className="text-[11px] h-7 px-2.5 rounded-md border border-claude-border text-claude-textSecondary hover:bg-claude-border/50 transition-colors"
                title="编辑目标（在输入框里改）"
              >
                ✎ 编辑
              </button>
            )}
            {canPauseGoal(status) && (
              <button
                type="button"
                onClick={handlePause}
                data-testid="goal-pill-pause"
                className="text-[11px] h-7 px-2.5 rounded-md border border-claude-border text-claude-textSecondary hover:bg-claude-border/50 transition-colors"
                title="暂停目标（不再自动延续）"
              >
                ⏸ 暂停
              </button>
            )}
            {canResumeGoal(status) && (
              <button
                type="button"
                onClick={handleResume}
                data-testid="goal-pill-resume"
                className="text-[11px] h-7 px-2.5 rounded-md border border-claude-border text-claude-textSecondary hover:bg-claude-border/50 transition-colors"
                title="恢复目标"
              >
                ▶ 恢复
              </button>
            )}
            {canCompleteGoal(status) && (
              <button
                type="button"
                onClick={handleComplete}
                data-testid="goal-pill-complete"
                className="text-[11px] h-7 px-2.5 rounded-md border border-claude-border text-claude-textSecondary hover:bg-claude-border/50 transition-colors"
                title="标记完成"
              >
                ✓ 完成
              </button>
            )}
            <button
              type="button"
              onClick={() => { void handleClear(); }}
              data-testid="goal-pill-clear"
              className="text-[11px] h-7 px-2.5 rounded-md border border-red-500/40 text-red-600 hover:bg-red-500/10 transition-colors ml-auto"
              title="清除目标（清除后会话将不再绑定）"
            >
              清除
            </button>
          </div>
        </div>
      </InputAnchorPopover>
    </>
  );
};
