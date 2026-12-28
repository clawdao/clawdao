/**
 * components/app-dock/CurrentAppEmpty.tsx — Plan fix-01 (v1.0.29)
 *
 * Empty-state for the "当前应用" Dock tab when no app is bound.
 *
 * 2026-09-10 hotfix-2: the "选择应用" / "创建应用" buttons were
 * removed. Reason: the ChatInput's `<ProjectDirSelector />` chip
 * is the single source of truth for app selection / creation
 * (it wraps `<CreateProjectMenu />` and dispatches `setActiveProject`
 * to `state.project.activeProjectId`; `useBoundAppForDock` picks
 * it up on the next render and the dock flips to the populated
 * file tree). Two redundant buttons in the dock only confused
 * users and created a second navigation surface that drifted
 * from the input's chip. The empty-state now just tells the
 * user where the single source of truth lives: in the left
 * dialog (let AI create) or in the input's app chip (switch).
 */
import React from 'react';
import { FolderOpenIcon } from '@heroicons/react/24/outline';

export function CurrentAppEmpty(): React.ReactElement {
  return (
    <div
      className="h-full flex flex-col items-center justify-center text-center px-6 py-8 bg-claude-bg relative"
      data-testid="dock-current-app-empty"
    >
      <FolderOpenIcon className="w-10 h-10 text-claude-textTertiary mb-3" />
      <p
        className="text-sm text-claude-text mb-1"
        data-testid="dock-current-app-empty-text"
      >
        当前没有选择应用文件夹
      </p>
      <p className="text-xs text-claude-textTertiary mb-1">
        选好后，右侧会立即显示对应的文件目录与运行控制
      </p>
      <p className="text-xs text-claude-textTertiary">
        在左侧对话框中让 AI 创建，或点击下方「
        <span className="text-claude-text">应用</span>」chip 切换
      </p>
    </div>
  );
}
