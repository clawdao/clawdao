/**
 * SessionGroupHeader —— 「应用」分组头（老板页 / 员工页共享，单一实现）。
 *
 * 从员工页 SessionSidebar 的项目分组行抽出：chevron + 文件夹 + 名称
 * （+ 可选副标题 / 计数），右侧动作区（⋯ 菜单槽 + 「+」新建会话按钮）。
 * `+` 按钮 = 批注 2026-12-13 三次：「为 <应用> 创建新会话」（老板页也要有）；
 * 具体建会话逻辑由 `onCreateSession` 回调决定（员工页进草稿态、老板页
 * 直接建一条绑定该应用的 CEO 会话）。
 *
 * `actions` 槽放**应用级 ⋯ 菜单**：员工页直接传 `<ProjectActionsMenu />`，
 * 老板页经 `<BossProjectGroupHeader />` 传同一份菜单（批注 2026-12-13 四次：
 * 老板页补上「置顶 / 在 Finder（资源管理器 / 文件管理器）中显示 / 重命名 / 移除」；
 * 「归档」不在应用级菜单（2026-12-13 五次：归档的正确粒度是会话 ⇒ 挪到会话 ⋯）。
 * hover 淡入用 `group/project`（只锁本行，不波及列表）。
 */
import React from 'react';
import { ChevronRightIcon, FolderIcon, PlusIcon } from '@heroicons/react/24/solid';

export interface SessionGroupHeaderProps {
  /** 应用名（分组标题）。 */
  name: string;
  /** hover 时显示在整行的 title（员工页传 cwd 完整路径）。 */
  nameTitle?: string;
  /** 分组内会话条数（不传不显示——员工页不显示、老板页显示）。 */
  count?: number;
  /** 应用副标题（员工页的项目预览一句话；折叠态不显示）。 */
  subtitle?: string;
  collapsed: boolean;
  onToggle: () => void;
  /** 点「+」——为这个应用建一条新会话（不传则不渲染 + 按钮）。 */
  onCreateSession?: () => void;
  /** 「+」按钮的 title（默认 `为 ${name} 创建新会话`）。 */
  createSessionTitle?: string;
  createSessionTestId?: string;
  /** 右侧动作槽（员工页：应用操作 ⋯ 菜单）。 */
  actions?: React.ReactNode;
  /** 名称旁的徽章槽（员工页：待答问题徽章）。 */
  badgeSlot?: React.ReactNode;
  /**
   * ⭐ v1.0.39 / plan 195 —— 该应用下有运行中的任务（批注 2）：
   * 分组头加淡蓝背景提示（不脉动，避免整列闪烁）；折叠态也可见。
   * 不传 = 无提示（老板页现状不变）。
   */
  running?: boolean;
}

export const SessionGroupHeader: React.FC<SessionGroupHeaderProps> = ({
  name,
  nameTitle,
  count,
  subtitle,
  collapsed,
  onToggle,
  onCreateSession,
  createSessionTitle,
  createSessionTestId,
  actions,
  badgeSlot,
  running = false,
}) => (
  <div
    className={`group/project flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-claude-text hover:bg-claude-surfaceInset ${
      running ? 'bg-blue-500/[0.06]' : ''
    }`}
    data-running={running ? 'true' : undefined}
  >
    <button
      type="button"
      onClick={onToggle}
      className="flex flex-1 items-center gap-1.5 min-w-0 text-left"
      title={nameTitle ?? name}
    >
      <ChevronRightIcon
        className={`w-3.5 h-3.5 shrink-0 transition-transform ${collapsed ? '' : 'rotate-90'}`}
      />
      <FolderIcon className="w-3.5 h-3.5 shrink-0 text-claude-textSecondary" />
      <div className="flex-1 min-w-0">
        <div className="truncate">
          {name}
          {typeof count === 'number' && (
            <span className="text-[10px] text-claude-textTertiary ml-1">({count})</span>
          )}
        </div>
        {subtitle && !collapsed && (
          <div className="text-[11px] text-claude-textTertiary truncate mt-0.5" title={subtitle}>
            {subtitle}
          </div>
        )}
      </div>
      {badgeSlot}
    </button>

    {actions}

    {onCreateSession && (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onCreateSession();
        }}
        className="opacity-0 group-hover/project:opacity-60 hover:opacity-100 p-1 transition-opacity"
        title={createSessionTitle ?? `为 ${name} 创建新会话`}
        data-testid={createSessionTestId}
      >
        <PlusIcon className="w-3.5 h-3.5" />
      </button>
    )}
  </div>
);

export default SessionGroupHeader;
