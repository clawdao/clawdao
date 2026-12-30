/**
 * `features/task-center/components/TaskCategoryCards.tsx` —— 类别卡片行（plan 201 W2）
 *
 * 三个类别（队列作业 / 定时任务 / 托管承接单）+「全部」以卡片展示：
 * **名称 + 来源说明 + 容量/状态计数**，点击即按类别筛选（不是切页签）。
 *
 * ⚠️ 计数**不由本组件现算** —— 调用方从 `selectTaskStats`（`stats.bySource`）
 *   与 `orchestration.ts` 的容量池取好后传进来（React #185 红线 / 口径分叉）。
 *
 * @module features/task-center/components/TaskCategoryCards
 */
import React from 'react';
import type { TaskCategoryKey } from '../taskCategory';

/** 一张类别卡片。 */
export interface TaskCategoryCardItem {
  key: TaskCategoryKey;
  label: string;
  /** 该类任务条数（必须来自 `selectTaskStats`）。 */
  count: number;
  /** 来源说明（一句话）。 */
  description: string;
  /** 容量 / 状态补充（可选，如「运行 1/3 · 排队 2」）。 */
  capacity?: string;
  /** 强调色。 */
  tone?: 'blue' | 'amber' | 'purple' | 'neutral';
}

const TONE_CLASS: Record<string, { dot: string; value: string; ring: string }> = {
  blue: { dot: 'bg-claude-blue', value: 'text-claude-blue', ring: 'border-claude-blue/50' },
  amber: { dot: 'bg-claude-warning', value: 'text-claude-warning', ring: 'border-claude-warning/50' },
  purple: { dot: 'bg-claude-purple', value: 'text-claude-purple', ring: 'border-claude-purple/50' },
  neutral: { dot: 'bg-claude-textTertiary', value: 'text-claude-text', ring: 'border-claude-border' },
};

export interface TaskCategoryCardsProps {
  items: TaskCategoryCardItem[];
  active: TaskCategoryKey;
  onSelect: (key: TaskCategoryKey) => void;
}

export function TaskCategoryCards({ items, active, onSelect }: TaskCategoryCardsProps) {
  return (
    <div
      className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3"
      data-testid="task-category-cards"
      role="group"
      aria-label="任务类别"
    >
      {items.map(item => {
        const tone = TONE_CLASS[item.tone || 'neutral'] || TONE_CLASS.neutral;
        const selected = active === item.key;
        return (
          <button
            key={item.key}
            type="button"
            data-testid={`task-category-${item.key}`}
            data-count={item.count}
            aria-pressed={selected}
            onClick={() => onSelect(item.key)}
            className={`text-left rounded-xl border px-3 py-2 transition-colors ${
              selected
                ? `bg-claude-surface border-claude-accent ring-1 ring-claude-accent/40`
                : `${tone.ring} bg-claude-surface hover:bg-claude-surfaceInset`
            }`}
          >
            <div className="flex items-center gap-1.5">
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tone.dot}`} />
              <span className="text-[12px] font-medium text-claude-text whitespace-nowrap">
                {item.label}
              </span>
              <span
                className={`ml-auto text-[14px] font-semibold tabular-nums ${tone.value}`}
                data-testid={`task-category-count-${item.key}`}
              >
                {item.count}
              </span>
            </div>
            <p className="mt-1 text-[10.5px] leading-snug text-claude-textSecondary line-clamp-2">
              {item.description}
            </p>
            {item.capacity ? (
              <p
                className="mt-1 text-[10.5px] text-claude-textTertiary truncate"
                title={item.capacity}
                data-testid={`task-category-capacity-${item.key}`}
              >
                {item.capacity}
              </p>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** 列表分段标题（类别名 + 条数 + 来源说明 + 色点）。 */
export function TaskSectionHeader({
  label,
  count,
  description,
  tone,
}: {
  label: string;
  count: number;
  description: string;
  tone: 'blue' | 'amber' | 'purple';
}) {
  const toneClass = TONE_CLASS[tone] || TONE_CLASS.neutral;
  return (
    <div
      className="flex items-center gap-2 text-[11.5px]"
      data-testid={`task-section-header-${tone}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${toneClass.dot}`} />
      <span className="font-medium text-claude-text">{label}</span>
      <span className="tabular-nums text-claude-textTertiary">{count}</span>
      <span className="text-claude-textTertiary truncate">· {description}</span>
    </div>
  );
}

export default TaskCategoryCards;
