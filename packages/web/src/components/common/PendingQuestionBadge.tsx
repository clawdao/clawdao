/**
 * `components/common/PendingQuestionBadge.tsx` —— ⭐ v1.0.37 / plan 147：
 * 「有问题需要回答」的**三级提示**徽标（员工 Tab / 应用分组 / 会话标题共用）。
 *
 * ## 为什么要一个共用组件
 *
 * 三级提示是**同一件事的三个投影**（同一份待答清单）⇒ 文案、配色、计数口径
 * 必须**逐字一致**，否则用户会以为它们指的是不同的东西
 * ⇒ 收成一个组件（coding-standards §10：同一机制只有一份实现）。
 *
 * ## 两种形态
 *
 * · `labeled`（默认）—— **带文案**的胶囊：用在员工 Tab（那一级需要
 *   一眼看出「有问题」而不是「有个数字」）；
 * · `compact` —— **只带数字**的红点：用在应用分组 / 会话标题
 *   （这两行已经很挤，文案走 `title` / `aria-label`）。
 *
 * @module components/common/PendingQuestionBadge
 */

import React from 'react';

/** ⭐ 文案**唯一真值**（三级提示共用；改动请连测试一起改）。 */
export const PENDING_QUESTION_LABEL = '有问题需要回答';

export interface PendingQuestionBadgeProps {
  /** 待答条数（`0` ⇒ 不渲染）。 */
  count: number;
  /** 紧凑形态（只显示数字；文案在 title / aria-label 里）。 */
  compact?: boolean;
  /** 测试锚点。 */
  testId?: string;
  /** 额外的 title 说明（默认就是「有问题需要回答」）。 */
  title?: string;
}

/**
 * 三级提示徽标。
 *
 * ⭐ 计数口径：**待答问题的条数**（不是「有几个会话」）——
 *   一个会话里可能连着问了三个问题。
 */
export const PendingQuestionBadge: React.FC<PendingQuestionBadgeProps> = ({
  count,
  compact = false,
  testId,
  title,
}) => {
  if (!count || count <= 0) return null;
  const hint = title ?? PENDING_QUESTION_LABEL;

  if (compact) {
    return (
      <span
        className="min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center shrink-0"
        title={hint}
        aria-label={hint}
        data-testid={testId}
      >
        {count > 9 ? '9+' : count}
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-1 shrink-0 rounded-full bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-red-500"
      title={hint}
      aria-label={hint}
      data-testid={testId}
    >
      {PENDING_QUESTION_LABEL}
      <span className="rounded-full bg-red-500 px-1 text-white text-[9px] font-bold">
        {count > 9 ? '9+' : count}
      </span>
    </span>
  );
};

export default PendingQuestionBadge;
