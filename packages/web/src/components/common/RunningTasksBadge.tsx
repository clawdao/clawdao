/**
 * `components/common/RunningTasksBadge.tsx` —— ⭐ v1.0.39 / plan 195：
 * 「运行中任务」徽标（动效 spinner + 计数），应用分组头 / 会话行共用。
 *
 * 用户批注（2026-12-13）：
 *   · 批注 2 —— 应用分组标题汇总显示该应用下运行中的任务数；
 *   · 批注 3 —— 运行中的会话条目用动效 icon 替代静态红色数字徽标。
 *
 * ⚠️ 本组件**只负责呈现**；计数口径（registry 在跑会话 + 在途派工按单数）
 *   的真值在 `SessionPanel/runningIndex.ts` 与 `dispatch.slice`，
 *   不在这里另造判据（单一机制）。
 *
 * 形态对齐 `PendingQuestionBadge` 的 compact 档：行内已经很挤，
 * 文案走 `title`，视觉上只留 spinner + 数字。
 */
import React from 'react';
import { RunningSpinner } from './RunningSpinner';

export interface RunningTasksBadgeProps {
  /** 运行中任务数（`0` ⇒ 不渲染）。 */
  count: number;
  /** hover 说明（默认 `${count} 个任务运行中`）。 */
  title?: string;
  /** 测试锚点。 */
  testId?: string;
}

export const RunningTasksBadge: React.FC<RunningTasksBadgeProps> = ({ count, title, testId }) => {
  if (!count || count <= 0) return null;
  const hint = title ?? `${count} 个任务运行中`;
  return (
    <span
      className="inline-flex items-center gap-0.5 shrink-0"
      title={hint}
      data-testid={testId}
    >
      <RunningSpinner />
      <span className="text-[9px] font-bold text-blue-500 leading-none">
        {count > 9 ? '9+' : count}
      </span>
    </span>
  );
};

export default RunningTasksBadge;