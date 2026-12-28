import React, { useEffect, useRef, useState } from 'react';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../../store';
import {
  deleteFiles,
  renameFile,
} from '../../../store/slices/file.slice';
import type { FsEntry } from '../../../store/slices/file.slice';
import { openInFolder, openWithDefaultApp } from '../../../services/openFile';
import { showInShellLabel } from '../../../services/platform';
import { joinDirectoryPath, parentDirectoryPath, resolveEntryPath } from '../../../services/fs/pathUtils';
import { useFileActions, useFileScopeState } from '../index';
import { RenameDialog } from './RenameDialog';
import { DeleteConfirm } from './DeleteConfirm';

interface Props {
  x: number;
  y: number;
  entry: FsEntry;
  /** 在 `entry`(文件夹)里新建 —— 由宿主 FileManager 弹对话框 */
  onCreate?: (kind: 'file' | 'folder', parentDir: string) => void;
  onClose: () => void;
}

/**
 * 2026-09-10 hotfix-12 — the "在 Finder/资源管理器 中显示" label
 * is OS-specific. We detect once at module load (the platform
 * doesn't change while the app is running) and pick the native
 * shell name. The previous "在 Finder（资源管理器）中显示" was
 * always-Mac-first / parenthetical-Windows which is awkward on
 * either platform.
 *
 * ⭐ 2026-12-13 — 判定挪到 `services/platform.ts` 的 `showInShellLabel()`：
 *   应用分组 ⋯ 菜单也要同一句文案 ⇒ 单一机制，不各写一份。
 */
const SHOW_IN_SHELL_LABEL = showInShellLabel();

const ContextMenu: React.FC<Props> = ({ x, y, entry, onCreate, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  const dispatch = useDispatch<AppDispatch>();
  const { loadDirectory } = useFileActions();
  const { rootPath, currentPath } = useFileScopeState();
  const [showRename, setShowRename] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // 重命名 / 删除确认这两个对话框渲染在菜单 div 的**兄弟位置**(见文件末尾),
  // 不在 `ref` 里面。它们开着的时候,落在对话框上的第一下 mousedown 会被这里
  // 当成「点了菜单外面」→ onClose() → 整个 ContextMenu 连同对话框一起卸载,
  // 确认按钮的 click 还没派发就已经没了目标。表现就是右键菜单里
  // 「重命名」「删除」点了没反应,而复制路径 / Finder / 默认应用都正常
  // (那三项在菜单按钮自己的一次 click 里就干完了,按钮在 ref 内)。
  const dialogOpen = showRename || showDelete;
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dialogOpen) return;
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, dialogOpen]);

  // ⭐ v1.0.39 路径兼容：三处「完整路径」统一走 resolveEntryPath —— 旧写法
  // `rootPath.replace(/\/$/, '') + '/' + entry.path` 在 Windows 上产出
  // `C:\Users\me\proj/sub/file.md`（`\` 与 `/` 混用），「复制路径」粘出来是这个串。
  const fullPath = resolveEntryPath(rootPath, entry.path);

  const handleShowInFinder = async () => {
    try {
      await openInFolder(fullPath);
    } catch (err) {
      console.error('Failed to open in finder:', err);
    }
    onClose();
  };

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(fullPath);
    } catch (err) {
      console.error('Failed to copy path:', err);
    }
    onClose();
  };

  const handleOpenExternal = async () => {
    try {
      await openWithDefaultApp(fullPath);
    } catch (err) {
      console.error('Failed to open file:', err);
    }
    onClose();
  };

  // 2026-09-10 hotfix-12: previously `loadDirectory` was
  // dispatched without a `scope`, so the thunk defaulted to
  // 'space' (see `file.slice.ts loadDirectory`). That was
  // correct in the pre-W2 single-scope world, but with the
  // App Right Dock's "当前应用" tab mounted as a SECOND
  // FileManager with `scope="current-app"`, every delete /
  // rename from the dock was refreshing the wrong slot —
  // the user would see the file vanish on disk (the
  // deleteFiles thunk fires the underlying fs op) but the
  // visible tree would NOT update, because the active scope
  // was 'current-app' and loadDirectory was writing 'space'.
  // Pass `scope` explicitly. Same fix applied in
  // PreviewPanel and BatchToolbar.
  const handleDelete = async () => {
    setDeleting(true);
    try {
      await dispatch(deleteFiles({ rootPath, paths: [entry.path] })).unwrap();
      loadDirectory({ rootPath, path: currentPath });
    } catch (err) {
      console.error('[ContextMenu] delete failed:', err);
    }
    setDeleting(false);
    setShowDelete(false);
    onClose();
  };

  const handleRename = async (newName: string) => {
    const parentDir = parentDirectoryPath(entry.path) ?? '.';
    const newPath = parentDir === '.' ? newName : joinDirectoryPath(parentDir, newName);
    try {
      await dispatch(renameFile({ rootPath, oldPath: entry.path, newPath })).unwrap();
      loadDirectory({ rootPath, path: currentPath });
    } catch (err) {
      console.error('Failed to rename:', err);
      throw err;
    }
    setShowRename(false);
    onClose();
  };

  // Adjust position to stay within viewport
  const adjustedX = Math.min(x, window.innerWidth - 180);
  const adjustedY = Math.min(y, window.innerHeight - 200);

  return (
    <>
      <div
        ref={ref}
        className="fixed z-50 w-48 bg-claude-surface border border-claude-border rounded-lg shadow-xl py-1"
        style={{ left: adjustedX, top: adjustedY }}
      >
        <button
          onClick={handleShowInFinder}
          className="w-full px-3 py-1.5 text-sm text-left text-claude-text hover:bg-claude-surfaceInset transition-colors"
        >
          {SHOW_IN_SHELL_LABEL}
        </button>
        <button
          onClick={handleCopyPath}
          className="w-full px-3 py-1.5 text-sm text-left text-claude-text hover:bg-claude-surfaceInset transition-colors"
        >
          复制路径
        </button>
        {entry.is_dir && onCreate && (
          <>
            <div className="border-t border-claude-border my-1" />
            <button
              onClick={() => { onCreate('file', entry.path); onClose(); }}
              className="w-full px-3 py-1.5 text-sm text-left text-claude-text hover:bg-claude-surfaceInset transition-colors"
            >
              新建文件
            </button>
            <button
              onClick={() => { onCreate('folder', entry.path); onClose(); }}
              className="w-full px-3 py-1.5 text-sm text-left text-claude-text hover:bg-claude-surfaceInset transition-colors"
            >
              新建文件夹
            </button>
          </>
        )}
        <div className="border-t border-claude-border my-1" />
        <button
          onClick={() => { setShowRename(true); }}
          className="w-full px-3 py-1.5 text-sm text-left text-claude-text hover:bg-claude-surfaceInset transition-colors"
        >
          重命名
        </button>
        <button
          onClick={() => { setShowDelete(true); }}
          className="w-full px-3 py-1.5 text-sm text-left text-red-500 hover:bg-red-500/10 transition-colors"
        >
          删除
        </button>
        <div className="border-t border-claude-border my-1" />
        <button
          onClick={handleOpenExternal}
          className="w-full px-3 py-1.5 text-sm text-left text-claude-text hover:bg-claude-surfaceInset transition-colors"
        >
          在默认应用中打开
        </button>
      </div>

      {showRename && (
        <RenameDialog
          currentName={entry.name}
          onConfirm={handleRename}
          onCancel={() => { setShowRename(false); }}
        />
      )}

      {showDelete && (
        <DeleteConfirm
          count={1}
          isDir={entry.is_dir}
          onConfirm={handleDelete}
          onCancel={() => { setShowDelete(false); }}
          deleting={deleting}
        />
      )}
    </>
  );
};

export { ContextMenu };
