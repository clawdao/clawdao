/**
 * CreateProjectMenu — v1.0.29-pi plan 23 stage 2
 *
 * Extracted from `ProjectDirSelector.tsx` so the same popover can be
 * reused both as the ChatInput's `<ProjectDirSelector />` trigger and
 * as the `+` button on the 项目 section header in `SessionSidebar`.
 *
 * Renders a trigger button (passed in by the host) plus a popover with:
 *  - existing project search + select
 *  - 新建空白项目 / 使用现有文件夹 / (无项目) 全局问答模式 三种操作
 *  - delete confirm modal
 *
 * The trigger is opaque to CreateProjectMenu — only the popover behaviour
 * is owned here. This keeps both callsites (header `+` and ChatInput
 * chip) in sync without duplicating 200 lines of popover/state code.
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector, useDispatch } from 'react-redux';
import type { AppDispatch } from '../../store';
import { store } from '../../store';
import { setDraftProjectId, setActiveSession } from '../../store/sessionSlice';
import {
  createProject,
  setActiveProject,
  selectActiveProjects,
  selectActiveProject,
} from '../../store/slices/project.slice';
import type { CreateProjectInput } from '../../apps/project/types';
import { performProjectDelete } from '../../apps/project/services/performProjectDelete';
import {
  DeleteProjectDialog,
  type DeleteChoice,
} from '../../apps/project/components/DeleteProjectDialog';
import { ProjectCreateModal } from '../../apps/project/components/ProjectCreateModal';
import { useProjectSettings } from '../../apps/project/components/ProjectSettingsHost';
import {
  MagnifyingGlassIcon,
  TrashIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  Cog6ToothIcon,
} from '@heroicons/react/24/outline';
import { pathBasename, displayProjectName } from '../../utils/pathBasename';
import { pickDirectory } from '../../services/fs/directoryPicker';

export interface CreateProjectMenuProps {
  /** Trigger that opens the popover when clicked. Anything goes. */
  trigger: React.ReactElement;
  /** Popover anchor className (e.g. `left-0` for full-width select, `-right-2` for header button). */
  popoverAlign?: 'left' | 'right';
}

const formatPath = (p: string) => {
  const parts = p.split('/').filter(Boolean);
  if (parts.length <= 2) return p;
  return `…/${parts.slice(-2).join('/')}`;
};

export const CreateProjectMenu: React.FC<CreateProjectMenuProps> = ({
  trigger,
  popoverAlign = 'left',
}) => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const activeProject = useSelector(selectActiveProject);
  const projects = useSelector(selectActiveProjects);
  // v1.0.32 — 打开应用设置弹窗全局唯一实例（Host 在 App 顶层）。
  // Chat 下拉 / Boss 页 / ProjectCard 只 hook 出同一个弹窗，不重写组件。
  const projectSettings = useProjectSettings();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [popoverUp, setPopoverUp] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);

  // Click-away closes the popover; also flips `popoverUp` so the popover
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
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  /**
   * ⭐ v1.0.34 / plan 094 W1 —— 选中「空间」。
   *
   * 「空间」**不是**一个 project 实体（不改后端、不新增应用），
   * 它表达的是「**不绑定任何应用，知识库 = 空间根目录**」这一个状态
   * ⇒ 实现就是**清空**全局 activeProject（回到默认态）。
   *
   * ⚠️ 这里曾有过一个「(无项目) 全局问答模式」项（v1.0.29 视觉走查删的，
   *    理由是"文案让人困惑"）。现在它被**明确命名**为「空间」并标了「默认」，
   *    语义不再是"无模式"，而是"默认知识库" ⇒ 困惑的根因（命名）被去掉了。
   */
  const handleSelectSpace = useCallback(() => {
    dispatch(setActiveProject(null));
    setOpen(false);
  }, [dispatch]);

  const handleSelectProject = useCallback(
    (path: string) => {
      const existing = projects.find((p) => p.path === path);
      if (existing) {
        dispatch(setActiveProject(existing.id));
      } else {
        // v1.0.30 — `path.split('/').pop() || path.split('\\').pop() || path`
        // returned the full path on Windows. Use the shared helper.
        const name = pathBasename(path) || path;
        const action = dispatch(createProject({ name, path, sourceType: 'local' }));
        dispatch(setActiveProject(action.payload.id));
      }
      setOpen(false);
    },
    [dispatch, projects]
  );

  const handlePickExisting = useCallback(async () => {
    // ⭐ v1.0.33 fix-15 —— 走**单一出口** `pickDirectory()`：
    //   桌面端 = Tauri 原生 dialog；浏览器形态 = 走 gateway 的目录浏览器
    //   （sidecar 与浏览器**同机** ⇒ 目录浏览器能拿到**绝对路径**）。
    //
    //   旧实现直接 `import('@tauri-apps/plugin-dialog')` ⇒ 浏览器形态必然抛错
    //   （原生插件不存在），而 catch 只 `console.error` ⇒ **用户零反馈**
    //   ⇒ 表现为「所有文件夹操作都没响应」。
    const selected = await pickDirectory({
      title: t('session.project.createMenu.title', '选择应用目录'),
    });
    if (selected) {
      handleSelectProject(selected);
    }
  }, [handleSelectProject, t]);

  // v1.0.27-pi（老板页应用列表加「打开」按钮）— 在系统文件管理器中
  // 打开该应用的目录（复用 ProjectCard「打开目录」同款
  // revealProjectInFinder，权限含在 opener:default）。
  const handleOpenProjectDir = useCallback(async (path: string) => {
    try {
      const { revealProjectInFinder } = await import('../../services/project/revealProjectInFinder');
      await revealProjectInFinder(path);
    } catch (err) {
      console.error('Failed to open project dir:', err);
    }
  }, []);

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
      dispatch(setActiveProject(action.payload.id));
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

  const handleDeleteChoose = useCallback(
    (choice: DeleteChoice) => {
      const project = projects.find((p) => p.path === deleteTarget);
      setDeleteTarget(null);
      if (project) {
        void performProjectDelete(dispatch, project, choice);
      }
    },
    [deleteTarget, projects, dispatch],
  );

  return (
    <div
      ref={containerRef}
      className="relative"
      data-testid="create-project-menu"
    >
      {/* v1.0.29-pi plan 23 stage 2 — wrap the host's trigger in a div
          that owns the click handler, so the trigger element itself
          (which may already be a button on the header — section header
          + button — or a span in the ChatInput chip) doesn't end up
          nested inside a button. */}
      <div
        role="button"
        aria-haspopup="menu"
        onClick={() => setOpen((o) => !o)}
        data-testid="create-project-trigger"
        className="contents"
      >
        {trigger}
      </div>

      {open && (
        <div
          className={`absolute ${
            popoverAlign === 'right' ? 'right-0' : 'left-0'
          } w-72 bg-claude-surface border border-claude-border rounded-lg shadow-xl z-50 p-2 ${
            popoverUp ? 'bottom-full mb-1' : 'top-full mt-1'
          }`}
          data-testid="create-project-popover"
        >
          <div className="relative mb-2">
            <MagnifyingGlassIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-claude-textSecondary" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('session.project.createMenu.searchPlaceholder', '搜索应用...')}
              className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-claude-surfaceInset border border-claude-border rounded focus:outline-none focus:border-claude-accent text-claude-text placeholder-claude-textSecondary"
              data-testid="create-project-search"
            />
          </div>

          <div className="max-h-48 overflow-y-auto space-y-0.5 mb-2">
            {/* ⭐ v1.0.34 / plan 094 W1 —— 「空间」置顶 = 默认知识库。
                （用户批注 ①：默认把「空间」作为我的知识库。） */}
            <div
              className={`flex items-center gap-2 px-2 py-1.5 rounded cursor-pointer transition-colors ${
                !activeProject
                  ? 'bg-claude-accent/10 text-claude-accent'
                  : 'hover:bg-claude-surfaceInset text-claude-text'
              }`}
              onClick={handleSelectSpace}
              data-testid="create-project-item-space"
            >
              <div className="flex items-center gap-2 min-w-0">
                <FolderOpenIcon className="w-3.5 h-3.5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs truncate">
                    {t('session.project.createMenu.spaceLabel', '空间')}
                  </div>
                  <div className="text-[10px] text-claude-textSecondary truncate">
                    {t('session.project.createMenu.spaceHint', '知识库根目录')}
                  </div>
                </div>
              </div>
              {!activeProject && (
                <span className="text-[9.5px] px-1.5 py-px rounded bg-claude-accent/15 text-claude-accent font-semibold shrink-0">
                  {t('session.project.createMenu.spaceDefault', '默认')}
                </span>
              )}
            </div>
            <div className="border-t border-claude-borderLight my-1" />
            {projects
              .filter(
                (p) =>
                  !query ||
                  p.name.toLowerCase().includes(query.toLowerCase()) ||
                  p.path.toLowerCase().includes(query.toLowerCase())
              )
              .map((project) => (
                <div
                  key={project.id}
                  className={`flex items-center justify-between px-2 py-1.5 rounded cursor-pointer transition-colors group ${
                    activeProject?.id === project.id
                      ? 'bg-claude-accent/10 text-claude-accent'
                      : 'hover:bg-claude-surfaceInset text-claude-text'
                  }`}
                  onClick={() => handleSelectProject(project.path)}
                  data-testid={`create-project-item-${project.id}`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <FolderOpenIcon className="w-3.5 h-3.5 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs truncate">{displayProjectName(project)}</div>
                      <div className="text-[10px] text-claude-textSecondary truncate">
                        {formatPath(project.path)}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleOpenProjectDir(project.path);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 hover:text-claude-accent transition-opacity"
                      title={t('session.openDir', '打开目录')}
                      data-testid={`create-project-open-${project.id}`}
                    >
                      <FolderOpenIcon className="w-3.5 h-3.5" />
                    </button>
                    {/* v1.0.32 — 链入设置弹窗全局唯一实例（与 ProjectsPage
                      共用）。同一应用 × 不同入口 → 同一个弹窗。 */}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpen(false);
                        projectSettings.openForProject(project);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 hover:text-claude-accent transition-opacity"
                      title={t('project.settings.title', '应用设置')}
                      data-testid={`create-project-settings-${project.id}`}
                    >
                      <Cog6ToothIcon className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteTarget(project.path);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 hover:text-red-500 transition-opacity"
                      data-testid={`create-project-delete-${project.id}`}
                    >
                      <TrashIcon className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            {projects.length === 0 && !query && (
              <div className="text-[10px] text-claude-textSecondary text-center py-4">
                {t('session.project.createMenu.emptyAll', '暂无应用。新建一个或选择现有文件夹。')}
              </div>
            )}
            {projects.length > 0 &&
              query &&
              projects.filter((p) => p.name.toLowerCase().includes(query.toLowerCase()))
                .length === 0 && (
                <div className="text-[10px] text-claude-textSecondary text-center py-2">
                  {t('session.project.createMenu.emptyMatch', '未找到匹配应用')}
                </div>
              )}
          </div>

          <div className="border-t border-claude-borderLight pt-2 space-y-0.5">
            <button
              onClick={() => {
                setShowCreateModal(true);
              }}
              className="w-full text-left px-2 py-1.5 text-xs rounded hover:bg-claude-surfaceInset flex items-center gap-2"
              data-testid="create-project-empty"
            >
              <FolderPlusIcon className="w-3.5 h-3.5 shrink-0" />
              {t('session.project.createMenu.newBlank', '新建空白应用')}
            </button>
            <button
              onClick={handlePickExisting}
              className="w-full text-left px-2 py-1.5 text-xs rounded hover:bg-claude-surfaceInset flex items-center gap-2"
              data-testid="create-project-pick-existing"
            >
              <FolderOpenIcon className="w-3.5 h-3.5 shrink-0" />
              使用现有文件夹
            </button>
            {/* v1.0.29-pi visual review 2026-07-19 — keep only the two
                actions above; the previous "(无项目) 全局问答模式"
                cleared the global active project, which the user
                flagged as confusing for this popover (the section
                header `+` button + ChatInput chip both want the same
                minimal menu). ActiveProject clear is still available via
                `<ProjectDirSelector />`'s pre-existing code path if
                needed. */}
          </div>
        </div>
      )}

      <ProjectCreateModal
        open={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onCreate={onCreateFromModal}
      />

      {deleteTarget && (
        <DeleteProjectDialog
          projectName={
            displayProjectName(projects.find((p) => p.path === deleteTarget)) ||
            formatPath(deleteTarget)
          }
          projectPath={deleteTarget}
          onChoose={handleDeleteChoose}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
};
