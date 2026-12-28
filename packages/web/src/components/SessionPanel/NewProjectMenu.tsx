/**
 * NewProjectMenu — v1.0.29-pi plan 23 visual review 2026-07-19
 *
 * Sidebar header `+` button popover. Two actions only:
 *   - 新建空白项目 (naming modal → workspace path)
 *   - 使用现有文件夹 (Tauri directory picker)
 *
 * Sibling of `<CreateProjectMenu />` (which still owns the
 * ChatInput `<ProjectDirSelector />` chip with its search + list).
 * This component intentionally duplicates the small slice of logic
 * (workspace path join, ensure_directory, dialogOpen) so neither
 * callsite forces the other's UI shape on the user.
 *
 * Popover anchors BELOW the trigger with right-edge alignment.
 * The sidebar's parent `<div className="overflow-hidden">` would
 * clip a `left-full` popover, so we keep the menu inside the
 * sidebar column. Width 224px fits the ~256px sidebar; right-0
 * aligns the menu's right edge with the trigger so it doesn't
 * visually collide with the project list rows below the header.
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../store';
import { store } from '../../store';
import {
  createProject,
  setActiveProject,
} from '../../store/slices/project.slice';
import { setDraftProjectId, setActiveSession } from '../../store/sessionSlice';
import type { CreateProjectInput } from '../../apps/project/types';
import { ProjectCreateModal } from '../../apps/project/components/ProjectCreateModal';
import {
  FolderOpenIcon,
  FolderPlusIcon,
} from '@heroicons/react/24/outline';
import { pathBasename } from '../../utils/pathBasename';
import { pickDirectory } from '../../services/fs/directoryPicker';

export interface NewProjectMenuProps {
  /** Trigger that opens the popover when clicked. Anything goes. */
  trigger: React.ReactElement;
}

export const NewProjectMenu: React.FC<NewProjectMenuProps> = ({ trigger }) => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();

  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);

  // Click-away closes the popover.
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const handleSelectPath = useCallback(
    async (path: string) => {
      // v1.0.30 — replaced `split('/').pop() || split('\\').pop() || path`
      // (returned the full path on Windows) with the cross-platform helper.
      const name = pathBasename(path) || path;
      const action = dispatch(createProject({ name, path, sourceType: 'local' }));
      const projectId = action.payload.id;
      dispatch(setActiveProject(projectId));
      // v1.0.23+ bug 003 — create a draft session so the user lands on
      // the session page immediately (not on the empty project view).
      store.dispatch(setDraftProjectId(projectId));
      store.dispatch(setActiveSession(null));
      setOpen(false);
    },
    [dispatch],
  );

  const handlePickExisting = useCallback(async () => {
    // ⭐ v1.0.33 fix-15 —— 走**单一出口** `pickDirectory()`：
    //   桌面端 = Tauri 原生 dialog；浏览器形态 = 走 gateway 的目录浏览器
    //   （sidecar 与浏览器**同机** ⇒ 能拿到**绝对路径**）。
    //   旧实现直接 import 原生插件 ⇒ 浏览器形态抛错且被 console.error 吞掉
    //   ⇒ 用户点下去**零反馈**。
    const selected = await pickDirectory({
      title: t('session.project.newMenu.title', '选择应用目录'),
    });
    if (selected) {
      await handleSelectPath(selected);
    }
  }, [handleSelectPath, t]);

  const confirmCreateEmpty = useCallback(async () => {
    const name = newName.trim();
    if (!name || creating) return;
    setCreating(true);
    try {
      // ⭐ v1.0.33 fix-17 —— 统一走 `getBlankProjectPath()`：
      //   ① 分隔符跟基路径一致（Windows ⇒ `\`，POSIX ⇒ `/`）——
      //      以前硬拼 `/`，Windows 上得到 `...\projects/名字`（用户实测）；
      //   ② 不再依赖 `@tauri-apps/api/path` 的 `join()` —— 那是**原生插件**
      //      ⇒ 浏览器形态直接抛错 ⇒「新建空白应用」在浏览器里必挂。
      const { getBlankProjectPath } = await import(
        '../../apps/project/services/projectDiscovery'
      );
      const projectPath = await getBlankProjectPath(name);
      const { invoke } = await import('@/services/tauri');
      await invoke('ensure_directory', { path: projectPath });
      const input: CreateProjectInput = { name, path: projectPath, sourceType: 'local' };
      const action = dispatch(createProject(input));
      const projectId = action.payload.id;
      dispatch(setActiveProject(projectId));
      // v1.0.23+ bug 003 — create a draft session so the user lands on
      // the session page immediately (not on the empty project view).
      store.dispatch(setDraftProjectId(projectId));
      store.dispatch(setActiveSession(null));
      setNaming(false);
      setNewName('');
      setOpen(false);
    } catch (err) {
      console.error('Failed to create project:', err);
    } finally {
      setCreating(false);
    }
  }, [newName, creating, dispatch]);

  const onCreateFromModal = useCallback(
    (input: CreateProjectInput) => {
      const action = dispatch(createProject(input));
      const projectId = action.payload.id;
      dispatch(setActiveProject(projectId));
      store.dispatch(setDraftProjectId(projectId));
      store.dispatch(setActiveSession(null));
      setShowCreateModal(false);
      setOpen(false);
    },
    [dispatch],
  );

  return (
    <div ref={containerRef} className="relative" data-testid="new-project-menu">
      {/* Same trigger-wrapper pattern as CreateProjectMenu — keep the
          host's button out of `<button>` nesting. */}
      <div
        role="button"
        aria-haspopup="menu"
        onClick={() => setOpen((o) => !o)}
        data-testid="new-project-trigger"
        className="contents"
      >
        {trigger}
      </div>

      {open && (
        <div
          className="absolute top-full right-0 mt-1 w-56 bg-claude-surface border border-claude-border rounded-lg shadow-xl z-50 p-2"
          data-testid="new-project-popover"
        >
          <div className="space-y-0.5">
            <button
              onClick={() => {
                setShowCreateModal(true);
              }}
              className="w-full text-left px-2 py-1.5 text-xs rounded hover:bg-claude-surfaceInset flex items-center gap-2"
              data-testid="new-project-empty"
            >
              <FolderPlusIcon className="w-3.5 h-3.5 shrink-0" />
              {t('session.project.newMenu.newBlank', '新建空白应用')}
            </button>
            <button
              onClick={handlePickExisting}
              className="w-full text-left px-2 py-1.5 text-xs rounded hover:bg-claude-surfaceInset flex items-center gap-2"
              data-testid="new-project-pick-existing"
            >
              <FolderOpenIcon className="w-3.5 h-3.5 shrink-0" />
              使用现有文件夹
            </button>
          </div>
        </div>
      )}

      <ProjectCreateModal
        open={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onCreate={onCreateFromModal}
      />
    </div>
  );
};
