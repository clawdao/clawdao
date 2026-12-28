// v1.0.28 bug 026 — 「已归档」侧栏行。
//
// 与 SessionRow 视觉接近（保留列对齐和字号），但用偏淡的色调和「已归档」
// 徽章让用户一眼区分主分组和归档区。⋯ 菜单只暴露「恢复 / 永久删除」
// 两个动作 —— 归档 session 的 project 已经找不到了，置顶 / 移入应用 /
// 归入当前应用 等操作对它们无意义。
//
// 文件单独抽出（不是内联在 SessionSidebar.tsx 里）的原因：
//   1) SessionSidebar 已经 500+ 行，再加 ~110 行的归档行组件会撞软告警
//   2) 归档行和普通 SessionRow 行为差异明显，单独文件读起来更聚焦
//   3) 未来如果加"已归档区"独立入口（比如 settings 里查看），这个组件
//      可以直接复用
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EllipsisHorizontalIcon, ArrowPathIcon, TrashIcon } from '@heroicons/react/24/outline';
import type { Session } from '../../store/sessionSlice';
import { displayMessageCount } from './derive';

export interface ArchivedSessionRowProps {
  session: Session;
  active: boolean;
  /** resolveDisplayName(session, ord) 已算好的展示名 */
  displayName: string;
  onSelect: (id: string) => void;
  onDelete: (session: Session) => void;
  /** 「恢复」回调：父组件通常 dispatch setSessionArchived({ archived: false }) */
  onRestore: (id: string) => void;
}

export const ArchivedSessionRow: React.FC<ArchivedSessionRowProps> = ({
  session, active, displayName, onSelect, onDelete, onRestore,
}) => {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handler = (e: MouseEvent) => {
      if (rowRef.current && !rowRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [menuOpen]);

  return (
    <div
      ref={rowRef}
      data-testid={`sidebar-archive-row-${session.id}`}
      className={`group relative flex items-center gap-2 py-2 pl-3 pr-2 border-b border-claude-border/50 transition-colors ${
        active ? 'bg-claude-accent/10' : 'hover:bg-claude-surfaceInset'
      }`}
    >
      <button
        onClick={() => onSelect(session.id)}
        className="flex-1 text-left min-w-0"
        data-testid={`sidebar-archive-select-${session.id}`}
      >
        <div className="flex items-center gap-1 min-w-0">
          {/* 「归档」徽章 — 让用户一眼能区分主分组和归档区 */}
          <span
            className="shrink-0 inline-flex items-center px-1.5 py-0.5 text-[10px] font-medium rounded bg-claude-surfaceInset text-claude-textTertiary border border-claude-border"
            title={t('session.archived.tooltip', '此会话绑定的项目已不在列表中,已自动归档')}
          >
            {t('session.archived.badge', '已归档')}
          </span>
          <span className="font-medium text-sm text-claude-textSecondary truncate">{displayName}</span>
        </div>
        <div className="flex items-center gap-1.5 text-xs text-claude-textTertiary mt-0.5">
          {/* 批注（2026-12-13 三次）—— 「N 个 Agent」删掉：员工会话都归属应用，
              Agent 计数恒为 0，是无信息量的噪音。 */}
          {/*
          ⭐ v1.0.36 / plan 140 —— 正文按需水合 ⇒ 列表期 `messages` 是空的
          ⇒ 消息数改用**元数据** `messageCount`（磁盘事实）。
          ⭐ 口径统一走 `displayMessageCount`（单一机制）。
        */}
        {t('session.messageCount', { count: displayMessageCount(session) })}
        </div>
      </button>

      <button
        onClick={(e) => { e.stopPropagation(); setMenuOpen((v) => !v); }}
        className={`shrink-0 p-1 rounded text-claude-textSecondary hover:bg-claude-border hover:text-claude-text transition-all ${
          menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
        }`}
        title={t('session.actions', '操作')}
        data-testid={`sidebar-archive-actions-${session.id}`}
      >
        <EllipsisHorizontalIcon className="w-4 h-4" />
      </button>

      {menuOpen && (
        <div className="absolute right-2 top-9 z-50 w-36 bg-claude-surface border border-claude-border rounded-md shadow-lg py-1 text-sm">
          <button
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onRestore(session.id);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2"
            data-testid={`sidebar-archive-restore-${session.id}`}
          >
            <ArrowPathIcon className="w-3.5 h-3.5" />
            {t('session.archived.restore', '恢复')}
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onDelete(session);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2 text-red-500"
            data-testid={`sidebar-archive-delete-${session.id}`}
          >
            <TrashIcon className="w-3.5 h-3.5" />
            {t('session.delete', '删除')}
          </button>
        </div>
      )}
    </div>
  );
};

export default ArchivedSessionRow;
