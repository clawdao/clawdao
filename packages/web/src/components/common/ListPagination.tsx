/**
 * ListPagination —— 通用分页控件（能力中心三页共用一套）
 *
 * ⭐ v1.0.37 / plan 162：demo v2 起，技能 / MCP / 员工三页的每个列表都要
 *   带分页。三处各写一遍分页就是「同一机制写三份」⇒ 抽到这里。
 *
 * 口径（与 demo 一致）：
 *   「共 N 条 · 每页 6 条 · 第 x/y 页」 + 页码按钮
 *
 * ⚠️ **置顶项不进分页切片**：默认 MCP 置顶卡片是「列表之外」的固定项，
 *   但它的数量要**计入总数**（否则「共 21 条」会和侧栏芯片「全部 (21)」对不上）。
 *   `pinnedCount` 就是干这个的。
 */

import React from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline';

export interface ListPaginationProps {
  /** 总条数（含置顶项） */
  total: number;
  /** 当前页码（1 起） */
  page: number;
  /** 每页条数 */
  pageSize: number;
  /** 翻页回调 */
  onPageChange: (page: number) => void;
  /** 置顶项数量（计入 total，但不占页位） */
  pinnedCount?: number;
  /** 无数据时的整段文案（不渲染控件） */
  emptyHint?: string;
}

/** 总页数 —— 至少 1 页（空列表也要有「第 1/1 页」，否则翻页控件会消失） */
export function pageCountOf(total: number, pageSize: number): number {
  if (!Number.isFinite(total) || total <= 0) return 1;
  if (!Number.isFinite(pageSize) || pageSize <= 0) return 1;
  return Math.max(1, Math.ceil(total / pageSize));
}

/**
 * 生成页码序列（`…` 表示省略段）。
 *
 * 规则：首尾页永远出现；当前页左右各一页；其余折叠成 `…`。
 */
export function pageNumbersOf(page: number, pages: number): Array<number | 'gap'> {
  if (pages <= 1) return [1];
  const nums: Array<number | 'gap'> = [];
  const push = (n: number) => nums.push(n);
  push(1);
  if (page > 3) nums.push('gap');
  for (let i = Math.max(2, page - 1); i <= Math.min(pages - 1, page + 1); i++) push(i);
  if (page < pages - 2) nums.push('gap');
  if (pages > 1) push(pages);
  return nums;
}

export const ListPagination: React.FC<ListPaginationProps> = ({
  total,
  page,
  pageSize,
  onPageChange,
  pinnedCount = 0,
  emptyHint,
}) => {
  if (total <= 0) {
    return emptyHint ? (
      <div className="py-6 text-center text-sm text-claude-textSecondary">{emptyHint}</div>
    ) : null;
  }

  const pages = pageCountOf(total, pageSize);
  const current = Math.min(Math.max(1, page), pages);
  const nums = pageNumbersOf(current, pages);

  return (
    <div className="flex items-center justify-between gap-3 mt-3 pt-3 border-t border-claude-border/60 flex-wrap">
      <span data-testid="pagination-summary" className="text-xs text-claude-textSecondary">
        {`共 ${total} 条${pinnedCount > 0 ? `（含 ${pinnedCount} 个置顶）` : ''} · 每页 ${pageSize} 条 · 第 ${current}/${pages} 页`}
      </span>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => onPageChange(current - 1)}
          disabled={current <= 1}
          aria-label="上一页"
          className="w-7 h-7 rounded-md border border-claude-border text-claude-textSecondary hover:text-claude-text disabled:opacity-40 disabled:hover:text-claude-textSecondary transition-colors flex items-center justify-center"
        >
          <ChevronLeftIcon className="w-3.5 h-3.5" />
        </button>
        {nums.map((n, i) =>
          n === 'gap' ? (
            <span key={`gap-${i}`} className="px-1 text-xs text-claude-textSecondary">
              …
            </span>
          ) : (
            <button
              key={n}
              type="button"
              onClick={() => onPageChange(n)}
              aria-current={n === current ? 'page' : undefined}
              className={`w-7 h-7 rounded-md text-xs font-medium transition-colors ${
                n === current
                  ? 'bg-claude-accent text-white'
                  : 'border border-claude-border text-claude-textSecondary hover:text-claude-text'
              }`}
            >
              {n}
            </button>
          ),
        )}
        <button
          type="button"
          onClick={() => onPageChange(current + 1)}
          disabled={current >= pages}
          aria-label="下一页"
          className="w-7 h-7 rounded-md border border-claude-border text-claude-textSecondary hover:text-claude-text disabled:opacity-40 disabled:hover:text-claude-textSecondary transition-colors flex items-center justify-center"
        >
          <ChevronRightIcon className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

export default ListPagination;
