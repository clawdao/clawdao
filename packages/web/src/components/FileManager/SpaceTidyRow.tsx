/**
 * SpaceTidyRow —— 整理面板的**一行**（plan 166 §4.26）。
 *
 * ⭐ 2026-12-08：从 `SpaceTidyPanel.tsx` 拆出（面板被本次改造推过 800 行硬阈值）。
 * 纯展示 + 三个回调，**不做任何决定**：
 * - 按钮名 = 状态名（`✓ 保留` / `🗑 移入垃圾箱`），按钮 = 状态转移；
 * - 「保留」到底写不写盘由服务端 `actionable` + 面板的 `keepProposal` 决定，
 *   这里只把 `actionable === false` 的事实写在副标题里（如实，不藏）。
 */

import React from 'react';

import { formatBytes } from '../../services/space/trash';
import type { TidyRow } from '../../services/space/spaceTidyShared';

interface Props {
  row: TidyRow;
  selected: boolean;
  busy: boolean;
  onToggle: (key: string) => void;
  onKeep: (row: TidyRow) => void;
  onTrash: (row: TidyRow) => void;
  /** 点路径时打开文件（可选；没有就不做成可点）。 */
  onOpenFile?: (relPath: string) => void;
}

const SpaceTidyRow: React.FC<Props> = ({ row, selected, busy, onToggle, onKeep, onTrash, onOpenFile }) => (
  <li className="p-2 flex items-center gap-2" data-testid="tidy-row">
    <input
      type="checkbox"
      aria-label={`选择 ${row.paths[0] ?? row.key}`}
      checked={selected}
      onChange={() => onToggle(row.key)}
      className="accent-claude-accent shrink-0"
    />
    <div className="flex-1 min-w-0">
      <div className="flex items-center gap-1.5 min-w-0">
        {row.paths.map((p) => (
          <button
            key={p}
            onClick={() => onOpenFile?.(p)}
            disabled={!onOpenFile}
            className="text-xs text-claude-text truncate text-left hover:underline disabled:no-underline disabled:cursor-default"
            title={p}
          >
            📄 {p}
          </button>
        ))}
        <span className="rounded bg-claude-border/40 px-1 text-[10px] text-claude-textSecondary shrink-0">
          {row.src === 'rule' ? '规则' : 'AI'}
        </span>
      </div>
      <div className="text-[11px] text-claude-textSecondary">
        {row.typeLabel}
        {row.sub ? ` · ${row.sub}` : ''}
        {row.size !== undefined ? ` · ${formatBytes(row.size)}` : ''}
        {row.actionable === false ? ' · 仅提示（保留只标记，不写文件）' : ''}
      </div>
    </div>
    <button
      disabled={busy}
      onClick={() => onKeep(row)}
      className="px-2 py-1 text-xs rounded border border-claude-accent text-claude-accent hover:bg-claude-accent/10 disabled:opacity-40 shrink-0"
      title={
        row.src === 'ai' && row.actionable
          ? '保留：写入建议的修改（全有或全无，成稿只读）'
          : '保留：文件不动，以后扫描不再提示这条'
      }
    >
      ✓ 保留
    </button>
    <button
      disabled={busy}
      onClick={() => onTrash(row)}
      className="px-2 py-1 text-xs rounded bg-amber-500/10 text-amber-600 hover:bg-amber-500/20 disabled:opacity-40 shrink-0"
      title="移入垃圾箱（30 天内可还原）"
    >
      🗑 移入垃圾箱
    </button>
  </li>
);

export default SpaceTidyRow;
