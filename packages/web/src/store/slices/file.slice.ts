import { createSlice, createAsyncThunk, createSelector, type PayloadAction } from '@reduxjs/toolkit';
import { invoke } from '../../services/tauri';
import type { RootState } from '../index';
// ⭐ plan 166 W0-8 —— 空间根的真值在 sidecar；启动解析（sidecar 优先 + 一次性迁移
//   + 旧回落）统一在 `services/space/bootSpaceRoot.ts`，本 slice 不再碰
//   Tauri `workspaceRoot`（读点归零，守卫 space-root-single-source.test.ts 盯着）。
import { resolveBootSpaceRoot } from '../../services/space/bootSpaceRoot';
import type { FilePreviewPrefs } from '../../services/filePreview/previewTabs';
import {
  activateTabInScope,
  applyDeleteToScope,
  applyRenameToTabs,
  closeAllTabsInScope,
  closeOtherTabsInScope,
  closeTabInScope,
  openPreviewTab,
  type PreviewTab,
} from './filePreviewTabs';

/** 标签页数据结构与状态变换的实现在 `filePreviewTabs.ts`；这里只 re-export 类型。 */
export type { PreviewTab } from './filePreviewTabs';

export interface FsEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified_at: string;
  extension: string | null;
}

export interface FsEntryWithProvenance extends FsEntry {
  sourceAgent?: string;
  sourceAgentName?: string;
  sourceSessionId?: string;
  sourceSessionTitle?: string;
  sourceDetectedAt?: string;
  sourceType?: string;
}

/* ------------------------------------------------------------------ */
/* File scope (W2 / plan fix-01)                                       */
/* ------------------------------------------------------------------ */

/**
 * A "file scope" is an independent file-browsing context with its
 * own root, current directory, selection, expanded dirs, preview
 * file, and view mode. Two scopes are recognised:
 *
 *   - `space`       — the dedicated files view (activeView ===
 *                     'files') AND the App Right Dock's "空间"
 *                     tab. Both share the same `scopes.space`
 *                     state so toggling between the dock and the
 *                     files page preserves browsing position.
 *   - `current-app` — the App Right Dock's "当前应用" tab. The
 *                     root is always the bound app's `project.path`
 *                     and is never the workspace root.
 *
 * Why two scopes and not one global file state?
 *   The previous single `file.rootPath / currentPath / previewFile`
 *   was shared by the dedicated "空间" view, the legacy "文件夹"
 *   mode, AND the file panes inside apps. The boss page's
 *   `openFolderMode` would set the global root to the project
 *   path, then the dedicated "空间" view would render the wrong
 *   tree. Scopes fix this by giving each consumer its own state
 *   but a single shared `FileManager` implementation
 *   (see `components/FileManager/index.tsx`).
 */
export type FileScope = 'space' | 'current-app';

/**
 * 浏览模式。
 *
 * v1.0.x (post-2026-08-26)：删掉 'kanban' / 'tab'（dead code）。
 * ⭐ v1.0.38 / plan 166 W1-5：加 'graph'（空间链接图谱）。
 *   D9 / Q8（用户 2026-12-05 裁决）：浏览模式**只有两个** ——
 *   **文件树**（'reader' / 'dual-pane' 都是文件树的两种布局）与**图谱**；
 *   **没有「知识库」视图**。
 *   ⚠️ 'graph' 只在 `scope === 'space'` 时可用（索引只对空间根生效），
 *   由 `FileManager` 负责不给别的 scope 渲染那个页签。
 */
export type FileViewMode = 'reader' | 'dual-pane' | 'graph';

export interface FileScopeState {
  rootPath: string;
  currentPath: string;
  entries: FsEntry[];
  // v1.0.x (post-2026-08-26): 删掉 'kanban'（FileManager 三栏看板，scratch/review/final/archived
  // 四列已废弃）和 'tab'（dead code，无人 set）。只留 'reader'（左文件树 + 右文档区，Obsidian 式）
  // 和 'dual-pane'（左文件树 + 中文件列表 + 右预览，传统三栏）。
  viewMode: FileViewMode;
  listMode: 'list' | 'icon';
  selectedFiles: string[];
  expandedDirs: string[];
  previewFile: FsEntry | null;
  /**
   * v1.0.33 / fix-51 —— 多文件标签页。按**打开顺序**排列（激活/重复点击
   * 不会改变顺序，避免标签在眼皮底下跳来跳去）；`previewTabs[?]` 里那条
   * `path === previewFile.path` 的就是当前激活标签。
   *
   * ⚠️ 不变量：`previewFile` 为 null ⇒ `previewTabs` 必为空；
   *   `previewFile` 非空 ⇒ 它一定在 `previewTabs` 里（见下方 reducer 与
   *   `file.previewTabs.test.ts` 的守卫）。
   */
  previewTabs: PreviewTab[];
  previewFullscreen: boolean;
  loading: boolean;
  error: string | null;
}

/**
 * Top-level file state. Per-scope data lives under `scopes`. Sort,
 * filter, and search settings are intentionally shared so the
 * user's "list mode" / "filter" preference follows them across
 * scopes. `activeScope` tracks the last scope a `FileManager`
 * instance was using; it's not authoritative, each FileManager
 * declares its own scope explicitly.
 */
export interface FileState {
  activeScope: FileScope;
  scopes: Record<FileScope, FileScopeState>;
  // Global (shared across scopes):
  sortBy: 'name' | 'date' | 'size' | 'type' | 'source-agent';
  sortOrder: 'asc' | 'desc';
  filterType: string | null;
  searchQuery: string;
}

const DEFAULT_SCOPE_STATE: FileScopeState = {
  rootPath: '',
  currentPath: '.',
  entries: [],
  viewMode: 'reader',
  listMode: 'list',
  selectedFiles: [],
  expandedDirs: [],
  previewFile: null,
  previewTabs: [],
  previewFullscreen: false,
  loading: false,
  error: null,
};

/**
 * ⚠️ 每个 scope 必须是**独立的数组实例**：`{ ...DEFAULT_SCOPE_STATE }` 只做
 * 浅拷贝，`previewTabs` / `selectedFiles` / `expandedDirs` / `entries` 会
 * 在两个 scope 之间共享同一个数组引用（Immer 的 base state 是冻结的，
 * 第一次写入才会分叉 ⇒ 分叉前两个 scope 读到同一份）。
 */
function makeScopeState(): FileScopeState {
  return {
    ...DEFAULT_SCOPE_STATE,
    entries: [],
    selectedFiles: [],
    expandedDirs: [],
    previewTabs: [],
  };
}

export const initialFileState: FileState = {
  activeScope: 'space',
  scopes: {
    space: makeScopeState(),
    'current-app': makeScopeState(),
  },
  sortBy: 'name',
  sortOrder: 'asc',
  filterType: null,
  searchQuery: '',
};

export const loadDirectory = createAsyncThunk(
  'file/loadDirectory',
  async (
    { rootPath, path, scope }: { rootPath: string; path: string; scope?: FileScope },
    { rejectWithValue }
  ) => {
    try {
      const entries = await invoke<FsEntry[]>('list_directory', { root: rootPath, path });
      return { entries, path, scope: scope ?? 'space' };
    } catch (err) {
      return rejectWithValue(String(err));
    }
  }
);

export const initWorkspace = createAsyncThunk(
  'file/initWorkspace',
  async (rootPath: string, { rejectWithValue }) => {
    try {
      // Check if directory exists by trying to list it
      await invoke<FsEntry[]>('list_directory', { root: rootPath, path: '.' });
    } catch {
      // Create the workspace directory if it doesn't exist
      try {
        await invoke<void>('create_directory', { root: rootPath, path: '.' });
      } catch (err) {
        return rejectWithValue(`Failed to create workspace: ${err}`);
      }
    }

    // Ensure sessions/ and agents/ subdirectories exist (Phase 2: Agent workspace integration)
    try {
      await invoke<void>('create_directory', { root: rootPath, path: 'sessions' });
    } catch {
      // Directory may already exist — ignore
    }
    try {
      await invoke<void>('create_directory', { root: rootPath, path: 'agents' });
    } catch {
      // Directory may already exist — ignore
    }

    // v1.0.x (post-2026-08-26): Kanban 三栏模式（scratch/review/final/archived 四列）
    // 已删除。已存在的 4 个目录一次性主动 rm -rf，data 真的不用了 —— 看板模式删了之后
    // 这 4 个目录里只有历史残留 symlink，文件本体还在原位置（agents/ 或 sessions/），
    // 删了 symlink 不影响源文件。失败用 debug-level 记，不阻塞 init。
    for (const dir of ['scratch', 'review', 'final', 'archived']) {
      try {
        await invoke<void>('delete_entry', { root: rootPath, path: dir });
      } catch {
        // 目录可能不存在 / 没权限 / 平台差异 —— 不阻塞 initWorkspace
      }
    }

    // Ensure tool output directories exist (Phase 5: workspace integration)
    for (const dir of ['voices', 'videos', 'images']) {
      try {
        await invoke<void>('create_directory', { root: rootPath, path: dir });
      } catch {
        // Directory may already exist — ignore
      }
    }

    return rootPath;
  }
);

/**
 * Restore the space root — **真值在 sidecar**（plan 166 W0-8 / D13）。
 *
 * ⭐ 顺序与迁移规则都在 `services/space/bootSpaceRoot.ts`（sidecar 优先 →
 * 一次性迁移 Tauri store 老值 → 旧回落）。本 thunk 只负责把结果落到 store：
 *
 * - `dispatch(setRootPath(...))` + `dispatch(initWorkspace(...))` 的既有语义**不变**；
 * - 解析不出来（连默认路径都抛）⇒ 返回 `null`，**绝不让「空间」页白屏**。
 *
 * v1.0.31-pi — Plan 28 Stage 6 migration dialog owns the
 * `~/.clawdao/` → `~/ClawDao/` move; it now retargets the root through
 * `setSpaceRoot()`（同一份真值），而不是写 Tauri store。
 */
export const restoreWorkspace = createAsyncThunk(
  'file/restoreWorkspace',
  async (_, { dispatch }) => {
    const resolved = await resolveBootSpaceRoot();
    if (!resolved) return null;

    dispatch(setRootPath({ scope: 'space', path: resolved.rootPath }));
    await dispatch(initWorkspace(resolved.rootPath));
    return resolved.rootPath;
  }
);

export const deleteFiles = createAsyncThunk(
  'file/deleteFiles',
  async (
    { rootPath, paths }: { rootPath: string; paths: string[] },
    { rejectWithValue }
  ) => {
    // 选中项可以互相嵌套:ctrl 勾中一个文件夹,再进去勾它里面的文件。
    // 父目录先被 remove_dir_all 删掉,子路径就已经不存在了,再删一次会
    // NotFound —— 老实现串行遇到第一个错就 reject,调用方的
    // loadDirectory / clearSelection 全在 try 里,于是一起被跳过:
    // 东西其实删了,界面却纹丝不动(而且结果取决于勾选顺序)。
    // 只删最外层,嵌套的子路径交给父目录带走。
    const outermost = paths.filter(
      (p) => !paths.some((o) => o !== p && p.startsWith(o + '/'))
    );

    const failed: string[] = [];
    for (const filePath of outermost) {
      try {
        await invoke<void>('delete_entry', { root: rootPath, path: filePath });
      } catch (err) {
        // 一个删不掉不该拖垮其余 —— 收集起来最后统一上报
        failed.push(`${filePath} (${err})`);
      }
    }
    if (failed.length) return rejectWithValue(failed.join('; '));
    return outermost;
  }
);

export const renameFile = createAsyncThunk(
  'file/renameFile',
  async (
    { rootPath, oldPath, newPath }: { rootPath: string; oldPath: string; newPath: string },
    { rejectWithValue }
  ) => {
    try {
      await invoke<void>('rename_entry', { root: rootPath, oldPath, newPath });
      return { oldPath, newPath };
    } catch (err) {
      return rejectWithValue(String(err));
    }
  }
);

/**
 * 批量移动 —— 把选中项搬进 `destDir`（相对 root，'.' = 根）。
 * 后端没有 move 命令，`rename_entry`（= fs::rename）换掉父目录即移动。
 * 三条不可省的语义：① 嵌套选择只搬最外层（同 deleteFiles）；② 不能把
 * 文件夹搬进自己/子孙；③ **绝不覆盖** —— POSIX rename 目标存在时会静默
 * 覆盖，所以先 `get_metadata` 探测：resolve ⇒ 已存在，跳过；throw ⇒ 空闲，
 * 继续。尽力而为：单个失败不拖垮其余，成功的那部分确实搬了。
 */
export interface MoveFilesPayload {
  moves: Array<{ oldPath: string; newPath: string }>;
  destDir: string;
}

export const moveFiles = createAsyncThunk<
  MoveFilesPayload,
  { rootPath: string; paths: string[]; destDir: string },
  { rejectValue: string }
>('file/moveFiles', async ({ rootPath, paths, destDir }, { rejectWithValue }) => {
  // 只搬最外层：父目录搬走后子路径已不在原处，再搬必然 NotFound。
  const outermost = paths.filter(
    (p) => !paths.some((o) => o !== p && p.startsWith(o + '/'))
  );

  const failed: string[] = [];
  const moves: Array<{ oldPath: string; newPath: string }> = [];

  for (const src of outermost) {
    if (destDir === src || destDir.startsWith(`${src}/`)) {
      failed.push(`${src} (不能移动到自身或其子目录)`);
      continue;
    }
    // basename 取自 path 而不是显示名（显示名可能被本地化/截断）。
    const base = src.split('/').pop() || src;
    const newPath = destDir === '.' ? base : `${destDir}/${base}`;
    if (newPath === src) continue; // 本来就在这个目录里

    let destExists = false;
    try {
      await invoke('get_metadata', { root: rootPath, path: newPath });
      destExists = true;
    } catch {
      destExists = false;
    }
    if (destExists) {
      failed.push(`${src} (目标已存在，未覆盖)`);
      continue;
    }

    try {
      await invoke<void>('rename_entry', { root: rootPath, oldPath: src, newPath });
      moves.push({ oldPath: src, newPath });
    } catch (err) {
      failed.push(`${src} (${err})`);
    }
  }

  if (failed.length) return rejectWithValue(failed.join('; '));
  return { moves, destDir };
});

export const saveFile = createAsyncThunk(
  'file/saveFile',
  async (
    { rootPath, path, content }: { rootPath: string; path: string; content: string },
    { rejectWithValue }
  ) => {
    try {
      await invoke<void>('write_text_file', { root: rootPath, path, content });
      return path;
    } catch (err) {
      return rejectWithValue(String(err));
    }
  }
);

const fileSlice = createSlice({
  name: 'file',
  initialState: initialFileState,
  reducers: {
    setActiveScope(state, action: PayloadAction<FileScope>) {
      state.activeScope = action.payload;
    },
    setRootPath(state, action: PayloadAction<{ scope: FileScope; path: string } | string>) {
      // Back-compat: accept either `{ scope, path }` (W2) or a bare
      // `string` (legacy, dispatched from code written before the
      // scope split). The legacy form targets the active scope.
      const { scope, path } =
        typeof action.payload === 'string'
          ? { scope: state.activeScope, path: action.payload }
          : action.payload;
      const s = state.scopes[scope];
      s.rootPath = path;
      s.currentPath = '.';
      s.entries = [];
      s.selectedFiles = [];
      s.previewFile = null;
      // ⭐ fix-51 —— 标签属于**原来的 root**：换了根目录，旧标签的相对路径
      // 全部失去意义 ⇒ 一起清掉（否则会对着新 root 拼出错误路径）。
      s.previewTabs = [];
    },
    setCurrentPath(state, action: PayloadAction<{ scope: FileScope; path: string } | string>) {
      const { scope, path } =
        typeof action.payload === 'string'
          ? { scope: state.activeScope, path: action.payload }
          : action.payload;
      const s = state.scopes[scope];
      s.currentPath = path;
      s.selectedFiles = [];
      // ⭐ fix-51 —— **不再**清空 previewFile / previewTabs：标签页的意义就是
      // 「一边浏览别的目录，一边保留正在看的文件」（Obsidian / VS Code 同款）。
      // 老行为是导航一下就把预览关掉，开着标签也留不住 ⇒ 等于白开。
    },
    navigateUp(state, action: PayloadAction<FileScope | undefined>) {
      const scope = action.payload ?? state.activeScope;
      const s = state.scopes[scope];
      if (s.currentPath === '.') return;
      const parts = s.currentPath.split('/');
      parts.pop();
      s.currentPath = parts.join('/') || '.';
      s.selectedFiles = [];
      // ⭐ fix-51 —— 同 setCurrentPath：返回上级目录不再关预览。
    },
    setViewMode(
      state,
      action: PayloadAction<{ scope: FileScope; mode: FileViewMode } | FileViewMode>
    ) {
      const { scope, mode } =
        typeof action.payload === 'string'
          ? { scope: state.activeScope, mode: action.payload }
          : action.payload;
      state.scopes[scope].viewMode = mode;
    },
    setListMode(
      state,
      action: PayloadAction<{ scope: FileScope; mode: 'list' | 'icon' } | 'list' | 'icon'>
    ) {
      const { scope, mode } =
        typeof action.payload === 'string'
          ? { scope: state.activeScope, mode: action.payload }
          : action.payload;
      state.scopes[scope].listMode = mode;
    },
    setSortBy(state, action: PayloadAction<'name' | 'date' | 'size' | 'type' | 'source-agent'>) {
      if (state.sortBy === action.payload) {
        state.sortOrder = state.sortOrder === 'asc' ? 'desc' : 'asc';
      } else {
        state.sortBy = action.payload;
        state.sortOrder = 'asc';
      }
    },
    setFilterType(state, action: PayloadAction<string | null>) {
      state.filterType = action.payload;
    },
    setSearchQuery(state, action: PayloadAction<string>) {
      state.searchQuery = action.payload;
    },
    toggleFileSelection(
      state,
      action: PayloadAction<{ scope: FileScope; path: string } | string>
    ) {
      const { scope, path } =
        typeof action.payload === 'string'
          ? { scope: state.activeScope, path: action.payload }
          : action.payload;
      const s = state.scopes[scope];
      const index = s.selectedFiles.indexOf(path);
      if (index >= 0) {
        s.selectedFiles.splice(index, 1);
      } else {
        s.selectedFiles.push(path);
      }
    },
    selectAllFiles(state, action: PayloadAction<FileScope | undefined>) {
      const scope = action.payload ?? state.activeScope;
      const s = state.scopes[scope];
      s.selectedFiles = s.entries.map((e) => e.path);
    },
    clearSelection(state, action: PayloadAction<FileScope | undefined>) {
      const scope = action.payload ?? state.activeScope;
      state.scopes[scope].selectedFiles = [];
    },
    setPreviewFile(
      state,
      action: PayloadAction<
        | { scope: FileScope; file: FsEntry | null; prefs?: FilePreviewPrefs }
        | FsEntry
        | null
      >
    ) {
      // A bare `FsEntry` (legacy form) has a `path` and other
      // FsEntry fields but no `file` key. The new form has a
      // `file` key (and may also have a `path` on the nested
      // FsEntry). We discriminate by the presence of `file`.
      const isNewShape =
        action.payload !== null && typeof action.payload === 'object' && 'file' in action.payload;
      const { scope, file, prefs } = isNewShape
        ? (action.payload as {
            scope: FileScope;
            file: FsEntry | null;
            prefs?: FilePreviewPrefs;
          })
        : {
            scope: state.activeScope,
            file: action.payload as FsEntry | null,
            prefs: undefined as FilePreviewPrefs | undefined,
          };
      const s = state.scopes[scope];

      // `null` = 关闭预览（也等于关闭全部标签，语义见 PreviewPanel 的 X：
      // 真正的「关一个标签」走 closePreviewTab）。
      if (!file) {
        closeAllTabsInScope(s);
        return;
      }

      openPreviewTab(s, file, prefs);
    },
    /**
     * ⭐ fix-51 —— 点标签 = 切到那个文件。只改 `previewFile`，不动标签顺序
     * （否则用户点一下标签，整排就重排，找不到刚才那个）。
     */
    activatePreviewTab(
      state,
      action: PayloadAction<{ scope: FileScope; path: string } | string>
    ) {
      const { scope, path } =
        typeof action.payload === 'string'
          ? { scope: state.activeScope, path: action.payload }
          : action.payload;
      activateTabInScope(state.scopes[scope], path);
    },
    /**
     * ⭐ 关闭一个标签。关的是当前标签时，优先激活**它右边**那一个
     * （其次左边），全关完才回到空态 —— 不会「关一个标签顺手把预览清了」。
     */
    closePreviewTab(
      state,
      action: PayloadAction<{ scope: FileScope; path: string } | string>
    ) {
      const { scope, path } =
        typeof action.payload === 'string'
          ? { scope: state.activeScope, path: action.payload }
          : action.payload;
      closeTabInScope(state.scopes[scope], path);
    },
    /** 关闭除 `path` 以外的所有标签（右键菜单「关闭其他」）。 */
    closeOtherPreviewTabs(
      state,
      action: PayloadAction<{ scope: FileScope; path: string } | string>
    ) {
      const { scope, path } =
        typeof action.payload === 'string'
          ? { scope: state.activeScope, path: action.payload }
          : action.payload;
      closeOtherTabsInScope(state.scopes[scope], path);
    },
    /** 关闭全部标签（右键菜单「关闭全部」/ 关闭最后一个）。 */
    closeAllPreviewTabs(state, action: PayloadAction<FileScope | undefined>) {
      const scope = action.payload ?? state.activeScope;
      closeAllTabsInScope(state.scopes[scope]);
    },
    setPreviewFullscreen(
      state,
      action: PayloadAction<{ scope: FileScope; fullscreen: boolean } | boolean>
    ) {
      const { scope, fullscreen } =
        typeof action.payload === 'boolean'
          ? { scope: state.activeScope, fullscreen: action.payload }
          : action.payload;
      state.scopes[scope].previewFullscreen = fullscreen;
    },
    toggleExpandedDir(
      state,
      action: PayloadAction<{ scope: FileScope; dir: string } | string>
    ) {
      const { scope, dir } =
        typeof action.payload === 'string'
          ? { scope: state.activeScope, dir: action.payload }
          : action.payload;
      const s = state.scopes[scope];
      const index = s.expandedDirs.indexOf(dir);
      if (index >= 0) {
        s.expandedDirs.splice(index, 1);
      } else {
        s.expandedDirs.push(dir);
      }
    },
    clearError(state, action: PayloadAction<FileScope | undefined>) {
      const scope = action.payload ?? state.activeScope;
      state.scopes[scope].error = null;
    },
  },
  extraReducers: (builder) => {
    builder
      // loadDirectory
      .addCase(loadDirectory.pending, (state, action) => {
        const scope = action.meta.arg.scope ?? 'space';
        state.scopes[scope].loading = true;
        state.scopes[scope].error = null;
      })
      .addCase(loadDirectory.fulfilled, (state, action) => {
        const { entries, path, scope } = action.payload;
        const s = state.scopes[scope];
        s.loading = false;
        s.entries = entries;
        s.currentPath = path;
      })
      .addCase(loadDirectory.rejected, (state, action) => {
        const scope = action.meta.arg.scope ?? 'space';
        state.scopes[scope].loading = false;
        state.scopes[scope].error = action.payload as string;
      })
      // initWorkspace — only ever affects the `space` scope.
      .addCase(initWorkspace.fulfilled, (state, action) => {
        state.scopes.space.rootPath = action.payload;
      })
      .addCase(initWorkspace.rejected, (state, action) => {
        state.scopes.space.error = action.payload as string;
      })
      // deleteFiles
      .addCase(deleteFiles.fulfilled, (state, action) => {
        const deleted = action.payload;
        // The deleted list is path-based; clear from BOTH scopes'
        // selection / preview / entries because the same path can
        // appear in both (e.g. `/Users/me/space/foo.ts` could also
        // be inside an app's path). Safer to clear from both.
        for (const scope of ['space', 'current-app'] as const) {
          const s = state.scopes[scope];
          s.selectedFiles = s.selectedFiles.filter((f) => !deleted.includes(f));
          s.entries = s.entries.filter((e) => !deleted.includes(e.path));

          // ⭐ fix-51 —— 被删掉的文件对应的标签一起关掉；如果删的就是当前
          // 文件，激活它旁边那个标签（而不是把整个预览清空 —— 其他标签
          // 跟这次删除没有关系）。
          applyDeleteToScope(s, deleted);
        }
      })
      .addCase(deleteFiles.rejected, (state, action) => {
        state.scopes.space.error = action.payload as string;
      })
      // renameFile
      .addCase(renameFile.fulfilled, (state, action) => {
        const { oldPath, newPath } = action.payload;
        for (const scope of ['space', 'current-app'] as const) {
          const s = state.scopes[scope];
          const entry = s.entries.find((e) => e.path === oldPath);
          if (entry) {
            entry.name = newPath.split('/').pop() || newPath;
            entry.path = newPath;
          }
          // ⭐ fix-51 —— 标签也要跟着改名（否则标题还是旧文件名，而且
          // 下次点击旧路径会在列表里找不到它）。
          applyRenameToTabs(s, oldPath, newPath);
        }
      })
      .addCase(renameFile.rejected, (state, action) => {
        state.scopes.space.error = action.payload as string;
      })
      // moveFiles —— 与 renameFile.fulfilled 同构，只是可能一次搬多项。
      .addCase(moveFiles.fulfilled, (state, action) => {
        const { moves } = action.payload;
        for (const scope of ['space', 'current-app'] as const) {
          const s = state.scopes[scope];
          for (const { oldPath, newPath } of moves) {
            const entry = s.entries.find((e) => e.path === oldPath);
            if (entry) {
              entry.name = newPath.split('/').pop() || newPath;
              entry.path = newPath;
            }
            // fix-51 —— 已打开的标签也要跟着移动，否则点旧路径找不到文件。
            applyRenameToTabs(s, oldPath, newPath);
          }
        }
      })
      .addCase(moveFiles.rejected, (state, action) => {
        state.scopes.space.error = action.payload ?? '移动失败';
      })
      // saveFile
      .addCase(saveFile.rejected, (state, action) => {
        state.scopes.space.error = action.payload as string;
      });
  },
});

export const {
  setActiveScope,
  setRootPath,
  setCurrentPath,
  navigateUp,
  setViewMode,
  setListMode,
  setSortBy,
  setFilterType,
  setSearchQuery,
  toggleFileSelection,
  selectAllFiles,
  clearSelection,
  setPreviewFile,
  activatePreviewTab,
  closePreviewTab,
  closeOtherPreviewTabs,
  closeAllPreviewTabs,
  setPreviewFullscreen,
  toggleExpandedDir,
  clearError,
} = fileSlice.actions;

/**
 * Legacy flat projection of the ACTIVE scope — back-compat only.
 *
 * ⚠️ v1.0.31 — was a plain arrow that `return {...active, activeScope,
 * sortBy, sortOrder, filterType, searchQuery}` on every call. That
 * allocates a fresh object per `useSelector` check, so React Redux
 * could never hit reference equality and re-rendered EVERY consumer
 * on EVERY store write:
 *
 *   [Warning] Selector selectFileState returned a different result when
 *   called with the same parameters. … → 持续重渲染 → 主线程被占满
 *   → 输入法（候选窗跟随主线程）跟着变卡。
 *
 * `createSelector` memoizes on the slice + the 6 projected inputs, so
 * the returned reference only changes when one of them actually changes.
 * The 6 input selectors are cheap property reads, so the cache-lookup
 * cost is negligible next to the rerender storm it removes.
 *
 * Callers that need a specific scope should use `selectFileScopeState`
 * (or the `useFileScopeState` hook) — this projection follows the
 * mutable `file.activeScope` global.
 */
export const selectFileState = createSelector(
  [
    (state: RootState) => state.file,
    (state: RootState) => state.file.scopes[state.file.activeScope],
    (state: RootState) => state.file.activeScope,
    (state: RootState) => state.file.sortBy,
    (state: RootState) => state.file.sortOrder,
    (state: RootState) => state.file.filterType,
    (state: RootState) => state.file.searchQuery,
  ],
  (file, active, activeScope, sortBy, sortOrder, filterType, searchQuery) => ({
    ...active,
    // Keep `activeScope` itself on the projection so callers
    // like the AppRightDock can read it without a separate
    // selector.
    activeScope,
    // Global sort / filter / search settings are not per-scope.
    // Surface them so legacy selectors that read them off the
    // projection (e.g. FileList) still work without a second
    // hook.
    sortBy,
    sortOrder,
    filterType,
    searchQuery,
  }),
);

/**
 * Root path of the ACTIVE scope only.
 *
 * v1.0.31 — `ProductLink` and `SessionArtifactPill` only ever read
 * `fileState.rootPath` off the `selectFileState` projection. Even
 * memoized, that subscribes them to the whole scope (entries,
 * selectedFiles, expandedDirs, previewFile, …) plus the 5 global
 * sort/filter fields, so a directory listing write re-rendered both
 * components (one of them renders per chat message) for data they
 * never touch. This selector returns a primitive, so reference
 * equality holds and they only re-render when the root path itself
 * actually changes.
 */
export const selectFileRootPath = (state: RootState): string | null =>
  state.file.scopes[state.file.activeScope]?.rootPath ?? null;

/**
 * Select the per-scope state. The single source of truth for
 * FileManager / SpaceTab / CurrentAppTab — there is exactly one
 * `FileManager` component and it accepts a `scope` prop, which
 * is also the argument here. Reading from the wrong scope
 * silently renders the wrong tree; the tests in
 * `file.slice.test.ts` cover the isolation invariants.
 */
export const selectFileScopeState =
  (scope: FileScope) =>
  (state: RootState): FileScopeState =>
    state.file.scopes[scope];

export { selectFilteredEntriesFor } from './file.selectors';

export default fileSlice.reducer;
