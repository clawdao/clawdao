/**
 * ProjectWorkspace — 应用即项目：完整项目工作区页（plan 200 W1~W4）
 *
 * 从应用卡片「详情」进入（`ProjectsPage` 内部路由态，**不新增侧栏 Tab**）。
 * 结构：面包屑 → 头部（名称 / 状态 / 来源 / 删除门）→ 统计条 →
 * 四页签（任务 / 计划 / 资产 / 成员，顺序固定）→ 右侧三卡（关联应用 / 执行配置 / 项目资料）。
 *
 * 数据全部来自 ddn-hub plan 060 接口（`projectWorkspaceApi`）；本地应用（无绑定）
 * 按降级展示，不报错。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeftIcon, ArrowPathIcon, TrashIcon } from '@heroicons/react/24/outline';
import type { Project } from '../types';
import {
  readProjectBinding,
  type ProjectBinding,
  type ProjectSourceKind,
} from '../services/projectBinding';
import {
  addWorkspaceMembers,
  completePlanItem,
  createAsset,
  createPlanItem,
  deleteAsset,
  deletePlanItem,
  errorMessage,
  fetchProjectWorkspace,
  hasPendingDeleteRequest,
  listDeleteRequests,
  submitDeleteRequest,
  updateExecutionConfig,
  updateMemberDuty,
  type ProjectAsset,
  type ProjectExecutionConfig,
  type ProjectMember,
  type ProjectPlanItem,
  type ProjectWorkspaceData,
  type ProjectWorkspaceTask,
} from '../services/projectWorkspaceApi';
import {
  WORKSPACE_TABS,
  WorkspacePanels,
  type WorkspaceTab,
} from './ProjectWorkspacePanels';
import { WorkspaceSideCards } from './ProjectWorkspaceSide';

export interface ProjectWorkspaceProps {
  project: Project;
  onBack: () => void;
  onOpen?: (project: Project) => void;
  onSettings?: (project: Project) => void;
  onDelete?: (project: Project) => void;
  connectorOptions?: string[];
  employeeOptions?: Array<{ id: string; name: string }>;
}

export const WORKSPACE_TAB_ORDER: WorkspaceTab[] = WORKSPACE_TABS.map((tab) => tab.id);

export function platformStatusLabel(status: unknown): string {
  if (status === null || status === undefined || Number.isNaN(Number(status))) return '未知';
  switch (Number(status)) {
    case 0:
      return '待启动';
    case 1:
      return '进行中';
    case 2:
      return '已完成';
    case 3:
      return '已删除';
    default:
      return '未知';
  }
}

export function workspaceSourceLabel(sourceType: unknown, bindingSource: ProjectSourceKind): string {
  const s = String(sourceType ?? '');
  if (s === 'implementation_claim') return '创意认领';
  if (s === 'feedback') return '反馈修复';
  if (s === 'template') return '模板';
  if (s === 'imported') return '导入';
  if (s === 'copied') return '复制';
  if (s === 'manual') return '手动创建';
  if (bindingSource === 'idea') return '创意认领';
  if (bindingSource === 'feedback') return '反馈修复';
  return '手动创建';
}

function isTaskDone(status: unknown): boolean {
  if (typeof status === 'string') {
    return ['done', 'completed', 'finished'].includes(status.toLowerCase());
  }
  return Number(status) === 2;
}

function isFiniteStatus(status: unknown): boolean {
  return status !== null && status !== undefined && Number.isFinite(Number(status));
}

export const ProjectWorkspace: React.FC<ProjectWorkspaceProps> = ({
  project,
  onBack,
  onOpen,
  onSettings,
  onDelete,
  connectorOptions,
  employeeOptions,
}) => {
  const [binding, setBinding] = useState<ProjectBinding | null>(null);
  const [workspace, setWorkspace] = useState<ProjectWorkspaceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [tab, setTab] = useState<WorkspaceTab>('tasks');
  const [busy, setBusy] = useState(false);
  const [savingExec, setSavingExec] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 删除门状态
  const [showRequest, setShowRequest] = useState(false);
  const [requestReason, setRequestReason] = useState('');
  const [requestPending, setRequestPending] = useState(false);
  const [requestSubmitting, setRequestSubmitting] = useState(false);
  const [requestMessage, setRequestMessage] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setWorkspace(null);
    setBinding(null);
    setActionError(null);
    setNotice(null);
    setShowRequest(false);
    setRequestPending(false);
    setRequestMessage(null);
    setRequestError(null);

    (async () => {
      const nextBinding = await readProjectBinding(project.path);
      if (cancelled) return;
      setBinding(nextBinding);
      if (!nextBinding.remoteProjectUuid) {
        setLoading(false);
        return;
      }
      try {
        const data = await fetchProjectWorkspace(nextBinding.remoteProjectUuid);
        if (cancelled) return;
        setWorkspace(data);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '获取项目工作区失败'));
      } finally {
        if (!cancelled) setLoading(false);
      }
      try {
        const records = await listDeleteRequests(nextBinding.remoteProjectUuid);
        if (!cancelled) setRequestPending(hasPendingDeleteRequest(records));
      } catch {
        // 删除申请列表失败不影响工作区展示
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [project.path, reloadKey]);

  const remoteUuid = binding?.remoteProjectUuid ?? null;
  const platformStatus = workspace?.project?.status;
  const statusKnown = isFiniteStatus(platformStatus);
  const deleteLocked = Boolean(remoteUuid) && statusKnown && (Number(platformStatus) === 1 || Number(platformStatus) === 2);
  const deleteUnknown = Boolean(remoteUuid) && !loading && !statusKnown;
  const deleteAllowed = !remoteUuid || (statusKnown && Number(platformStatus) === 0);

  const stats = useMemo(() => {
    const tasks = workspace?.tasks ?? [];
    const tasksTotal = tasks.length;
    const tasksDone = tasks.filter((t) => isTaskDone(t.status)).length;
    const planItems = workspace?.planItems ?? [];
    const plansTotal = planItems.length;
    const plansDone = planItems.filter((i) => i.status === 'done').length;
    const baseTotal = plansTotal || tasksTotal;
    const baseDone = plansTotal ? plansDone : tasksDone;
    const completion = baseTotal > 0 ? Math.round((baseDone / baseTotal) * 100) : 0;
    return {
      tasksTotal,
      tasksDone,
      plansTotal,
      plansDone,
      assetsTotal: (workspace?.assets ?? []).length,
      membersTotal: (workspace?.members ?? []).length,
      completion,
    };
  }, [workspace]);

  const sourceLabel = useMemo(
    () =>
      workspaceSourceLabel(
        workspace?.project?.sourceType,
        binding?.source ?? 'manual',
      ),
    [workspace, binding],
  );

  const statusText = remoteUuid
    ? statusKnown
      ? platformStatusLabel(platformStatus)
      : '状态未确认'
    : project.status === 'archived'
      ? '已归档'
      : '本地应用';

  const handleAddPlan = useCallback(
    async (title: string): Promise<boolean> => {
      if (!remoteUuid) return false;
      setBusy(true);
      setActionError(null);
      try {
        const item = await createPlanItem(remoteUuid, title);
        setWorkspace((cur) =>
          cur ? { ...cur, planItems: [...cur.planItems, item] } : cur,
        );
        return true;
      } catch (err) {
        setActionError(errorMessage(err, '新建计划事项失败'));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [remoteUuid],
  );

  const handleTogglePlan = useCallback(
    (item: ProjectPlanItem) => {
      if (!remoteUuid || !item.uuid) return;
      const nextDone = item.status !== 'done';
      setBusy(true);
      setActionError(null);
      void completePlanItem(item.uuid, nextDone)
        .then((updated) => {
          setWorkspace((cur) =>
            cur
              ? {
                  ...cur,
                  planItems: cur.planItems.map((p) =>
                    p.uuid === item.uuid
                      ? { ...p, ...updated, status: updated.status ?? (nextDone ? 'done' : 'todo') }
                      : p,
                  ),
                }
              : cur,
          );
        })
        .catch((err) => setActionError(errorMessage(err, '更新计划事项状态失败')))
        .finally(() => setBusy(false));
    },
    [remoteUuid],
  );

  const handleDeletePlan = useCallback(
    (item: ProjectPlanItem) => {
      if (!remoteUuid || !item.uuid) return;
      setBusy(true);
      setActionError(null);
      void deletePlanItem(item.uuid)
        .then(() => {
          setWorkspace((cur) =>
            cur ? { ...cur, planItems: cur.planItems.filter((p) => p.uuid !== item.uuid) } : cur,
          );
        })
        .catch((err) => setActionError(errorMessage(err, '删除计划事项失败')))
        .finally(() => setBusy(false));
    },
    [remoteUuid],
  );

  const handleAddAsset = useCallback(
    async (input: { name: string; type: string; url?: string }): Promise<boolean> => {
      if (!remoteUuid) return false;
      setBusy(true);
      setActionError(null);
      try {
        const asset = await createAsset(remoteUuid, input);
        setWorkspace((cur) => (cur ? { ...cur, assets: [...cur.assets, asset] } : cur));
        return true;
      } catch (err) {
        setActionError(errorMessage(err, '新建资产失败'));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [remoteUuid],
  );

  const handleDeleteAsset = useCallback(
    (asset: ProjectAsset) => {
      if (!remoteUuid || !asset.uuid) return;
      setBusy(true);
      setActionError(null);
      void deleteAsset(asset.uuid)
        .then(() => {
          setWorkspace((cur) =>
            cur ? { ...cur, assets: cur.assets.filter((a) => a.uuid !== asset.uuid) } : cur,
          );
        })
        .catch((err) => setActionError(errorMessage(err, '删除资产失败')))
        .finally(() => setBusy(false));
    },
    [remoteUuid],
  );

  const handleAddMember = useCallback(
    async (input: { userUuid: string; role: string; duty?: string }): Promise<boolean> => {
      if (!remoteUuid) return false;
      setBusy(true);
      setActionError(null);
      try {
        await addWorkspaceMembers(remoteUuid, {
          userUuids: [input.userUuid],
          role: input.role as 'admin' | 'member' | 'viewer',
          ...(input.duty ? { duty: input.duty } : {}),
        });
        const fresh = await fetchProjectWorkspace(remoteUuid);
        setWorkspace(fresh);
        return true;
      } catch (err) {
        setActionError(errorMessage(err, '添加项目成员失败'));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [remoteUuid],
  );

  const handleUpdateDuty = useCallback(
    (member: ProjectMember, duty: string) => {
      if (!remoteUuid || !member.uuid) return;
      setBusy(true);
      setActionError(null);
      void updateMemberDuty(member.uuid, duty)
        .then(() => {
          setWorkspace((cur) =>
            cur
              ? {
                  ...cur,
                  members: cur.members.map((m) =>
                    m.uuid === member.uuid
                      ? { ...m, metadata: { ...(m.metadata ?? {}), duty } }
                      : m,
                  ),
                }
              : cur,
          );
          setNotice('已更新成员职责');
        })
        .catch((err) => setActionError(errorMessage(err, '更新成员职责失败')))
        .finally(() => setBusy(false));
    },
    [remoteUuid],
  );

  const handleSaveExecutionConfig = useCallback(
    async (config: ProjectExecutionConfig): Promise<boolean> => {
      if (!remoteUuid) return false;
      setSavingExec(true);
      setActionError(null);
      try {
        const saved = await updateExecutionConfig(remoteUuid, config);
        setWorkspace((cur) => (cur ? { ...cur, executionConfig: saved } : cur));
        setNotice('已保存执行配置');
        return true;
      } catch (err) {
        setActionError(errorMessage(err, '保存执行配置失败'));
        return false;
      } finally {
        setSavingExec(false);
      }
    },
    [remoteUuid],
  );

  const handleTaskAction = useCallback(
    (kind: 'delegate' | 'accept', task: ProjectWorkspaceTask) => {
      const name = String(task.name ?? task.title ?? '未命名任务');
      setNotice(
        kind === 'delegate'
          ? `已把任务「${name}」交给 ClawDao 执行`
          : `已验收通过：「${name}」`,
      );
    },
    [],
  );

  const handleSubmitRequest = useCallback(async () => {
    if (!remoteUuid || requestSubmitting) return;
    setRequestSubmitting(true);
    setRequestError(null);
    try {
      await submitDeleteRequest(remoteUuid, requestReason);
      setRequestPending(true);
      setRequestMessage('已提交删除申请，等待平台管理员处理');
      setShowRequest(false);
    } catch (err) {
      setRequestError(errorMessage(err, '提交删除申请失败'));
    } finally {
      setRequestSubmitting(false);
    }
  }, [remoteUuid, requestReason, requestSubmitting]);

  return (
    <div data-testid="project-workspace" className="h-full w-full flex flex-col bg-claude-bg">
      {/* 顶部：面包屑 + 标题 + 删除门 */}
      <div className="px-4 py-3 border-b border-claude-border bg-claude-surface space-y-2">
        <div className="flex items-center gap-1.5 text-xs text-claude-textSecondary">
          <button
            type="button"
            data-testid="workspace-back"
            onClick={onBack}
            className="flex items-center gap-1 hover:text-claude-text"
          >
            <ArrowLeftIcon className="w-3.5 h-3.5" />
            我的应用
          </button>
          <span>›</span>
          <span data-testid="workspace-breadcrumb-name" className="text-claude-text truncate">
            {project.name}
          </span>
        </div>

        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 data-testid="workspace-title" className="text-base font-semibold text-claude-text truncate">
                {project.name}
              </h1>
              <span
                data-testid="workspace-status"
                className="text-[10px] px-2 py-0.5 rounded-full bg-claude-surfaceInset text-claude-textSecondary shrink-0"
              >
                {statusText}
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-claude-textSecondary flex items-center gap-3">
              <span data-testid="workspace-source-line">来源：{sourceLabel}</span>
              <span className="font-mono truncate" title={project.path}>{project.path}</span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onOpen && (
              <button
                type="button"
                data-testid="workspace-open"
                onClick={() => onOpen(project)}
                className="px-3 py-1.5 text-xs rounded-lg border border-claude-border text-claude-textSecondary hover:bg-claude-surfaceInset"
              >
                打开
              </button>
            )}
            {onSettings && (
              <button
                type="button"
                data-testid="workspace-settings"
                onClick={() => onSettings(project)}
                className="px-3 py-1.5 text-xs rounded-lg border border-claude-border text-claude-textSecondary hover:bg-claude-surfaceInset"
              >
                设置
              </button>
            )}
            {deleteLocked ? (
              <>
                <button
                  type="button"
                  data-testid="workspace-delete-btn"
                  disabled
                  title="仅平台管理员可删除"
                  className="px-3 py-1.5 text-xs rounded-lg border border-claude-border text-claude-textTertiary flex items-center gap-1 cursor-not-allowed"
                >
                  <TrashIcon className="w-3.5 h-3.5" />
                  删除
                </button>
                <span data-testid="workspace-delete-lock-hint" className="text-[11px] text-amber-600 dark:text-amber-400">
                  仅平台管理员可删除
                </span>
                {requestPending ? (
                  <span data-testid="workspace-delete-request-pending" className="text-[11px] text-claude-textSecondary">
                    已提交删除申请，等待平台管理员处理
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid="workspace-request-delete"
                    onClick={() => setShowRequest((v) => !v)}
                    className="px-3 py-1.5 text-xs rounded-lg bg-amber-500 text-white hover:opacity-90"
                  >
                    申请删除
                  </button>
                )}
              </>
            ) : deleteUnknown && !error ? (
              <>
                <button
                  type="button"
                  data-testid="workspace-delete-btn"
                  disabled
                  title="暂无法确认项目状态"
                  className="px-3 py-1.5 text-xs rounded-lg border border-claude-border text-claude-textTertiary flex items-center gap-1 cursor-not-allowed"
                >
                  <TrashIcon className="w-3.5 h-3.5" />
                  删除
                </button>
                <span data-testid="workspace-delete-state-hint" className="text-[11px] text-claude-textSecondary">
                  暂无法确认项目状态
                </span>
              </>
            ) : (
              <button
                type="button"
                data-testid="workspace-delete-btn"
                onClick={() => onDelete?.(project)}
                disabled={!deleteAllowed && Boolean(remoteUuid)}
                className="px-3 py-1.5 text-xs rounded-lg border border-red-200 dark:border-red-900/40 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/20 flex items-center gap-1 disabled:opacity-50"
              >
                <TrashIcon className="w-3.5 h-3.5" />
                删除
              </button>
            )}
          </div>
        </div>

        {requestMessage && (
          <div data-testid="workspace-delete-request-message" className="text-[11px] text-green-600 dark:text-green-400">
            {requestMessage}
          </div>
        )}
        {showRequest && deleteLocked && !requestPending && (
          <div
            data-testid="workspace-delete-request-box"
            className="p-3 rounded-lg border border-claude-border bg-claude-surfaceInset space-y-2"
          >
            <div className="text-xs text-claude-text">申请删除项目</div>
            <textarea
              data-testid="workspace-delete-request-reason"
              value={requestReason}
              onChange={(e) => setRequestReason(e.target.value)}
              rows={2}
              placeholder="填写删除原因（可选）"
              className="w-full bg-white dark:bg-claude-surface border border-claude-border rounded-lg px-2 py-1.5 text-xs text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent resize-none"
            />
            {requestError && (
              <div data-testid="workspace-delete-request-error" className="text-[11px] text-red-500">
                {requestError}
              </div>
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="workspace-delete-request-submit"
                onClick={() => void handleSubmitRequest()}
                disabled={requestSubmitting}
                className="px-3 py-1 text-xs rounded bg-amber-500 text-white disabled:opacity-50"
              >
                {requestSubmitting ? '提交中…' : '提交申请'}
              </button>
              <button
                type="button"
                onClick={() => setShowRequest(false)}
                className="px-3 py-1 text-xs rounded text-claude-textSecondary hover:bg-claude-surfaceInset"
              >
                取消
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 内容 */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {/* 统计条 */}
        <div data-testid="workspace-stats" className="flex flex-wrap items-center gap-4 px-3 py-2 rounded-xl border border-claude-border bg-white dark:bg-claude-surface text-xs">
          <span data-testid="workspace-stat-tasks">
            任务 {stats.tasksDone}/{stats.tasksTotal}
          </span>
          <span data-testid="workspace-stat-plans">
            计划 {stats.plansDone}/{stats.plansTotal}
          </span>
          <span data-testid="workspace-stat-assets">资产 {stats.assetsTotal}</span>
          <span data-testid="workspace-stat-members">成员 {stats.membersTotal}</span>
          <span data-testid="workspace-completion" className="ml-auto text-claude-textSecondary">
            完成度 {stats.completion}%
          </span>
        </div>

        {loading && (
          <div data-testid="workspace-loading" className="text-xs text-claude-textSecondary py-6 text-center">
            正在加载项目工作区…
          </div>
        )}

        {error && (
          <div
            data-testid="workspace-error"
            className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-red-200 dark:border-red-900/40 text-xs text-red-600 dark:text-red-400"
          >
            <span>{error}</span>
            <button
              type="button"
              data-testid="workspace-retry"
              onClick={() => setReloadKey((k) => k + 1)}
              className="flex items-center gap-1 text-claude-textSecondary hover:text-claude-text"
            >
              <ArrowPathIcon className="w-3.5 h-3.5" />
              重试
            </button>
          </div>
        )}

        {actionError && (
          <div
            data-testid="workspace-action-error"
            className="px-3 py-2 rounded-lg border border-red-200 dark:border-red-900/40 text-xs text-red-600 dark:text-red-400 flex items-center justify-between"
          >
            <span>{actionError}</span>
            <button type="button" onClick={() => setActionError(null)} className="text-claude-textSecondary">
              关闭
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_280px] gap-4">
          <div className="min-w-0">
            <div
              data-testid="workspace-tabs"
              role="tablist"
              className="flex items-center gap-1 border-b border-claude-borderLight mb-3"
            >
              {WORKSPACE_TABS.map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`workspace-tab-${item.id}`}
                    data-active={active ? 'true' : 'false'}
                    onClick={() => setTab(item.id)}
                    className={`px-3 py-1.5 text-xs rounded-t-lg transition-colors ${
                      active
                        ? 'text-claude-accent font-medium border-b-2 border-claude-accent -mb-px'
                        : 'text-claude-textSecondary hover:text-claude-text'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
            <WorkspacePanels
              tab={tab}
              workspace={workspace}
              remoteUuid={remoteUuid}
              busy={busy}
              notice={notice}
              onAddPlan={handleAddPlan}
              onTogglePlan={handleTogglePlan}
              onDeletePlan={handleDeletePlan}
              onAddAsset={handleAddAsset}
              onDeleteAsset={handleDeleteAsset}
              onAddMember={handleAddMember}
              onUpdateDuty={handleUpdateDuty}
              onTaskAction={handleTaskAction}
            />
          </div>
          <WorkspaceSideCards
            project={project}
            remoteUuid={remoteUuid}
            workspace={workspace}
            sourceLabel={sourceLabel}
            connectorOptions={connectorOptions}
            employeeOptions={employeeOptions}
            savingExec={savingExec}
            onSaveExecutionConfig={handleSaveExecutionConfig}
          />
        </div>
      </div>
    </div>
  );
};
