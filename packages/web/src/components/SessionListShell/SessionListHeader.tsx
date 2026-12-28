/**
 * SessionListHeader —— 会话列固定头部（老板页 / 员工页共享，单一实现）。
 *
 * 此前两页各有一份几乎逐字相同的「新建会话」按钮 + 「搜索会话」输入框
 * （唯一差别是 testid / 引导锚点）⇒ 抽成这一个组件（coding-standards §10）。
 * 搜索框带清除按钮；无搜索词时不渲染清除按钮（两页原行为一致）。
 */
import React from 'react';
import { MagnifyingGlassIcon, PlusIcon } from '@heroicons/react/24/solid';

export interface SessionListHeaderProps {
  /** 点「新建会话」——具体行为（弹窗 / 直接建）由调用方决定。 */
  onNewSession: () => void;
  /** 按钮文案（默认「新建会话」）。 */
  newSessionLabel?: string;
  /** 搜索框受控值。 */
  search: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder?: string;
  /** 「新建会话」按钮的引导锚点（员工页 `sessions.newSession`）。 */
  newSessionGuideId?: string;
  newSessionTestId?: string;
  searchBoxTestId?: string;
  searchInputTestId?: string;
  searchClearTestId?: string;
}

export const SessionListHeader: React.FC<SessionListHeaderProps> = ({
  onNewSession,
  newSessionLabel = '新建会话',
  search,
  onSearchChange,
  searchPlaceholder = '搜索会话',
  newSessionGuideId,
  newSessionTestId,
  searchBoxTestId,
  searchInputTestId,
  searchClearTestId,
}) => (
  <div className="shrink-0 px-3 pt-3">
    <button
      {...(newSessionGuideId ? { 'data-guide-id': newSessionGuideId } : {})}
      data-testid={newSessionTestId}
      onClick={onNewSession}
      className="w-full flex items-center gap-2 px-3 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:opacity-90 transition-opacity"
    >
      <PlusIcon className="w-4 h-4" />
      <span>{newSessionLabel}</span>
    </button>
    <div className="relative mt-2" data-testid={searchBoxTestId}>
      <MagnifyingGlassIcon className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-claude-textTertiary pointer-events-none" />
      <input
        type="text"
        value={search}
        onChange={(e) => onSearchChange(e.target.value)}
        placeholder={searchPlaceholder}
        data-testid={searchInputTestId}
        className="w-full pl-8 pr-7 py-1.5 text-sm bg-claude-surfaceInset border border-claude-border rounded-lg text-claude-text placeholder-claude-textTertiary focus:outline-none focus:ring-1 focus:ring-claude-accent"
      />
      {search && (
        <button
          type="button"
          onClick={() => onSearchChange('')}
          title="清除搜索"
          aria-label="清除搜索"
          data-testid={searchClearTestId}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded flex items-center justify-center text-claude-textTertiary hover:text-claude-text hover:bg-claude-border/60 transition-colors"
        >
          <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  </div>
);

export default SessionListHeader;
