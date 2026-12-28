/**
 * ProjectChip — v1.0.29-pi plan 23 stage 4
 *
 * Two-mode project indicator:
 *   - `locked={true}`  → read-only chip displayed once the user has
 *                          sent at least one `role:'user'` message in
 *                          the active session. The session is then
 *                          permanently tied to its project — the
 *                          user can't cross-project migrate by
 *                          mistake.
 *   - `locked={false}` → `<CreateProjectMenu />` trigger (the same
 *                          popover `<ProjectDirSelector />` uses), so
 *                          the user can still pick a project before
 *                          the first message lands.
 *
 * Renders as a `span` so it can sit above the textarea without
 * participating in the chip toolbar layout.
 *
 * v1.0.30 — uses `displayProjectName` so a `project.name` that was
 * persisted as the full path on Windows (legacy migration bug)
 * renders the basename instead of the path. The `projectName` prop
 * passes through unchanged; callers that pass an explicit name
 * (e.g. the chat panel resolved from `session.projectId`) keep
 * full control.
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import { LockClosedIcon } from '@heroicons/react/24/solid';
import { FolderOpenIcon } from '@heroicons/react/24/outline';
import { selectActiveProject } from '../../store/slices/project.slice';
import { CreateProjectMenu } from '../common/CreateProjectMenu';
import { displayProjectName } from '../../utils/pathBasename';

export interface ProjectChipProps {
  /** When true, render as a locked read-only chip. */
  locked?: boolean;
  /**
   * v1.0.29-pi visual review 2026-07-19 — when locked, the host passes
   * the project name resolved from `session.projectId` or the draft
   * pointer (whichever applies). Falls back to the global active
   * project if omitted, for backwards compatibility with call sites
   * that haven't migrated yet.
   */
  projectName?: string;
}

export const ProjectChip: React.FC<ProjectChipProps> = ({ locked = false, projectName }) => {
  const { t } = useTranslation();
  const activeProject = useSelector(selectActiveProject);
  // v1.0.30 — use `||` (not `??`) so the empty-string return from
  // `displayProjectName(null)` also falls through to the localized
  // placeholder. `??` only falls through for null/undefined, which
  // misses the "no active project" case the existing test pins down.
  const resolvedName =
    projectName ||
    displayProjectName(activeProject) ||
    // ⭐ v1.0.34 / plan 094 W1 —— 没有绑定应用时，默认知识库是「空间」
    // （用户批注 ①：「这里默认是『无应用』，是否可以默认选择『空间』目录？」）。
    t('session.project.spaceChip', '空间');

  if (locked) {
    return (
      <span
        data-testid="project-chip-locked"
        title={t('session.project.lockedTooltip', '会话已锁定到此应用')}
        className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded bg-claude-surfaceInset text-claude-textSecondary cursor-default select-none pointer-events-none"
      >
        <FolderOpenIcon className="w-3 h-3" />
        {resolvedName}
        <LockClosedIcon className="w-3 h-3 opacity-50" />
      </span>
    );
  }

  return (
    <CreateProjectMenu
      popoverAlign="left"
      trigger={
        <span
          data-testid="project-chip-trigger"
          className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded hover:bg-claude-surfaceInset transition-colors max-w-[180px] cursor-pointer"
        >
          <FolderOpenIcon className="w-3 h-3 shrink-0 text-claude-accent" />
          <span className="truncate text-claude-text">
            {/* ⭐ v1.0.34 / plan 094 W1 —— 无绑定时默认显示「空间」。 */}
            {displayProjectName(activeProject) ?? t('session.project.spaceChip', '空间')}
          </span>
        </span>
      }
    />
  );
};
