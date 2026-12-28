/**
 * SpaceTidyActionBar —— 整理面板的 **底部动作区**（plan 166 §4.27 拆分单元）。
 *
 * 从 `SpaceTidyPanel.tsx` 拆出（文件长度硬阈值）。只负责展示与转发点击：
 * 四个确认条（去重 / 全部保留 / 批量移入垃圾箱 / 全部移入垃圾箱 —— 后三者
 * 涉及写盘或删文件，**都必须二次确认**）、批量操作条、全选本页 / 全部保留 /
 * 全部移入垃圾箱。决定逻辑（走 `deleteFiles` / `tidyDecisions` / 提案服务）
 * 全部留在面板里。
 */

import React from 'react';
import type { TidyConfirmKind, TidyRow } from '../../services/space/spaceTidyShared';

interface Props {
  confirming: TidyConfirmKind | null;
  setConfirming: (k: TidyConfirmKind | null) => void;
  busy: boolean;
  /** 当前页签是否为待处理（全部动作只在待处理页签出现）。 */
  isPending: boolean;
  dupCount: number;
  filteredRows: TidyRow[];
  selectedRows: TidyRow[];
  selectedCount: number;
  pageRows: TidyRow[];
  onDedup: () => void;
  onKeepAll: () => void;
  onTrashAll: () => void;
  onKeepSelected: () => void;
  onTrashSelected: () => void;
  onClearSelection: () => void;
  onSelectPage: () => void;
}

const SpaceTidyActionBar: React.FC<Props> = ({
  confirming,
  setConfirming,
  busy,
  isPending,
  dupCount,
  filteredRows,
  selectedRows,
  selectedCount,
  pageRows,
  onDedup,
  onKeepAll,
  onTrashAll,
  onKeepSelected,
  onTrashSelected,
  onClearSelection,
  onSelectPage,
}) => (
  <div className="mt-3 flex items-center justify-between gap-2 min-h-[28px]">
    {confirming === 'dedup' ? (
      <div className="flex items-center gap-2 text-xs">
        <span className="text-amber-600">
          去重：每组保留一份，其余 {dupCount} 个移入垃圾箱（30 天内可还原），确定？
        </span>
        <button
          onClick={() => setConfirming(null)}
          className="px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text"
        >
          取消
        </button>
        <button
          disabled={busy}
          onClick={onDedup}
          className="px-2 py-1 text-xs rounded bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-50"
        >
          确认去重
        </button>
      </div>
    ) : confirming === 'keep-all' ? (
      <div className="flex items-center gap-2 text-xs">
        <span className="text-claude-textSecondary">
          把当前筛选下全部 {filteredRows.length} 条保留？（AI 可执行提案会生效写盘，文件都不会被删）
        </span>
        <button
          onClick={() => setConfirming(null)}
          className="px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text"
        >
          取消
        </button>
        <button
          disabled={busy}
          onClick={onKeepAll}
          className="px-2 py-1 text-xs rounded bg-claude-accent text-white hover:opacity-90 disabled:opacity-50"
        >
          确认保留
        </button>
      </div>
    ) : confirming === 'trash-selected' ? (
      <div className="flex items-center gap-2 text-xs">
        <span className="text-amber-600">
          把选中的 {selectedRows.length} 条（共 {selectedRows.flatMap((r) => r.paths).length}{' '}
          个文件）移入垃圾箱（30 天内可还原），确定？
        </span>
        <button
          onClick={() => setConfirming(null)}
          className="px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text"
        >
          取消
        </button>
        <button
          disabled={busy}
          onClick={onTrashSelected}
          className="px-2 py-1 text-xs rounded bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-50"
        >
          确认
        </button>
      </div>
    ) : confirming === 'trash-all' ? (
      <div className="flex items-center gap-2 text-xs">
        <span className="text-amber-600">
          把当前筛选下全部 {filteredRows.length} 条移入垃圾箱（30 天内可还原），确定？
        </span>
        <button
          onClick={() => setConfirming(null)}
          className="px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text"
        >
          取消
        </button>
        <button
          disabled={busy}
          onClick={onTrashAll}
          className="px-2 py-1 text-xs rounded bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-50"
        >
          确认
        </button>
      </div>
    ) : selectedCount > 0 ? (
      <div className="flex items-center gap-2 text-xs" data-testid="tidy-batch-bar">
        <span className="text-claude-textSecondary">已选 {selectedCount} 条</span>
        <button
          disabled={busy}
          onClick={onKeepSelected}
          className="px-2 py-1 text-xs rounded border border-claude-accent text-claude-accent hover:bg-claude-accent/10 disabled:opacity-40"
          title="保留选中的全部条目"
        >
          ✓ 保留
        </button>
        <button
          disabled={busy}
          onClick={() => setConfirming('trash-selected')}
          className="px-2 py-1 text-xs rounded bg-amber-500/10 text-amber-600 hover:bg-amber-500/20 disabled:opacity-40"
          title="移入垃圾箱（30 天内可还原；必须确认）"
        >
          🗑 移入垃圾箱
        </button>
        <button
          onClick={onClearSelection}
          className="px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text"
        >
          清空选择
        </button>
      </div>
    ) : (
      <span className="text-[11px] text-claude-textSecondary">
        勾选条目可批量保留 / 移入垃圾箱；决定都记在本机，30 天内的删除可在垃圾箱还原。
      </span>
    )}

    {isPending && !confirming && filteredRows.length > 0 && (
      <div className="flex items-center gap-2">
        <button
          onClick={onSelectPage}
          disabled={busy}
          title="把本页条目加入选择（**累加**：不会清掉其它页已经选中的）"
          className="px-2 py-1 text-xs rounded border border-claude-border text-claude-text hover:bg-claude-surfaceInset disabled:opacity-40"
        >
          全选本页
        </button>
        <button
          onClick={() => setConfirming('keep-all')}
          disabled={busy}
          className="px-2 py-1 text-xs rounded border border-claude-border text-claude-text hover:bg-claude-surfaceInset disabled:opacity-40"
          title="当前筛选下的全部条目保留（AI 可执行提案会写盘，需确认）"
        >
          全部保留
        </button>
        <button
          onClick={() => setConfirming('trash-all')}
          disabled={busy}
          className="px-2 py-1 text-xs rounded border border-claude-border text-claude-text hover:bg-claude-surfaceInset disabled:opacity-40"
          title="当前筛选下的全部条目移入垃圾箱（可还原，需确认）"
        >
          全部移入垃圾箱
        </button>
      </div>
    )}
  </div>
);

export default SpaceTidyActionBar;
