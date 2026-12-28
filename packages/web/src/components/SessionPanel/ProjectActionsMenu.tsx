/**
 * ProjectActionsMenu — v1.0.29-pi plan 23 stage 3
 *
 * Per-project `⋯` popover with 5 actions:
 *   - 置顶 / 取消置顶 (toggle)
 *   - 在 Finder / 资源管理器 / 文件管理器中显示（按 OS 取名，见 `showInShellLabel()`）
 *   - 重命名 (inline input)
 *   - 移除 (real delete + clears session.projectId bindings)
 *
 * ⭐ 2026-12-13 用户批注：菜单项不再重复「应用」二字（上下文已经在应用分组上），
 *   并把「在 Finder 中显示」按平台适配 —— 文案统一走 `services/platform.ts`。
 *
 * ⭐ 2026-12-13 五次 —— **「归档任务」从本菜单移除**：它归档的是整个应用
 *   （project.status='archived'），而老板页的应用分组是按 CEO 会话的绑定推导的
 *   ⇒ 归档后分组照旧（`projectByPath` 不看 status），用户看到「点了没响应」。
 *   归档的正确粒度是**会话** ⇒ 移到会话行的 ⋯ 菜单（`CeoSessionRow` 的「归档会话」）。
 *
 * Host passes a `trigger` element. The wrapper renders the trigger
 * inside a `<div role="button">` (same pattern as CreateProjectMenu) so
 * the trigger element is never nested inside a button.
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../store';
import {
  togglePin,
  updateProject,
} from '../../store/slices/project.slice';
import { showInShellLabel } from '../../services/platform';
import { revealProjectInFinder } from '../../services/project/revealProjectInFinder';
import { performProjectDelete } from '../../apps/project/services/performProjectDelete';
import {
  DeleteProjectDialog,
  type DeleteChoice,
} from '../../apps/project/components/DeleteProjectDialog';
import type { Project } from '../../apps/project/types';
import {
  PencilSquareIcon,
  MapPinIcon,
  EllipsisHorizontalIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';

export interface ProjectActionsMenuProps {
  project: Project;
  trigger: React.ReactElement;
  /** Anchor align for the popover ('left' for sidebar, 'right' for header). */
  popoverAlign?: 'left' | 'right';
}

export const ProjectActionsMenu: React.FC<ProjectActionsMenuProps> = ({
  project,
  trigger,
  popoverAlign = 'right',
}) => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [draftName, setDraftName] = useState(project.name);
  const [popoverUp, setPopoverUp] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Click-away closes the popover; flips `popoverUp` so the popover
  // floats above when the trigger sits in the bottom half of the viewport.
  useEffect(() => {
    const el = containerRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const viewportH = window.innerHeight;
      setPopoverUp(rect.top > viewportH / 2);
    }
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setRenaming(false);
        setConfirmingRemove(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  // Focus + select-all when rename opens.
  useEffect(() => {
    if (renaming) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [renaming]);

  const commitRename = useCallback(() => {
    const next = draftName.trim();
    if (next && next !== project.name) {
      // v1.0.29-pi plan 23 stage 3 — `updateProject` reducer mutates the
      // existing entry's name + bumps `updatedAt`. The Tauri Store
      // compat layer (`projectStore.saveProjects`) is invoked inside
      // the reducer; no extra thunk needed.
      dispatch(updateProject({ id: project.id, name: next }));
    }
    setRenaming(false);
  }, [draftName, project.id, project.name, dispatch]);

  const handleTogglePin = useCallback(() => {
    dispatch(togglePin(project.id));
    setOpen(false);
  }, [dispatch, project.id]);

  const handleReveal = useCallback(async () => {
    try {
      await revealProjectInFinder(project.path);
    } catch (e) {
      console.warn('[ProjectActionsMenu] reveal failed:', e);
    }
    setOpen(false);
  }, [project.path]);

  const handleDeleteChoose = useCallback(
    (choice: DeleteChoice) => {
      setConfirmingRemove(false);
      setOpen(false);
      void performProjectDelete(dispatch, project, choice);
    },
    [dispatch, project],
  );

  return (
    <div ref={containerRef} className="relative" data-testid={`project-actions-${project.id}`}>
      <div
        role="button"
        aria-haspopup="menu"
        onClick={() => setOpen((o) => !o)}
        data-testid={`project-actions-trigger-${project.id}`}
        className="contents"
      >
        {trigger}
      </div>

      {open && (
        <div
          className={`absolute ${
            popoverAlign === 'right' ? 'right-0' : 'left-0'
          } w-44 bg-claude-surface border border-claude-border rounded-md shadow-lg z-50 py-1 text-sm ${
            popoverUp ? 'bottom-full mb-1' : 'top-full mt-1'
          }`}
          data-testid={`project-actions-popover-${project.id}`}
        >
          {renaming ? (
            <div className="px-3 py-1.5 flex flex-col gap-1">
              <span className="text-[11px] text-claude-textTertiary">{t('session.project.rename', '重命名')}</span>
              <input
                ref={inputRef}
                type="text"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename();
                  else if (e.key === 'Escape') {
                    setDraftName(project.name);
                    setRenaming(false);
                  }
                }}
                onBlur={commitRename}
                className="w-full px-2 py-1 text-xs bg-claude-surfaceInset border border-claude-border rounded focus:outline-none focus:border-claude-accent"
                data-testid={`project-rename-input-${project.id}`}
              />
            </div>
          ) : (
            <>
              <button
                onClick={handleTogglePin}
                className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2"
                data-testid={`project-action-pin-${project.id}`}
              >
                <MapPinIcon className="w-3.5 h-3.5" />
                {project.pinned ? t('session.project.unpin', '取消置顶') : t('session.project.pin', '置顶')}
              </button>
              <button
                onClick={handleReveal}
                className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2"
                data-testid={`project-action-reveal-${project.id}`}
              >
                <EllipsisHorizontalIcon className="w-3.5 h-3.5" />
                {showInShellLabel()}
              </button>
              <button
                onClick={() => setRenaming(true)}
                className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2"
                data-testid={`project-action-rename-${project.id}`}
              >
                <PencilSquareIcon className="w-3.5 h-3.5" />
                {t('session.project.rename', '重命名')}
              </button>
              <button
                onClick={() => {
                  setOpen(false);
                  setConfirmingRemove(true);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2 text-red-500"
                data-testid={`project-action-remove-${project.id}`}
              >
                <TrashIcon className="w-3.5 h-3.5" />
                移除
              </button>
            </>
          )}
        </div>
      )}

      {confirmingRemove && (
        <DeleteProjectDialog
          projectName={project.name}
          projectPath={project.path}
          allowArchive={project.status === 'active'}
          onChoose={handleDeleteChoose}
          onCancel={() => setConfirmingRemove(false)}
        />
      )}
    </div>
  );
};
