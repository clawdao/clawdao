import React, { useEffect, useCallback } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { AppDispatch } from '../../store';
import { FolderOpenIcon } from '@heroicons/react/24/outline';
import {
  selectFileScopeState,
  loadDirectory,
  setActiveScope,
  setViewMode,
  setPreviewFile,
  setPreviewFullscreen,
  activatePreviewTab,
  closePreviewTab,
  closeOtherPreviewTabs,
  closeAllPreviewTabs,
  setRootPath,
  setCurrentPath,
  navigateUp,
  toggleFileSelection,
  selectAllFiles,
  clearSelection,
  toggleExpandedDir,
  clearError,
  restoreWorkspace,
  type FileScope,
  type FileScopeState,
  type FileViewMode,
} from '../../store/slices/file.slice';
import type { RootState } from '../../store';
import {
  readFilePreviewPrefs,
  type FilePreviewPrefs,
} from '../../services/filePreview/previewTabs';
import { DirectoryTree } from './DirectoryTree';
import { ResizableTreePanel } from './ResizableTreePanel';
import { PreviewPanel } from './PreviewPanel';
import { GoToInput } from './GoToInput';
import { RootFolderSelector } from './RootFolderSelector';
import { BatchToolbar } from './FileOperations/BatchToolbar';
import { QuickSwitcher, type QuickCommand } from './QuickSwitcher';
import FileManagerToolbar from './FileManagerToolbar';
import { pathBasename } from '../../utils/pathBasename';
import { CreateEntryDialog } from './FileOperations/CreateEntryDialog';
// ⭐ v1.0.38 / plan 166 W0-4 —— 垃圾箱面板（删除不再永久，30 天内可还原）
import { TrashPanel } from './FileOperations/TrashPanel';
// ⭐ 2026-12-06 用户批注 —— 工具条垃圾箱数字徽标的数据源（渲染侧唯一出口）
import { listTrash } from '../../services/space/trash';
// ⭐ v1.0.38 / plan 166 W1-3 —— 空间右栏（大纲 / 反向链接 / 出链 / 标签）。
//   D9 裁决：并入文件树视图的右栏，不另开视图。**只在 space scope 挂**
//   （索引永远只对空间根生效，拿「当前应用」的文件去问只会得到「未索引」）。
import SpaceInfoPanel from './SpaceInfoPanel';
// ⭐ v1.0.38 / plan 166 W1-5 —— 图谱浏览模式
import SpaceGraphView from './SpaceGraphView';
// ⭐ v1.0.38 / plan 166 §4.26 —— 整理面板（L1 规则层 + L4 AI 提案合并；状态机：待处理/已保留/已删除）
import SpaceTidyPanel from './SpaceTidyPanel';
import { revealPendingPathInScope } from '../../services/appDock/revealInDock';
import { agentRouter } from '../../services/agentRouter';
import { invoke } from '../../services/tauri';
import { useFsScope } from '../../services/fsScope';
import GuideHelpButton from '../onboarding/GuideHelpButton';
// ⭐ v1.0.37 / plan 157 —— 本页的右键菜单 + 快捷键收编到统一注册表。
import { usePageContextMenu } from '../../features/contextMenu/usePageContextMenu';
import { useShortcutAction } from '../../features/keyboard/useShortcutAction';

/* ------------------------------------------------------------------ */
/* FileScopeContext                                                    */
/* ------------------------------------------------------------------ */

/**
 * The FileManager renders inside two different surfaces in v1.0.29:
 * the dedicated `activeView === 'files'` page and the App Right
 * Dock's "空间" / "当前应用" tab. To prevent the two instances from
 * clobbering each other (the legacy single-scope design had this
 * exact bug — see ADR-039 §C3), every child component that reads
 * or writes the file slice reads its `scope` from this context
 * instead of from the global `activeScope`.
 *
 * `null` means "no scope bound" (e.g. tests that mount the file
 * children in isolation). Children that need a scope fall back
 * to `'space'` in that case — `space` is the canonical default
 * and matches the dedicated files page.
 */
const FileScopeContext = React.createContext<FileScope | null>(null);

export function useFileScope(): FileScope {
  return React.useContext(FileScopeContext) ?? 'space';
}

/**
 * Scope-bound equivalent of `useSelector(selectFileState)`.
 *
 * Every `FileManager` child MUST read its state through this
 * hook. `selectFileState` projects `state.file.activeScope` — a
 * global that `FileManager` overwrites in a mount effect — so a
 * child reading it renders whichever scope mounted *last*, not
 * the scope its own `FileManager` was given. That is the whole
 * "dock 里刷新/新建/删除点了没反应" bug: the reducer wrote the
 * right slot, the tree read the other one.
 */
export function useFileScopeState(): FileScopeState {
  const scope = useFileScope();
  return useSelector(selectFileScopeState(scope));
}

/**
 * v1.0.33 / fix-51 —— 文件预览多标签页偏好。
 *
 * 从 `AppSettings.filePreview` 读（设置面板写入），缺字段 / 设置还没加载 /
 * 测试里没挂 settings slice 一律回落默认值（**开启**、上限 10）。
 * ⭐ 两个 primitive 分开订阅：只在开关或上限真的变化时重渲染。
 */
export function usePreviewTabPrefs(): FilePreviewPrefs {
  const tabsEnabled = useSelector((state: RootState) =>
    readFilePreviewPrefs(state.settings?.settings).tabsEnabled,
  );
  const maxTabs = useSelector((state: RootState) =>
    readFilePreviewPrefs(state.settings?.settings).maxTabs,
  );
  return { tabsEnabled, maxTabs };
}

/**
 * Bound-scope file action helpers. Wraps every file-slice action
 * with the current `useFileScope()` so child components don't
 * each have to thread the scope through every dispatch. The
 * legacy single-scope `dispatch(setCurrentPath(path))` pattern
 * silently became a no-op in W2 (the action expects a
 * `{ scope, path }` payload), so any component still using the
 * bare form is broken; `useFileActions` is the supported path.
 *
 * Note: `loadDirectory` is also exposed as a thunk; the helper
 * accepts the same `path` arg and threads `scope` through.
 */
export function useFileActions() {
  const dispatch = useDispatch<AppDispatch>();
  const scope = useFileScope();
  // v1.0.33 / fix-51 —— reducer 不能反向读 settings slice，所以由这里把
  // 当前偏好随 action 传下去（开关 = 新建标签 or 替换；上限 = 淘汰阈值）。
  const prefs = usePreviewTabPrefs();
  return {
    setCurrentPath: React.useCallback(
      (path: string) => dispatch(setCurrentPath({ scope, path })),
      [dispatch, scope],
    ),
    setRootPath: React.useCallback(
      (path: string) => dispatch(setRootPath({ scope, path })),
      [dispatch, scope],
    ),
    navigateUp: React.useCallback(() => dispatch(navigateUp(scope)), [dispatch, scope]),
    /**
     * 打开/切到一个文件。⭐ fix-51 —— 传 `prefs`：开启多标签时**追加**
     * 一个标签（同路径复用），关闭时退化成单文件预览（旧行为）。
     */
    setPreviewFile: React.useCallback(
      (file: import('../../store/slices/file.slice').FsEntry | null) =>
        dispatch(setPreviewFile({ scope, file, prefs })),
      [dispatch, scope, prefs.maxTabs, prefs.tabsEnabled],
    ),
    /** 点标签：切到该文件（顺序不变）。 */
    activatePreviewTab: React.useCallback(
      (path: string) => dispatch(activatePreviewTab({ scope, path })),
      [dispatch, scope],
    ),
    /** 关一个标签（关当前标签时自动激活相邻标签）。 */
    closePreviewTab: React.useCallback(
      (path: string) => dispatch(closePreviewTab({ scope, path })),
      [dispatch, scope],
    ),
    closeOtherPreviewTabs: React.useCallback(
      (path: string) => dispatch(closeOtherPreviewTabs({ scope, path })),
      [dispatch, scope],
    ),
    closeAllPreviewTabs: React.useCallback(
      () => dispatch(closeAllPreviewTabs(scope)),
      [dispatch, scope],
    ),
    setPreviewFullscreen: React.useCallback(
      (fullscreen: boolean) => dispatch(setPreviewFullscreen({ scope, fullscreen })),
      [dispatch, scope],
    ),
    setViewMode: React.useCallback(
      (mode: FileViewMode) => dispatch(setViewMode({ scope, mode })),
      [dispatch, scope],
    ),
    toggleFileSelection: React.useCallback(
      (path: string) => dispatch(toggleFileSelection({ scope, path })),
      [dispatch, scope],
    ),
    selectAllFiles: React.useCallback(
      () => dispatch(selectAllFiles(scope)),
      [dispatch, scope],
    ),
    clearSelection: React.useCallback(() => dispatch(clearSelection(scope)), [dispatch, scope]),
    toggleExpandedDir: React.useCallback(
      (dir: string) => dispatch(toggleExpandedDir({ scope, dir })),
      [dispatch, scope],
    ),
    clearError: React.useCallback(() => dispatch(clearError(scope)), [dispatch, scope]),
    loadDirectory: React.useCallback(
      (args: { rootPath: string; path: string }) =>
        dispatch(loadDirectory({ scope, ...args })),
      [dispatch, scope],
    ),
  };
}

export const FileScopeProvider = FileScopeContext.Provider;

/**
 * embedded — 2026-09-10 老板页「文件夹」模式内嵌（BossPreviewPanel）：
 *   收起全局工具（RootFolderSelector / GoToInput / 上传）—— root 由
 *   main-stage 在点「文件夹」时 dispatch 锁到绑定项目路径。
 *   其余（阅读/文件视图、新建、RichEditor 编辑）与「空间」完全一致，
 *   两边共享同一份 file.slice，状态实时同步。
 *
 *   2026-09-10 (W2) — `scope` prop lifts the file state into a
 *   per-instance slot. Two `FileManager` instances may be mounted
 *   at the same time (e.g. dock "空间" + dedicated files view)
 *   and the `scope` keeps them on disjoint state.
 */
export interface FileManagerProps {
  embedded?: boolean;
  /**
   * Which file scope this `FileManager` reads / writes. Defaults
   * to `'space'`. The dedicated `activeView === 'files'` page
   * uses `'space'`; the App Right Dock's "当前应用" tab uses
   * `'current-app'`. Multiple `FileManager`s with different
   * scopes can be mounted simultaneously without cross-talk.
   */
  scope?: FileScope;
}

const FileManager: React.FC<FileManagerProps> = ({
  embedded = false,
  scope = 'space',
}) => {
  const dispatch = useDispatch<AppDispatch>();
  const s = useSelector(selectFileScopeState(scope));
  const {
    rootPath, currentPath, viewMode, loading, previewFile, previewFullscreen,
    selectedFiles, entries,
  } = s;
  // v1.0.30 收尾 — 根目录一换就把它加进 `tauri-plugin-fs` scope。静态
  // `fs:scope` 白名单不含用户自己的项目目录，于是「树里能看见、拖出来
  // 就不动」：拖图片进输入框没附件、拖动文件移动失败。deny list 优先
  // 判定，`.ssh` / `.aws` / `.gnupg` 依旧不可达。见 services/fsScope.ts。
  useFsScope(rootPath);
  const [quickSwitcherOpen, setQuickSwitcherOpen] = React.useState(false);
  // ⭐ plan 166 W0-4 —— 垃圾箱面板开关
  const [trashOpen, setTrashOpen] = React.useState(false);
  // ⭐ 2026-12-06 用户批注 —— 垃圾箱数字徽标：有内容显示灰色数字，空的不显示。
  //    `null` = 还没查到（也不显示，避免把「没查到」伪装成「是空的」）。
  const [trashCount, setTrashCount] = React.useState<number | null>(null);
  const refreshTrashCount = React.useCallback(async () => {
    if (!rootPath) {
      setTrashCount(null);
      return;
    }
    try {
      const r = await listTrash(rootPath);
      setTrashCount(r.count);
    } catch {
      // 拉不到就保持上一个值（null ⇒ 不显示），不打扰用户
    }
  }, [rootPath]);
  React.useEffect(() => {
    void refreshTrashCount();
  }, [refreshTrashCount, trashOpen]);
  // ⭐ 单一机制：任何改动的终点都是 loadDirectory ⇒ entries 变了就顺手刷徽标
  //   （删除 / 整理接受 / 还原 / 清空全都覆盖，不用在每个入口单独埋）。
  const entriesStamp = s.entries;
  React.useEffect(() => {
    void refreshTrashCount();
  }, [entriesStamp, refreshTrashCount]);
  // ⭐ plan 166 W1-3 —— 空间右栏开关（默认收起：不改变既有布局，用户点了才出现）
  const [infoOpen, setInfoOpen] = React.useState(false);
  // ⭐ plan 166 §4.26 —— 整理面板开关（规则层 + AI 提案合并后的唯一入口）
  const [tidyOpen, setTidyOpen] = React.useState(false);
  const [createKind, setCreateKind] = React.useState<'file' | 'folder' | null>(null);
  // 右键某个文件夹时点名要建在它里面；null = 没点名，按选中/当前目录推断。
  const [createParent, setCreateParent] = React.useState<string | null>(null);

  /**
   * 「新建」建到哪个目录。优先级：
   *
   *   1. 右键菜单点名的那个文件夹
   *   2. 当前**唯一选中**的文件夹
   *   3. `currentPath`
   *
   * 之前只有 (3)，而阅读视图（默认）里单击文件夹只是展开、不进目录，
   * `currentPath` 一直停在 '.'，所以新建永远落在根目录 —— 用户看到的
   * 就是"只能在根目录下创建"。
   *
   * (2) 只在被选中的路径**确实出现在当前目录列表里且是文件夹**时生效：
   * `selectedFiles` 里只有路径字符串，(1) 那条路（右键）不需要猜。
   */
  const createParentDir = React.useMemo(() => {
    if (createParent !== null) return createParent;
    if (selectedFiles.length === 1) {
      const sel = selectedFiles[0];
      if (entries.find((e) => e.path === sel)?.is_dir) return sel;
    }
    return currentPath;
  }, [createParent, selectedFiles, entries, currentPath]);

  // 工具条入口不带父目录（走选中/当前目录推断）；右键入口点名父目录。
  const openCreateDialog = React.useCallback(
    (kind: 'file' | 'folder', parentDir: string | null = null) => {
      setCreateParent(parentDir);
      setCreateKind(kind);
    },
    [],
  );
  // 2026-09-10 hotfix-12: the refresh button used to look
  // dead because the spinner relied on the redux `loading`
  // flag, which only flips true for a few ms while the
  // `list_directory` invoke round-trips — fast enough that
  // the user can't see the spin. Track a local "refreshing"
  // boolean that stays true for a minimum 250ms after click
  // so the user always sees feedback. Also `disabled` the
  // button when `rootPath` is empty (nothing to refresh —
  // the click would be a no-op that the user reports as
  // "button doesn't respond").
  const [refreshing, setRefreshing] = React.useState(false);
  const refreshTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => {
    return () => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, []);
  const handleRefresh = () => {
    if (!rootPath) return;
    if (refreshing) return;
    setRefreshing(true);
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    dispatch(loadDirectory({ scope, rootPath, path: currentPath }));
    // Clear after the round-trip finishes (or 250ms minimum
    // so the spinner is visible even on a sub-50ms invoke).
    const startedAt = Date.now();
    const waitForIdle = () => {
      if (!loading && Date.now() - startedAt >= 250) {
        setRefreshing(false);
        return;
      }
      refreshTimer.current = setTimeout(waitForIdle, 60);
    };
    refreshTimer.current = setTimeout(waitForIdle, 250);
  };
  const isSpinning = loading || refreshing;
  /**
   * ⭐ plan 166 W1-3 —— 从右栏点一条反向链接 / 出链 ⇒ 打开那个文件。
   * 复用 `revealPendingPathInScope`（单一机制：进父目录 + 塞预览）。
   */
  const openFileByRelPath = useCallback(
    (relPath: string) => {
      // ⭐ 2026-12-06 真机事故（plan 166 §4.23）：图谱模式下点节点「没反应」。
      //   根因不是事件（sigma clickNode 正常触发、setPreviewFile 正常 dispatch），
      //   而是 content area 在 graph 模式**只挂 SpaceGraphView、不挂 PreviewPanel** ——
      //   previewFile 有值却没人渲染。所有「按相对路径打开」的入口（图谱节点 /
      //   反向链接 / 整理面板）共用本函数，在这里统一先切回阅读模式（单一机制）。
      if (viewMode === 'graph') dispatch(setViewMode({ scope, mode: 'reader' }));
      if (!rootPath) return;
      const abs = `${rootPath.replace(/[\\/]+$/, '')}/${relPath}`;
      void revealPendingPathInScope({
        absPath: abs,
        root: rootPath,
        scope,
        reveal: 'preview',
        dispatch: (a) => dispatch(a as never),
      });
    },
    [rootPath, scope, dispatch, viewMode],
  );
  /** v1.0.33 / fix-35 —— 预览全屏时收起文件管理器自己的工具条/批量条。 */
  const showFileManagerChrome = !(previewFullscreen && previewFile);

  // ⭐ plan 166 W1-5 —— 图谱只对空间根有效（链接图来自只对空间根生效的索引）。
  //   别的 scope 若拿到 'graph'（例如从持久化状态恢复），退化成阅读视图，
  //   而不是给用户渲染一张必然为空的图。
  const effectiveViewMode: FileViewMode =
    viewMode === 'graph' && scope !== 'space' ? 'reader' : viewMode === 'dual-pane' ? 'reader' : viewMode;

  /**
   * ⭐ plan 166 W1-5 —— 命令面板的「命令」类：本页工具条上能做的事。
   * ⚠️ 标签 / 图谱 / 信息 / 语义 只在 `space` scope 给（它们都只对空间根生效），
   * 否则用户点了会得到「未索引」而不是有用的结果。
   */
  const quickCommands = React.useMemo<QuickCommand[]>(() => {
    const list: QuickCommand[] = [
      { id: 'new-file', label: '新建文件', hint: '在当前目录', run: () => openCreateDialog('file') },
      { id: 'new-folder', label: '新建文件夹', run: () => openCreateDialog('folder') },
      { id: 'refresh', label: '刷新', run: handleRefresh },
      { id: 'trash', label: '打开垃圾箱', hint: '30 天内可还原', run: () => setTrashOpen(true) },
    ];
    if (scope === 'space') {
      list.push(
        {
          id: 'info',
          label: '打开信息右栏',
          hint: '大纲 / 反向链接 / 标签',
          run: () => setInfoOpen(true),
        },
        {
          id: 'view-graph',
          label: viewMode === 'graph' ? '回到阅读视图' : '切换到图谱视图',
          hint: '空间链接图',
          run: () => dispatch(setViewMode({ scope, mode: viewMode === 'graph' ? 'reader' : 'graph' })),
        },
      );
    }
    return list;
  }, [scope, dispatch, openCreateDialog, handleRefresh, viewMode]);

  // Keep the legacy `activeScope` marker pointed at the last
  // FileManager the user actually looked at. Nothing inside
  // FileManager reads it any more — children go through
  // `useFileScopeState()` — but `selectFileState` (still used by
  // `ProductLink`) projects it, so we keep it meaningful.
  //
  // 2026-09-10 — this used to be load-bearing: children read the
  // `selectFileState` projection, so whichever FileManager
  // mounted last decided what *every* tree on screen displayed.
  // Two of them alive at once (boss page 「文件夹」 preview +
  // dock 「当前应用」) meant the dock's refresh / create / delete
  // wrote the right slot and rendered the other one.
  useEffect(() => {
    dispatch(setActiveScope(scope));
  }, [dispatch, scope]);

  // Initialize workspace on mount, or restore previously saved
  // path. Only the `space` scope participates in the
  // restore-workspace flow — `current-app` always takes its root
  // from the bound project, not from the Tauri store.
  useEffect(() => {
    if (!rootPath) {
      if (scope === 'space') {
        dispatch(restoreWorkspace());
      }
      return;
    }
    dispatch(loadDirectory({ rootPath, path: currentPath, scope }));
    if (scope === 'space') {
      agentRouter.startFileWatcher(rootPath);
    }
  }, [dispatch, rootPath, currentPath, scope]);

  // Cmd/Ctrl+P (or Cmd/Ctrl+O) opens the Obsidian-style quick
  // switcher. Only on the `space` scope; the dock's per-app file
  // tab is too narrow for the quick switcher to be useful.
  //
  // ⭐ v1.0.37 / plan 157 —— 原来是自己挂 `window` 监听；现在收编到
  //   **统一快捷键注册表**（`features/keyboard`）⇒ 派发只有一条路，
  //   而且这两个键可以在「系统设置 › 快捷键」里改。
  const openQuickSwitcher = useCallback(() => setQuickSwitcherOpen(true), []);
  useShortcutAction(
    'space.quickSwitcher',
    openQuickSwitcher,
    scope === 'space' && !!rootPath,
  );
  useShortcutAction('space.quickOpen', openQuickSwitcher, scope === 'space' && !!rootPath);

  // ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
  //   id 带 scope ⇒ 「空间」页与右栏「当前应用」里那个 FileManager
  //   **各注册各的**（注册表按 id 存 ⇒ 同 id 会互相顶掉）。
  const rootRef = React.useRef<HTMLDivElement>(null);
  usePageContextMenu(rootRef, {
    id: `files.${scope}`,
    items: [
      {
        id: 'files.newFile',
        label: '新建文件',
        icon: 'newFile',
        disabled: !rootPath,
        onSelect: () => openCreateDialog('file'),
      },
      {
        id: 'files.newFolder',
        label: '新建文件夹',
        icon: 'newFolder',
        disabled: !rootPath,
        onSelect: () => openCreateDialog('folder'),
      },
      {
        id: 'files.refresh',
        label: '刷新',
        icon: 'refresh',
        separatorBefore: true,
        disabled: !rootPath,
        onSelect: handleRefresh,
      },
    ],
  });

  const handleCreateEntry = useCallback(
    async (name: string) => {
      if (!rootPath) return;
      const target = createParentDir === '.' ? name : `${createParentDir}/${name}`;
      if (createKind === 'file') {
        await invoke('write_text_file', { root: rootPath, path: target, content: '' });
        dispatch(loadDirectory({ rootPath, path: currentPath, scope }));
        dispatch(setPreviewFile({
          scope,
          file: {
            name,
            path: target,
            is_dir: false,
            size: 0,
            modified_at: new Date().toISOString(),
            extension: name.includes('.') ? name.split('.').pop() || null : null,
          },
        }));
      } else {
        await invoke('create_directory', { root: rootPath, path: target });
        dispatch(loadDirectory({ rootPath, path: currentPath, scope }));
      }
    },
    [createKind, createParentDir, dispatch, rootPath, scope]
  );

  // If rootPath is empty AND this is the `space` scope, show
  // the root folder selector. The `current-app` scope never
  // shows the root selector — its root is always the bound
  // app's `project.path`; an empty root means "no app bound"
  // and is handled by `CurrentAppTab` (the empty-state copy),
  // not by `FileManager`.
  if (!rootPath) {
    if (scope === 'current-app') {
      return (
        <div ref={rootRef} className="h-full bg-claude-bg flex items-center justify-center px-4">
          <div className="text-center text-claude-textTertiary text-sm">
            {/* No-op shell: CurrentAppTab wraps FileManager and
                already shows the empty state when no app is
                bound, so this branch is normally invisible. The
                copy here is a safety net for test harnesses. */}
            等待当前应用…
          </div>
        </div>
      );
    }
    return (
      <div ref={rootRef} className="h-full bg-claude-bg flex items-center justify-center">
        <div className="text-center">
          <FolderOpenIcon className="w-16 h-16 mx-auto text-claude-textSecondary mb-4" />
          <h2 className="text-lg font-medium text-claude-text mb-2">文件管理</h2>
          <p className="text-sm text-claude-textSecondary mb-6">
            选择一个工作目录来管理 agent 产生的文件
          </p>
          <RootFolderSelector />
        </div>
      </div>
    );
  }

  return (
    <FileScopeProvider value={scope}>
      <div ref={rootRef} className="h-full bg-claude-bg flex flex-col" data-preview-fullscreen={previewFullscreen && previewFile ? 'true' : 'false'}>
        {/* v1.0.33 / fix-35 —— 预览全屏时把**文件管理器自己的**工具条与批量条
            一并收起：用户要的是「占满文件管理器的整个区域」，不是「在文件
            管理器里再切一刀」。宿主（CurrentAppTab）同时会收起应用头，见
            CurrentAppTab.tsx 的同名注释。 */}
        {showFileManagerChrome && (
          <FileManagerToolbar
            embedded={embedded}
            scope={scope}
            rootPath={rootPath}
            viewMode={effectiveViewMode}
            isSpinning={isSpinning}
            infoOpen={infoOpen}
            trashCount={trashCount}
            tidyOpen={tidyOpen}
            onOpenFileByRelPath={openFileByRelPath}
            onSetViewMode={(mode) => dispatch(setViewMode({ scope, mode }))}
            onToggleInfo={() => setInfoOpen((v) => !v)}
            onToggleOrganize={() => setTidyOpen((v) => !v)}
            onOpenTrash={() => setTrashOpen(true)}
            onRefresh={handleRefresh}
          />
        )}

        {/* Batch operations toolbar */}
        {showFileManagerChrome && <BatchToolbar />}

        {/* ⭐ plan 166 W0-4 —— 垃圾箱面板 */}
        {trashOpen && rootPath && (
          <TrashPanel
            rootPath={rootPath}
            onClose={() => setTrashOpen(false)}
            onChanged={() => {
              if (rootPath) dispatch(loadDirectory({ rootPath, path: currentPath, scope }));
            }}
          />
        )}

        {/* ⭐ plan 166 §4.26 —— 整理面板（只在 space scope：规则与提案都只对空间根生效） */}
        {scope === 'space' && tidyOpen && rootPath && (
          <SpaceTidyPanel
            rootPath={rootPath}
            onClose={() => setTidyOpen(false)}
            onChanged={() => {
              dispatch(loadDirectory({ rootPath, path: currentPath, scope }));
            }}
            onOpenFile={openFileByRelPath}
            onOpenTrash={() => setTrashOpen(true)}
          />
        )}

        {/* Content area */}
        <div className="flex-1 flex overflow-hidden">
          {previewFullscreen && previewFile ? (
            /* Fullscreen preview — hide everything else.
               h-full 让 PreviewPanel 拿到父容器高度,RichEditor 内部 100% 填满。 */
            <div className="flex-1 h-full overflow-hidden" data-testid="file-preview-fullscreen">
              <PreviewPanel />
            </div>
          ) : effectiveViewMode === 'graph' ? (
            /* ⭐ plan 166 W1-5 —— 图谱浏览模式（只在 space scope 可达，见 effectiveViewMode） */
            <SpaceGraphView rootPath={rootPath} onOpenFile={openFileByRelPath} />
          ) : (
            /* ⭐ 2026-12-06 批注：文件模式及其功能已删，只剩阅读模式（与图谱）。 */
            <>
              {/* Obsidian 式：目录 + 文件合一的文件树。
                  ⭐ v1.0.33 / fix-47 —— 目录区**可拖拽调宽**，窄了会折叠成
                  竖排窄条，拖回来即可复原。 */}
              <ResizableTreePanel storageKey={`clawdao:fileManager:treeWidth:${scope}`}>
                {(panelState) => (
                  <DirectoryTree
                    onCreateRequest={openCreateDialog}
                    panelWidth={panelState.width}
                  />
                )}
              </ResizableTreePanel>
              {/* 中间整块留给文档渲染/编辑 */}
              <div className="flex-1 overflow-hidden" data-guide-id="files.preview">
                <PreviewPanel />
              </div>
            </>
          )}
          {/* ⭐ plan 166 W1-3 —— 空间右栏（只在 space scope；
              预览全屏时收起 —— 与 showFileManagerChrome 同一口径） */}
          {scope === 'space' && infoOpen && showFileManagerChrome && (
            <SpaceInfoPanel
              rootPath={rootPath}
              filePath={previewFile && !previewFile.is_dir ? previewFile.path : null}
              onClose={() => setInfoOpen(false)}
              onOpenFile={openFileByRelPath}
            />
          )}
        </div>

        {/* Quick switcher overlay */}
        {quickSwitcherOpen && (
          <QuickSwitcher
            onClose={() => setQuickSwitcherOpen(false)}
            commands={quickCommands}
          />
        )}
        {createKind && (
          <CreateEntryDialog
            kind={createKind}
            defaultName={createKind === 'file' ? '未命名.md' : '新建文件夹'}
            targetLabel={
              createParentDir === '.'
                ? (pathBasename(rootPath) || '工作区根目录')
                : createParentDir
            }
            onConfirm={handleCreateEntry}
            onCancel={() => { setCreateKind(null); setCreateParent(null); }}
          />
        )}
      </div>
    </FileScopeProvider>
  );
};

export default FileManager;
