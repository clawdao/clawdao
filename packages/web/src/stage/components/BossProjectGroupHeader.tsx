/**
 * BossProjectGroupHeader —— 老板页「应用」分组头（含应用级 ⋯ 菜单）。
 *
 * ⭐ 批注（2026-12-13 四次）——「老板页面的『应用』类别那一行缺少这个针对
 *   应用的下拉按钮」（对照截图：员工页分组行右侧有 `⋯` → 置顶应用 /
 *   在 Finder 中显示 / 重命名 / 移除）。
 *
 * 做法：复用员工页**同一份** `<ProjectActionsMenu />`（单一机制，不复制菜单），
 * 分组头骨架仍走共享 `<SessionGroupHeader />`，菜单只从 `actions` 槽注入：
 *   · 找到注册表里的 Project ⇒ 渲染 `⋯`（hover 淡入，与员工页同款）；
 *   · 找不到（分组只剩名字、没有真身）⇒ 不渲染，避免拿空 id 去 dispatch。
 *
 * 抽成独立组件的理由与 `CeoSessionRow` 相同：`right-panel.tsx` 无法渲染测试，
 * 而「老板页到底有没有这个菜单、点了弹不弹」必须有能点、能断言的量具。
 */
import React from 'react';
import { EllipsisHorizontalIcon } from '@heroicons/react/24/outline';
import { SessionGroupHeader } from '../../components/SessionListShell/SessionGroupHeader';
import { ProjectActionsMenu } from '../../components/SessionPanel/ProjectActionsMenu';
import type { Project } from '../../apps/project/types';

export interface BossProjectGroupHeaderProps {
  /** 应用名（分组标题）。 */
  name: string;
  /** 分组内 CEO 会话条数。 */
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  /** 点「+」——为这个应用建一条绑定该应用的 CEO 会话。 */
  onCreateSession: () => void;
  createSessionTestId?: string;
  /** 注册表里的应用真身；`null` ⇒ 不渲染应用级菜单。 */
  project: Project | null;
  /** `⋯` 触发按钮的 data-testid（便于守卫 / 端到端定位）。 */
  actionsTestId?: string;
}

export const BossProjectGroupHeader: React.FC<BossProjectGroupHeaderProps> = ({
  name,
  count,
  collapsed,
  onToggle,
  onCreateSession,
  createSessionTestId,
  project,
  actionsTestId,
}) => (
  <SessionGroupHeader
    name={name}
    count={count}
    collapsed={collapsed}
    onToggle={onToggle}
    onCreateSession={onCreateSession}
    createSessionTestId={createSessionTestId}
    actions={
      project ? (
        <ProjectActionsMenu
          project={project}
          popoverAlign="right"
          trigger={
            <button
              type="button"
              className="opacity-0 group-hover/project:opacity-60 hover:opacity-100 p-1 rounded transition-opacity"
              title="应用操作"
              data-testid={actionsTestId}
            >
              <EllipsisHorizontalIcon className="w-3.5 h-3.5" />
            </button>
          }
        />
      ) : undefined
    }
  />
);

export default BossProjectGroupHeader;
