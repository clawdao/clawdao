/**
 * features/feedback/components/DetailSection.tsx —— 发现详情**统一四段骨架**（plan 199 W2/W3）
 *
 * 创意与反馈的详情（右栏「内容」页签 / 详情区）共用同一套段顺序：
 * `进度 → 内容 → 时间线 → 行动`。
 *
 * ⚠️ 段顺序由调用方按 `DETAIL_SECTION_ORDER` 渲染（`data-detail-section` 供守卫断言顺序），
 *   这里只提供统一的段壳与测试锚点，不承载业务逻辑。
 *
 * @module features/feedback/components/DetailSection
 */
import React from 'react';

import { SectionTitle } from './parts';

/** 四段固定顺序（守卫 G-199-2 按此断言）。 */
export const DETAIL_SECTION_ORDER = ['progress', 'content', 'timeline', 'action'] as const;

export type DetailSectionId = (typeof DETAIL_SECTION_ORDER)[number];

const DEFAULT_TITLES: Record<DetailSectionId, string> = {
  progress: '进度',
  content: '详情',
  timeline: '时间线',
  action: '行动',
};

export function DetailSection({
  id,
  title,
  hint,
  children,
}: {
  id: DetailSectionId;
  title?: string;
  /** 段标题右侧的补充信息（如「12 / 50 票」「8 条」）。 */
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section data-testid={`detail-section-${id}`} data-detail-section={id}>
      <div className="flex items-center justify-between gap-2">
        <SectionTitle>{title || DEFAULT_TITLES[id]}</SectionTitle>
        {hint ? (
          <span data-testid={`detail-section-hint-${id}`} className="text-[11px] text-claude-textTertiary pb-1.5">
            {hint}
          </span>
        ) : null}
      </div>
      {children}
    </section>
  );
}
