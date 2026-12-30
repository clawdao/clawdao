/**
 * features/feedback/components/FeedbackFilterBar.tsx —— 反馈列表筛选条（plan 202 从 FeedbackSegment 抽出）
 *
 * 单一职责：类型 / 状态 / 关键字 / 可领池筛选与重置。全部锚点保持不变
 * （`feedback-filter-type`、`feedback-status-chip-*`、`feedback-filter-keyword`、
 * `feedback-queue-view`、`feedback-filter-reset`），工作台与发现页双栏共用。
 *
 * @module features/feedback/components/FeedbackFilterBar
 */
import React from 'react';

import { ISSUE_STATUS_META, STATUS_CHIP_ORDER } from '../constants';
import { SecondaryButton, Segmented } from './parts';

/** 类型筛选（7 类 + 全部）。 */
export const TYPE_OPTIONS = [
  { value: '', label: '全部类型' },
  { value: 'feature', label: '需求' },
  { value: 'crash', label: '崩溃' },
  { value: 'bug', label: 'Bug' },
  { value: 'question', label: '讨论' },
  { value: 'feedback', label: '反馈' },
  { value: 'security', label: '安全' },
  { value: 'docs', label: '文档' },
];

export interface FeedbackFilterBarProps {
  type: string;
  onTypeChange: (next: string) => void;
  statuses: string[];
  onToggleStatus: (value: string) => void;
  statusCounts: Record<string, number>;
  keyword: string;
  onKeywordChange: (next: string) => void;
  queueView: 'all' | 'claimable';
  onQueueViewChange: (next: 'all' | 'claimable') => void;
  onReset: () => void;
}

export function FeedbackFilterBar({
  type,
  onTypeChange,
  statuses,
  onToggleStatus,
  statusCounts,
  keyword,
  onKeywordChange,
  queueView,
  onQueueViewChange,
  onReset,
}: FeedbackFilterBarProps) {
  return (
    <section className="rounded-lg border border-claude-border bg-claude-surface">
      <div className="px-3 py-2 flex flex-col gap-2 border-b border-claude-border">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11.5px] text-claude-textTertiary">类型</span>
          <select
            value={type}
            onChange={event => onTypeChange(event.target.value)}
            data-testid="feedback-filter-type"
            className="h-7 px-2 rounded-md border border-claude-border bg-claude-surface text-[12px] outline-none focus:border-claude-accent"
          >
            {TYPE_OPTIONS.map(option => (
              <option key={option.value || 'all'} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <span className="text-[11.5px] text-claude-textTertiary ml-1">状态</span>
          <span className="flex gap-1.5 flex-wrap">
            {STATUS_CHIP_ORDER.map(value => {
              const meta = ISSUE_STATUS_META[value];
              const active = statuses.includes(value);
              return (
                <button
                  key={value}
                  type="button"
                  onClick={() => onToggleStatus(value)}
                  aria-pressed={active}
                  data-testid={`feedback-status-chip-${value}`}
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] inline-flex items-center gap-1 transition-colors ${
                    active
                      ? 'bg-claude-accent/10 border-claude-accent text-claude-accent font-medium'
                      : 'border-claude-border bg-claude-surface text-claude-textSecondary hover:border-claude-accent'
                  }`}
                >
                  {meta.label}
                  <span className="text-claude-textTertiary tabular-nums">{statusCounts[value] || 0}</span>
                </button>
              );
            })}
          </span>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <input
            value={keyword}
            onChange={event => onKeywordChange(event.target.value)}
            placeholder="编号 / 标题"
            data-testid="feedback-filter-keyword"
            className="h-7 px-2 rounded-md border border-claude-border bg-claude-surface text-[12px] w-[200px] outline-none focus:border-claude-accent"
          />
          <Segmented
            testId="feedback-queue-view"
            value={queueView}
            onChange={next => onQueueViewChange(next === 'claimable' ? 'claimable' : 'all')}
            options={[
              { value: 'all', label: '全部' },
              { value: 'claimable', label: '可领池' },
            ]}
          />
          <SecondaryButton onClick={onReset} testId="feedback-filter-reset">
            重置
          </SecondaryButton>
        </div>
      </div>
    </section>
  );
}

export default FeedbackFilterBar;
