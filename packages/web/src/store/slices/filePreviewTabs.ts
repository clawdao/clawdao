/**
 * 文件预览标签页的状态变换 —— **纯函数，集中一处**（v1.0.33 / fix-51）。
 *
 * `file.slice.ts` 原本只有一个 `previewFile`，加多标签后如果把这些逻辑直接
 * 堆在 slice 里，文件会撞 800 行硬门槛（仓里规定拆分而不是加豁免，见
 * `packages/web/scripts/check-file-length.mjs`）。所以：
 *
 *   - 数据结构（`PreviewTab`）与全部状态变换放这里；
 *   - `file.slice` 只保留 reducer 壳（解析 payload → 选 scope → 调用本模块）。
 *
 * ## 为什么不拆成独立 slice
 *
 * 标签页与 `previewFile` 必须**永远一致**（不变量：previewFile 非空 ⇒ 必在
 * 标签列表里）。拆成两个 slice ⇒ 两个 reducer 各写一半，任何一次忘记同步
 * 都会出现「标签栏有文件、预览却是另一个」——这正是 fix-51 要解决的问题，
 * 不能在实现里再造一个。
 *
 * ## 用结构化类型而不是 import FileScopeState
 *
 * 避免与 `file.slice` 形成 type-import 环（`PreviewTabHost` 就是那份状态里
 * 本模块真正用到的字段）。FileScopeState 结构上满足它。
 */
import {
  DEFAULT_FILE_PREVIEW_PREFS,
  clampPreviewMaxTabs,
  normalizePreviewPath,
  type FilePreviewPrefs,
} from '../../services/filePreview/previewTabs';
import type { FsEntry } from './file.slice';

export interface PreviewTab {
  path: string;
  name: string;
  extension: string | null;
  size: number;
  modified_at: string;
}

/** 本模块需要读写的那部分 scope 状态（`FileScopeState` 结构化满足）。 */
export interface PreviewTabHost {
  rootPath: string;
  previewFile: FsEntry | null;
  previewTabs: PreviewTab[];
}

export function previewTabToEntry(tab: PreviewTab): FsEntry {
  return {
    name: tab.name,
    path: tab.path,
    is_dir: false,
    size: tab.size,
    modified_at: tab.modified_at,
    extension: tab.extension,
  };
}

export function entryToPreviewTab(entry: FsEntry): PreviewTab {
  return {
    path: entry.path,
    name: entry.name,
    extension: entry.extension,
    size: entry.size,
    modified_at: entry.modified_at,
  };
}

/**
 * 打开一个文件：写 `previewFile` + 维护标签列表。
 *
 * - `tabsEnabled: true`  → 已有同路径标签则**复用**（不新增、不改顺序），
 *                          否则追加到末尾；超过 `maxTabs` 时淘汰数组最靠前
 *                          （= 最早打开）的非当前标签；
 * - `tabsEnabled: false` → 单文件模式：列表里只留当前这一个（旧行为）。
 *
 * ⚠️ `prefs` 缺省 = 默认偏好（旧调用点 / 测试里直接 dispatch 裸 FsEntry）。
 *   用户偏好在 `useFileActions().setPreviewFile` 里从 settings 读出来传入
 *   （reducer 不能反向依赖 settings slice）。
 */
export function openPreviewTab(
  s: PreviewTabHost,
  file: FsEntry,
  prefs?: FilePreviewPrefs,
): void {
  // ⭐ 归一：目录树给相对路径、聊天产物跳转给绝对路径 ⇒ 同一个文件只能有一个标签。
  const path = normalizePreviewPath(s.rootPath, file.path);
  const entry: FsEntry = path === file.path ? file : { ...file, path };
  const enabled = prefs ? prefs.tabsEnabled : DEFAULT_FILE_PREVIEW_PREFS.tabsEnabled;
  const maxTabs = clampPreviewMaxTabs(prefs ? prefs.maxTabs : DEFAULT_FILE_PREVIEW_PREFS.maxTabs);

  const existing = s.previewTabs.find((t) => t.path === entry.path);
  if (existing) {
    // 同一个文件被再次打开（目录树点回来 / 从别处跳转）⇒ 只刷新元数据。
    // ⚠️ **不搬到末尾**：标签位置稳定，用户才找得到。
    existing.name = entry.name;
    existing.extension = entry.extension;
    existing.size = entry.size;
    existing.modified_at = entry.modified_at;
  } else {
    s.previewTabs.push(entryToPreviewTab(entry));
  }

  if (!enabled) {
    s.previewTabs = [entryToPreviewTab(entry)];
  } else {
    while (s.previewTabs.length > maxTabs) {
      // 淘汰最早打开的那一个 —— 跳过刚打开/激活的这条。
      const evictAt = s.previewTabs.findIndex((t) => t.path !== entry.path);
      if (evictAt < 0) break;
      s.previewTabs.splice(evictAt, 1);
    }
  }

  s.previewFile = entry;
}

/** 点标签 = 切到那个文件。只改 `previewFile`，不动标签顺序。 */
export function activateTabInScope(s: PreviewTabHost, path: string): void {
  const tab = s.previewTabs.find((t) => t.path === path);
  if (!tab) return;
  s.previewFile = previewTabToEntry(tab);
}

/**
 * 关闭一个标签。关的是当前标签时优先激活**右邻**（其次左邻），
 * 全部关完才回到空态 —— 不会「关一个标签顺手把预览清了」。
 */
export function closeTabInScope(s: PreviewTabHost, path: string): void {
  const index = s.previewTabs.findIndex((t) => t.path === path);
  if (index < 0) return;
  const wasActive = s.previewFile?.path === path;
  s.previewTabs.splice(index, 1);
  if (!wasActive) return;
  const next = s.previewTabs[Math.min(index, s.previewTabs.length - 1)];
  s.previewFile = next ? previewTabToEntry(next) : null;
}

/** 关闭除 `path` 以外的所有标签（右键菜单「关闭其他」）。 */
export function closeOtherTabsInScope(s: PreviewTabHost, path: string): void {
  const kept = s.previewTabs.find((t) => t.path === path);
  if (!kept) return;
  s.previewTabs = [kept];
  s.previewFile = previewTabToEntry(kept);
}

/** 关闭全部标签（右键菜单「关闭全部」）。 */
export function closeAllTabsInScope(s: PreviewTabHost): void {
  s.previewTabs = [];
  s.previewFile = null;
}

/**
 * 删除文件后同步标签：把被删的标签移除；如果删的就是当前文件，
 * 激活它原来位置上的邻居（而不是把整个预览清空 —— 其他标签跟这次删除无关）。
 */
export function applyDeleteToScope(s: PreviewTabHost, deleted: string[]): void {
  const activeDeleted = Boolean(s.previewFile && deleted.includes(s.previewFile.path));
  const activeIndex = s.previewFile
    ? s.previewTabs.findIndex((t) => t.path === s.previewFile?.path)
    : -1;
  s.previewTabs = s.previewTabs.filter((t) => !deleted.includes(t.path));
  const activeStillThere =
    s.previewFile !== null && s.previewTabs.some((t) => t.path === s.previewFile?.path);
  if (!activeDeleted && activeStillThere) return;
  const next = s.previewTabs[Math.min(Math.max(activeIndex, 0), s.previewTabs.length - 1)];
  s.previewFile = next ? previewTabToEntry(next) : null;
}

function extensionOfName(name: string): string | null {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1) : null;
}

/**
 * 重命名后同步标签（否则标题还是旧文件名，下次点旧路径也找不到这个标签）。
 * 只处理 `previewTabs`；目录 `entries` 的同步仍由 `file.slice` 自己做。
 */
export function applyRenameToTabs(s: PreviewTabHost, oldPath: string, newPath: string): void {
  const newName = newPath.split('/').pop() || newPath;
  const newExtension = extensionOfName(newName);
  const tab = s.previewTabs.find((t) => t.path === oldPath);
  if (tab) {
    tab.path = newPath;
    tab.name = newName;
    tab.extension = newExtension;
  }
  if (s.previewFile?.path === oldPath) {
    s.previewFile.path = newPath;
    s.previewFile.name = newName;
    s.previewFile.extension = newExtension;
  }
}
