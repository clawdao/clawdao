import React, { useState } from 'react';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../../store';
import { deleteFiles, moveFiles } from '../../../store/slices/file.slice';
import { TrashIcon, FolderArrowDownIcon } from '@heroicons/react/24/outline';
import { useFileActions, useFileScopeState } from '../index';
import { DeleteConfirm } from './DeleteConfirm';
import { MoveToDialog } from './MoveToDialog';

const BatchToolbar: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const { loadDirectory, clearSelection, selectAllFiles } = useFileActions();
  const { selectedFiles, rootPath, currentPath, entries } = useFileScopeState();
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [moving, setMoving] = useState(false);
  // 批处理失败信息（移动/删除）。红字留在工具条下方 —— 对话框关掉之后
  // 用户仍然要知道「哪几项没成功、为什么」。
  const [actionError, setActionError] = useState<string | null>(null);

  if (selectedFiles.length === 0) return null;

  // 只选了一个时,确认框得说清是「文件」还是「文件夹及其全部内容」。
  // 多选时用中性的「N 项」。
  const singleIsDir =
    selectedFiles.length === 1 &&
    (entries.find((e) => e.path === selectedFiles[0])?.is_dir ?? false);

  const handleDelete = async () => {
    setDeleting(true);
    setActionError(null);
    try {
      await dispatch(deleteFiles({ rootPath, paths: selectedFiles })).unwrap();
      // 全部成功才收摊。
      loadDirectory({ rootPath, path: currentPath });
      clearSelection();
      setShowDeleteConfirm(false);
    } catch (err) {
      // 部分失败：deleteFiles 是尽力而为的，磁盘上可能已经删掉了一些，
      // 所以照样刷新目录；但保留选择让用户能对着错误信息重试/取消。
      setActionError(String(err));
      loadDirectory({ rootPath, path: currentPath });
      setShowDeleteConfirm(false);
    } finally {
      setDeleting(false);
    }
  };

  const handleMove = async (destDir: string) => {
    setMoving(true);
    setActionError(null);
    try {
      await dispatch(moveFiles({ rootPath, paths: selectedFiles, destDir })).unwrap();
      loadDirectory({ rootPath, path: currentPath });
      clearSelection();
      setShowMoveDialog(false);
    } catch (err) {
      // 同上：成功的那些确实搬了，刷新当前目录；对话框留着并把错误显出来，
      // 用户可以换个目的地再试一次或者取消。
      setActionError(String(err));
      loadDirectory({ rootPath, path: currentPath });
    } finally {
      setMoving(false);
    }
  };

  return (
    <>
      <div className="flex items-center gap-2 px-4 py-2 bg-claude-accent/5 border-b border-claude-accent/10 shrink-0">
        <span className="text-sm text-claude-text">
          已选择 {selectedFiles.length} 项
        </span>
        <div className="flex-1" />
        <button
          onClick={() => selectAllFiles()}
          className="px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text transition-colors"
        >
          全选
        </button>
        <button
          onClick={() => clearSelection()}
          className="px-2 py-1 text-xs text-claude-textSecondary hover:text-claude-text transition-colors"
        >
          取消选择
        </button>
        <button
          onClick={() => {
            setActionError(null);
            setShowMoveDialog(true);
          }}
          className="inline-flex items-center gap-1 px-2 py-1 text-xs text-claude-accent hover:bg-claude-accent/10 rounded transition-colors"
        >
          <FolderArrowDownIcon className="w-3.5 h-3.5" />
          移动到…
        </button>
        <button
          onClick={() => {
            setActionError(null);
            setShowDeleteConfirm(true);
          }}
          className="inline-flex items-center gap-1 px-2 py-1 text-xs text-red-500 hover:bg-red-500/10 rounded transition-colors"
        >
          <TrashIcon className="w-3.5 h-3.5" />
          删除所选
        </button>
      </div>

      {actionError && !showMoveDialog && (
        <div className="px-4 py-1 text-xs text-red-500 border-b border-claude-border bg-red-500/5 break-all">
          {actionError}
        </div>
      )}

      {showDeleteConfirm && (
        <DeleteConfirm
          count={selectedFiles.length}
          isDir={singleIsDir}
          onConfirm={handleDelete}
          onCancel={() => setShowDeleteConfirm(false)}
          deleting={deleting}
        />
      )}

      {showMoveDialog && (
        <MoveToDialog
          rootPath={rootPath}
          paths={selectedFiles}
          startDir={currentPath}
          onCancel={() => setShowMoveDialog(false)}
          onConfirm={handleMove}
          busy={moving}
          error={actionError}
        />
      )}
    </>
  );
};

export { BatchToolbar };
