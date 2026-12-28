/**
 * MemoryToolbar — Phase 6 refactor (#25).
 *
 * Stats summary on the left + four action buttons on the right. The actions
 * are wired by the parent (refresh / consolidate / promoteAll / export
 * workspace files). Optionally shows a "busy" pill + last-consolidation
 * report banner directly below.
 */

import React from 'react';
import { ArrowPathIcon, SparklesIcon } from '@heroicons/react/24/solid';
import type { MemoryStats } from '../../../../services/memory/types';
import type { ConsolidationReport, PromotionProposal } from '../../../../services/memory/consolidator';

export interface MemoryToolbarProps {
  stats: MemoryStats;
  kbLinkCount: number;
  pending: PromotionProposal[];
  busy: string | null;
  report: ConsolidationReport | null;
  onReload: () => void;
  onConsolidate: () => void;
  onPromoteAll: () => void;
  onRefreshWorkspaces: () => void;
}

export const MemoryToolbar: React.FC<MemoryToolbarProps> = ({
  stats, kbLinkCount, pending, busy, report,
  onReload, onConsolidate, onPromoteAll, onRefreshWorkspaces,
}) => (
  <>
    <div className="mb-3 flex items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-claude-textSecondary">
        <span>📝 记忆 <strong className="text-claude-text">{stats.totalMemories}</strong></span>
        <span>·</span>
        <span>⏪ 情节 <strong className="text-claude-text">{stats.totalEpisodes}</strong></span>
        <span>·</span>
        <span>🔗 KB 链接 <strong className="text-claude-text">{kbLinkCount}</strong></span>
        {pending.length > 0 && (
          <>
            <span>·</span>
            <span className="text-amber-600">⬆️ 待提升 <strong>{pending.length}</strong></span>
          </>
        )}
      </div>
      <div className="flex items-center gap-2">
        <button
          disabled={!!busy}
          onClick={onReload}
          className="px-2 py-1 rounded text-xs border border-claude-border text-claude-textSecondary hover:text-claude-text disabled:opacity-50"
          title="重新加载"
        >
          <ArrowPathIcon className="w-3 h-3 inline" /> 刷新
        </button>
        <button
          disabled={!!busy}
          onClick={onConsolidate}
          className="px-2 py-1 rounded text-xs border border-claude-border text-claude-textSecondary hover:text-claude-text disabled:opacity-50"
          title="运行每日合并（去重 + 衰减 + 提升候选）"
        >
          <SparklesIcon className="w-3 h-3 inline" /> 合并
        </button>
        {pending.length > 0 && (
          <button
            disabled={!!busy}
            onClick={onPromoteAll}
            className="px-2 py-1 rounded text-xs bg-amber-500/10 border border-amber-500/30 text-amber-700 hover:bg-amber-500/20 disabled:opacity-50"
          >
            提升 {pending.length} 条到 KB
          </button>
        )}
        <button
          disabled={!!busy}
          onClick={onRefreshWorkspaces}
          className="px-2 py-1 rounded text-xs border border-claude-border text-claude-textSecondary hover:text-claude-text disabled:opacity-50"
          title="把 AGENT 范围记忆写回每个员工的 MEMORY.md"
        >
          导出文件
        </button>
      </div>
    </div>

    {busy && (
      <div className="mb-2 text-xs px-2 py-1 rounded bg-claude-accent/10 text-claude-accent">
        {busy}
      </div>
    )}

    {report && (
      <div className="mb-2 text-xs px-3 py-2 rounded bg-claude-surface border border-claude-border">
        本次合并：删除 <strong>{report.deletions}</strong> · 合并 <strong>{report.merges}</strong> ·
        过期 <strong>{report.expiredEvicted}</strong> · 待提升 <strong>{report.promotionsFound}</strong>
        {report.notes ? ` · ${report.notes}` : ''}
      </div>
    )}

    {report && report.errors.length > 0 && (
      <div
        className="mb-2 text-xs px-3 py-2 rounded border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-300"
        role="alert"
      >
        合并未完成（对应写回已跳过）：
        {report.errors.slice(0, 3).join('；')}
        {report.errors.length > 3 ? ` 等 ${report.errors.length} 项` : ''}
      </div>
    )}
  </>
);
