/**
 * ProjectDeleteGate — 应用删除权限门（plan 200 W4）
 *
 * 规则（与 ddn-hub plan 060 服务端一致）：
 * - 本地应用（无远端绑定）：直接走现有 `DeleteProjectDialog`（归档 / 移除 / 移除并删文件）；
 * - 远端项目 status=0（待启动）：可删除 —— 先调平台删除，成功后再执行本地移除；
 * - 远端项目 status=1/2（进行中 / 已完成）：锁定，显示「仅平台管理员可删除」，
 *   可提交删除申请（`POST /api/v1/project/projects/:uuid/delete-requests`）；
 * - 服务端 403 `PROJECT_DELETE_ADMIN_ONLY` 时展示服务端原文并切换到锁定态。
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { Project } from '../types';
import { readProjectBinding } from '../services/projectBinding';
import {
  deleteRemoteProject,
  errorMessage,
  fetchProjectWorkspace,
  hasPendingDeleteRequest,
  isAdminOnlyDeleteError,
  listDeleteRequests,
  submitDeleteRequest,
} from '../services/projectWorkspaceApi';
import { DeleteProjectDialog, type DeleteChoice } from './DeleteProjectDialog';

export interface ProjectDeleteGateProps {
  project: Project;
  onCancel: () => void;
  onProceedLocal: (choice: DeleteChoice) => void;
}

type GateState =
  | { mode: 'loading' }
  | { mode: 'error'; message: string }
  | { mode: 'local' }
  | { mode: 'remote-deletable'; remoteUuid: string }
  | { mode: 'locked'; remoteUuid: string; platformStatus: number; pending: boolean };

export const ProjectDeleteGate: React.FC<ProjectDeleteGateProps> = ({
  project,
  onCancel,
  onProceedLocal,
}) => {
  const [state, setState] = useState<GateState>({ mode: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState({ mode: 'loading' });
    setError(null);
    setSuccessMessage(null);

    (async () => {
      const binding = await readProjectBinding(project.path);
      if (cancelled) return;
      if (!binding.remoteProjectUuid) {
        setState({ mode: 'local' });
        return;
      }
      const remoteUuid = binding.remoteProjectUuid;
      try {
        const ws = await fetchProjectWorkspace(remoteUuid);
        if (cancelled) return;
        const status = Number(ws.project?.status);
        if (status === 0) {
          setState({ mode: 'remote-deletable', remoteUuid });
          return;
        }
        let pending = false;
        try {
          pending = hasPendingDeleteRequest(await listDeleteRequests(remoteUuid));
        } catch {
          pending = false;
        }
        if (cancelled) return;
        setState({
          mode: 'locked',
          remoteUuid,
          platformStatus: Number.isFinite(status) ? status : -1,
          pending,
        });
      } catch (err) {
        if (!cancelled) {
          setState({ mode: 'error', message: errorMessage(err, '无法确认项目状态') });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [project.path, reloadKey]);

  const handleChoose = useCallback(
    (choice: DeleteChoice) => {
      if (state.mode === 'local') {
        onProceedLocal(choice);
        return;
      }
      if (state.mode !== 'remote-deletable') return;
      if (busy) return;
      setBusy(true);
      setError(null);
      void deleteRemoteProject(state.remoteUuid)
        .then(() => {
          onProceedLocal(choice);
        })
        .catch((err) => {
          if (isAdminOnlyDeleteError(err)) {
            setState({
              mode: 'locked',
              remoteUuid: state.remoteUuid,
              platformStatus: 1,
              pending: false,
            });
            setError(errorMessage(err));
            return;
          }
          setError(errorMessage(err, '删除平台项目失败'));
        })
        .finally(() => setBusy(false));
    },
    [state, busy, onProceedLocal],
  );

  const handleSubmitRequest = useCallback(async () => {
    if (state.mode !== 'locked' || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await submitDeleteRequest(state.remoteUuid, reason);
      setState({ ...state, pending: true });
      setSuccessMessage('已提交删除申请，等待平台管理员处理');
    } catch (err) {
      setError(errorMessage(err, '提交删除申请失败'));
    } finally {
      setSubmitting(false);
    }
  }, [state, submitting, reason]);

  if (state.mode === 'loading') {
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40">
        <div
          data-testid="delete-gate-loading"
          className="w-80 bg-claude-surface border border-claude-border rounded-lg shadow-xl p-4 text-sm text-claude-textSecondary"
        >
          正在确认项目状态…
        </div>
      </div>
    );
  }

  if (state.mode === 'error') {
    return (
      <div
        className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40"
        onMouseDown={onCancel}
      >
        <div
          data-testid="delete-gate-error"
          className="w-96 max-w-[90vw] bg-claude-surface border border-claude-border rounded-lg shadow-xl p-4 space-y-3"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="text-sm font-medium text-red-500">无法确认项目状态</div>
          <div className="text-xs text-claude-textSecondary break-all">{state.message}</div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="px-3 py-1.5 text-xs rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
            >
              取消
            </button>
            <button
              type="button"
              data-testid="delete-gate-retry"
              onClick={() => setReloadKey((k) => k + 1)}
              className="px-3 py-1.5 text-xs rounded bg-claude-accent text-white"
            >
              重试
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (state.mode === 'locked') {
    return (
      <div
        className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40"
        onMouseDown={onCancel}
      >
        <div
          data-testid="delete-project-locked"
          role="dialog"
          className="w-96 max-w-[90vw] bg-claude-surface border border-claude-border rounded-lg shadow-xl p-4 space-y-3"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="text-sm font-medium text-amber-600 dark:text-amber-400">
            仅平台管理员可删除
          </div>
          <div className="text-xs text-claude-textSecondary">
            「{project.name}」已启动或已完成，仅平台管理员可删除；如需删除请提交申请，由平台管理员审核处理。
          </div>
          {error && (
            <div data-testid="delete-request-error" className="text-xs text-red-500 break-all">
              {error}
            </div>
          )}
          {state.pending || successMessage ? (
            <div data-testid="delete-request-success" className="text-xs text-green-600 dark:text-green-400">
              {successMessage || '已提交删除申请，等待平台管理员处理'}
            </div>
          ) : (
            <>
              <textarea
                data-testid="delete-request-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={2}
                placeholder="填写删除原因（可选）"
                className="w-full bg-claude-surfaceInset border border-claude-border rounded-lg px-2 py-1.5 text-xs text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent resize-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onCancel}
                  className="px-3 py-1.5 text-xs rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="delete-request-submit"
                  onClick={() => void handleSubmitRequest()}
                  disabled={submitting}
                  className="px-3 py-1.5 text-xs rounded bg-amber-500 text-white disabled:opacity-50"
                >
                  {submitting ? '提交中…' : '申请删除'}
                </button>
              </div>
            </>
          )}
          {(state.pending || successMessage) && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onCancel}
                className="px-3 py-1.5 text-xs rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
              >
                关闭
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // local / remote-deletable
  return (
    <>
      {error && (
        <div
          data-testid="delete-gate-action-error"
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[110] px-4 py-2 rounded-lg bg-red-600 text-white text-xs shadow-lg"
        >
          {error}
        </div>
      )}
      {busy ? (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40">
          <div
            data-testid="delete-gate-busy"
            className="w-72 bg-claude-surface border border-claude-border rounded-lg shadow-xl p-4 text-sm text-claude-textSecondary"
          >
            正在删除平台项目…
          </div>
        </div>
      ) : (
        <DeleteProjectDialog
          projectName={project.name}
          projectPath={project.path}
          allowArchive={project.status === 'active'}
          onChoose={handleChoose}
          onCancel={onCancel}
        />
      )}
    </>
  );
};
