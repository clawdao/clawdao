/**
 * DeleteProjectDialog — 项目删除的统一确认弹窗
 *
 * 活跃项目：三选一（仅归档 / 移除保留文件 / 移除并删文件）
 * 已归档项目：allowArchive=false → 两选一（移除保留文件 / 移除并删文件）
 *
 * 「移除并删文件」不可恢复，点击后需再确认一次。
 */
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArchiveBoxIcon,
  TrashIcon,
  ExclamationTriangleIcon,
} from '@heroicons/react/24/outline';

export type DeleteChoice = 'archive' | 'remove' | 'remove-delete';

export interface DeleteProjectDialogProps {
  projectName: string;
  projectPath: string;
  /** 已归档项目传 false —— 不显示「仅归档」选项 */
  allowArchive?: boolean;
  onChoose: (choice: DeleteChoice) => void;
  onCancel: () => void;
}

export const DeleteProjectDialog: React.FC<DeleteProjectDialogProps> = ({
  projectName,
  projectPath,
  allowArchive = true,
  onChoose,
  onCancel,
}) => {
  const { t } = useTranslation();
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40"
      onMouseDown={onCancel}
    >
      <div
        className="w-96 max-w-[90vw] bg-claude-surface border border-claude-border rounded-lg shadow-xl p-4"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        data-testid="delete-project-dialog"
      >
        {confirmingDelete ? (
          <>
            <div className="flex items-center gap-2 text-sm font-medium mb-1 text-red-500">
              <ExclamationTriangleIcon className="w-4 h-4" />
              永久删除本地文件？
            </div>
            <div className="text-xs text-claude-textTertiary mb-4 break-all">
              将从 ClawDao 移除「{projectName}」，并永久删除磁盘文件夹：
              <br />
              {projectPath}
              <br />
              此操作不可恢复。
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmingDelete(false)}
                className="px-3 py-1.5 text-xs rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
              >
                返回
              </button>
              <button
                onClick={() => onChoose('remove-delete')}
                className="px-3 py-1.5 text-xs rounded bg-red-600 text-white"
                data-testid="delete-project-confirm-delete-files"
              >
                永久删除
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="text-sm font-medium mb-0.5">{t('project.delete.title')}</div>
            <div className="text-xs text-claude-textTertiary mb-3 break-all">
              「{projectName}」
            </div>
            <div className="space-y-2">
              {allowArchive && (
                <button
                  onClick={() => onChoose('archive')}
                  className="w-full text-left px-3 py-2 rounded-lg border border-claude-border hover:bg-claude-surfaceInset flex items-start gap-2"
                  data-testid="delete-project-archive"
                >
                  <ArchiveBoxIcon className="w-4 h-4 mt-0.5 shrink-0" />
                  <div>
                    <div className="text-sm text-claude-text">仅归档</div>
                    <div className="text-[11px] text-claude-textTertiary">
                      移到「已归档」，随时可恢复。文件保留。
                    </div>
                  </div>
                </button>
              )}
              <button
                onClick={() => onChoose('remove')}
                className="w-full text-left px-3 py-2 rounded-lg border border-claude-border hover:bg-claude-surfaceInset flex items-start gap-2"
                data-testid="delete-project-remove"
              >
                <TrashIcon className="w-4 h-4 mt-0.5 shrink-0" />
                <div>
                  <div className="text-sm text-claude-text">从 ClawDao 移除</div>
                  <div className="text-[11px] text-claude-textTertiary">
                    {t('project.delete.fromList')}
                  </div>
                </div>
              </button>
              <button
                onClick={() => setConfirmingDelete(true)}
                className="w-full text-left px-3 py-2 rounded-lg border border-red-200 dark:border-red-900/40 hover:bg-red-50 dark:hover:bg-red-950/20 flex items-start gap-2"
                data-testid="delete-project-remove-delete"
              >
                <TrashIcon className="w-4 h-4 mt-0.5 shrink-0 text-red-500" />
                <div>
                  <div className="text-sm text-red-500">移除并删除本地文件</div>
                  <div className="text-[11px] text-claude-textTertiary">
                    从列表删除，并永久删除磁盘文件夹。不可恢复。
                  </div>
                </div>
              </button>
            </div>
            <div className="flex justify-end mt-4">
              <button
                onClick={onCancel}
                className="px-3 py-1.5 text-xs rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
              >
                取消
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
