/**
 * MoveToDialog —— 批量「移动到…」的目录选择器。
 *
 * 和 CreateEntryDialog / RenameDialog 不同的是它需要一个可以**逐级浏览**的
 * 目录列表：后端没有现成的目录选择器命令，`list_directory` 就够用 ——
 * 列出来的 `is_dir` 条目点进去，`上级` 退出来，所有路径都是相对 root 的
 * 相对路径（`'.'` = 根），和 `rename_entry` 的入参口径一致。
 *
 * 无效目的地（选中的文件夹本身 / 它的子孙）仍然允许**浏览**（用户可能想看看
 * 里面有什么），但「移动到此处」会被禁用 —— 真正的拦截在 `moveFiles` 里也
 * 有一道，界面这层只是不让用户白点。
 */
import React, { useEffect, useRef, useState } from 'react';
import { FolderIcon, ArrowUpIcon } from '@heroicons/react/24/outline';
import type { FsEntry } from '../../../store/slices/file.slice';
import { invoke } from '../../../services/tauri';

interface Props {
  /** 工作区根（相对路径的解析起点）。 */
  rootPath: string;
  /** 正在被移动的选中项（相对 root），用来判掉无效目的地。 */
  paths: string[];
  /** 打开时所在的目录（通常是文件列表的 currentPath）。 */
  startDir: string;
  onCancel: () => void;
  onConfirm: (destDir: string) => Promise<void> | void;
  /** 移动进行中 —— 确认按钮转圈、避免重复提交。 */
  busy?: boolean;
  /** 移动失败的说明（由上层传下来，红字展示）。 */
  error?: string | null;
}

/** `dest` 是不是「选中项之一」或「选中文件夹的内部」。 */
function isInvalidDestination(dest: string, paths: string[]): boolean {
  return paths.some((p) => dest === p || dest.startsWith(`${p}/`));
}

/** 父目录；根目录返回 null。 */
function parentDir(dir: string): string | null {
  if (dir === '.' || dir === '') return null;
  const idx = dir.lastIndexOf('/');
  return idx === -1 ? '.' : dir.slice(0, idx);
}

const MoveToDialog: React.FC<Props> = ({
  rootPath,
  paths,
  startDir,
  onCancel,
  onConfirm,
  busy = false,
  error = null,
}) => {
  const [currentDir, setCurrentDir] = useState(startDir || '.');
  const [dirs, setDirs] = useState<FsEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  // 每次切换目录都自增代号：旧请求回来时直接丢弃，避免快速点两下
  // 之后列表显示的是上一个目录的内容（和 DirectoryTree 同款做法）。
  useEffect(() => {
    const myRequestId = ++requestIdRef.current;
    setLoading(true);
    setLoadError(null);
    invoke<FsEntry[]>('list_directory', { root: rootPath, path: currentDir })
      .then((entries) => {
        if (requestIdRef.current !== myRequestId) return;
        setDirs(entries.filter((e) => e.is_dir));
      })
      .catch((err) => {
        if (requestIdRef.current !== myRequestId) return;
        setDirs([]);
        setLoadError(String(err));
      })
      .finally(() => {
        if (requestIdRef.current !== myRequestId) return;
        setLoading(false);
      });
  }, [rootPath, currentDir]);

  // Esc 关闭。挂在 window 上：对话框里的按钮不一定持有焦点。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  const invalid = isInvalidDestination(currentDir, paths);
  const up = parentDir(currentDir);

  const handleEnter = (dir: FsEntry) => {
    setCurrentDir(dir.path);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30"
      onClick={onCancel}
    >
      <div
        className="bg-claude-surface border border-claude-border rounded-lg shadow-xl p-4 w-96"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-sm font-medium text-claude-text mb-2">移动到…</h3>

        {/* 当前位置 + 上级 */}
        <div className="flex items-center gap-2 mb-2">
          <button
            onClick={() => up !== null && setCurrentDir(up)}
            disabled={up === null}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text rounded disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            title="上级文件夹"
          >
            <ArrowUpIcon className="w-3.5 h-3.5" />
            上级
          </button>
          <span className="text-xs text-claude-textSecondary truncate" data-testid="move-current-dir">
            当前位置：{currentDir === '.' ? '根目录' : currentDir}
          </span>
        </div>

        {/* 子目录列表 */}
        <div className="h-56 overflow-y-auto border border-claude-border rounded bg-claude-bg">
          {loading ? (
            <p className="text-xs text-claude-textSecondary px-2 py-2">加载中…</p>
          ) : loadError ? (
            <p className="text-xs text-red-500 px-2 py-2 break-all">{loadError}</p>
          ) : dirs.length === 0 ? (
            <p className="text-xs text-claude-textSecondary px-2 py-2 italic">没有子文件夹</p>
          ) : (
            dirs.map((dir) => {
              const dirInvalid = isInvalidDestination(dir.path, paths);
              return (
                <button
                  key={dir.path}
                  onClick={() => handleEnter(dir)}
                  data-testid={`move-dir-${dir.path}`}
                  className={`w-full flex items-center gap-1 px-2 py-1 text-left text-sm rounded transition-colors ${
                    dirInvalid
                      ? 'text-claude-textSecondary opacity-50'
                      : 'text-claude-text hover:bg-claude-surfaceInset'
                  }`}
                  title={dirInvalid ? '不能移动到选中的文件夹或其内部' : dir.path}
                >
                  <FolderIcon className="w-4 h-4 shrink-0 text-claude-accent" />
                  <span className="truncate flex-1">{dir.name}</span>
                </button>
              );
            })
          )}
        </div>

        {invalid && (
          <p className="text-xs text-red-500 mt-1">
            不能移动到选中的文件夹或其内部
          </p>
        )}
        {error && <p className="text-xs text-red-500 mt-1 break-all">{error}</p>}

        <div className="flex justify-end gap-2 mt-3">
          <button
            onClick={onCancel}
            className="px-3 py-1 text-sm text-claude-textSecondary hover:text-claude-text transition-colors"
          >
            取消
          </button>
          <button
            onClick={() => onConfirm(currentDir)}
            disabled={busy || invalid}
            className="px-3 py-1 text-sm bg-claude-accent text-white rounded hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
          >
            {busy ? '移动中...' : '移动到此处'}
          </button>
        </div>
      </div>
    </div>
  );
};

export { MoveToDialog, isInvalidDestination, parentDir };
