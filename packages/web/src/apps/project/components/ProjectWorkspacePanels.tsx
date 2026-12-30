/**
 * ProjectWorkspacePanels — 项目工作区的四页签内容（任务 / 计划 / 资产 / 成员）
 *
 * plan 200 W1/W2：纯展示 + 表单状态；所有平台调用由 `ProjectWorkspace` 注入，
 * 本组件不直接发请求（便于单测与测试 mock）。
 */

import React, { useState } from 'react';
import {
  PlusIcon,
  TrashIcon,
  CheckCircleIcon,
  SparklesIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from '@heroicons/react/24/outline';
import type {
  ProjectAsset,
  ProjectMember,
  ProjectPlanItem,
  ProjectWorkspaceData,
  ProjectWorkspaceTask,
} from '../services/projectWorkspaceApi';
import { memberDisplayName } from '../services/projectWorkspaceApi';

export type WorkspaceTab = 'tasks' | 'plans' | 'assets' | 'members';

export const WORKSPACE_TABS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'tasks', label: '任务' },
  { id: 'plans', label: '计划' },
  { id: 'assets', label: '资产' },
  { id: 'members', label: '成员' },
];

export const ASSET_TYPE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'doc', label: '文档' },
  { value: 'sheet', label: '表格' },
  { value: 'link', label: '链接' },
  { value: 'data', label: '数据' },
  { value: 'file', label: '文件' },
];

export function taskStatusLabel(status: unknown): string {
  if (typeof status === 'string') {
    const s = status.toLowerCase();
    if (['done', 'completed', 'finished'].includes(s)) return '已完成';
    if (['doing', 'running', 'in_progress', 'active'].includes(s)) return '进行中';
    if (['cancelled', 'canceled', 'closed'].includes(s)) return '已取消';
    return '就绪';
  }
  const n = Number(status);
  if (n === 2) return '已完成';
  if (n === 1) return '进行中';
  if (n === 3) return '已取消';
  return '就绪';
}

export interface WorkspacePanelsProps {
  tab: WorkspaceTab;
  workspace: ProjectWorkspaceData | null;
  remoteUuid: string | null;
  busy?: boolean;
  notice?: string | null;
  onAddPlan: (title: string) => Promise<boolean>;
  onTogglePlan: (item: ProjectPlanItem) => void;
  onDeletePlan: (item: ProjectPlanItem) => void;
  onAddAsset: (input: { name: string; type: string; url?: string }) => Promise<boolean>;
  onDeleteAsset: (asset: ProjectAsset) => void;
  onAddMember: (input: { userUuid: string; role: string; duty?: string }) => Promise<boolean>;
  onUpdateDuty: (member: ProjectMember, duty: string) => void;
  onTaskAction: (kind: 'delegate' | 'accept', task: ProjectWorkspaceTask) => void;
}

export const WorkspacePanels: React.FC<WorkspacePanelsProps> = (props) => {
  if (props.tab === 'tasks') return <TasksPanel {...props} />;
  if (props.tab === 'plans') return <PlansPanel {...props} />;
  if (props.tab === 'assets') return <AssetsPanel {...props} />;
  return <MembersPanel {...props} />;
};

const EmptyHint: React.FC<{ testId: string; text: string }> = ({ testId, text }) => (
  <div data-testid={testId} className="py-10 text-center text-xs text-claude-textSecondary">
    {text}
  </div>
);

const LocalOnlyHint: React.FC = () => (
  <div
    data-testid="workspace-panel-local-hint"
    className="mb-3 px-3 py-2 rounded-lg bg-claude-surfaceInset text-xs text-claude-textSecondary"
  >
    该应用未绑定平台项目：在平台创建或认领项目后，这里会显示对应的数据。
  </div>
);

const TasksPanel: React.FC<WorkspacePanelsProps> = ({
  workspace,
  remoteUuid,
  notice,
  onTaskAction,
}) => {
  const tasks = workspace?.tasks ?? [];
  const [expanded, setExpanded] = useState<string | null>(null);
  return (
    <div data-testid="workspace-panel-tasks">
      {notice && (
        <div
          data-testid="workspace-task-notice"
          className="mb-3 px-3 py-2 rounded-lg bg-claude-accent/10 text-xs text-claude-accent"
        >
          {notice}
        </div>
      )}
      {!remoteUuid && <LocalOnlyHint />}
      {tasks.length === 0 ? (
        <EmptyHint testId="workspace-tasks-empty" text="暂无任务" />
      ) : (
        <div className="space-y-2">
          {tasks.map((task, index) => {
            const key = String(task.uuid ?? task.id ?? `${task.name ?? 'task'}-${index}`);
            const name = String(task.name ?? task.title ?? '未命名任务');
            const open = expanded === key;
            return (
              <div
                key={key}
                data-testid="workspace-task-row"
                data-task-uuid={String(task.uuid ?? '')}
                className="rounded-lg border border-claude-border bg-white dark:bg-claude-surface"
              >
                <div className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm text-claude-text truncate">{name}</div>
                    <div className="text-[11px] text-claude-textSecondary">
                      状态：{taskStatusLabel(task.status)}
                      {task.category ? ` · 分类：${task.category}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      data-testid="workspace-task-delegate"
                      onClick={() => onTaskAction('delegate', task)}
                      className="px-2.5 py-1 text-xs rounded bg-claude-accent text-white hover:opacity-90 flex items-center gap-1"
                    >
                      <SparklesIcon className="w-3.5 h-3.5" />
                      交给 ClawDao 执行
                    </button>
                    <button
                      type="button"
                      data-testid="workspace-task-accept"
                      onClick={() => onTaskAction('accept', task)}
                      className="px-2.5 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-surfaceInset flex items-center gap-1"
                    >
                      <CheckCircleIcon className="w-3.5 h-3.5" />
                      验收通过
                    </button>
                    <button
                      type="button"
                      data-testid="workspace-task-detail"
                      onClick={() => setExpanded(open ? null : key)}
                      className="px-2 py-1 text-xs rounded text-claude-textSecondary hover:bg-claude-surfaceInset flex items-center gap-0.5"
                    >
                      {open ? (
                        <ChevronDownIcon className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRightIcon className="w-3.5 h-3.5" />
                      )}
                      详情
                    </button>
                  </div>
                </div>
                {open && (
                  <div
                    data-testid="workspace-task-detail-body"
                    className="px-3 pb-3 pt-1 border-t border-claude-borderLight text-xs text-claude-textSecondary space-y-1"
                  >
                    <div>任务编号：{String(task.uuid ?? task.id ?? '—')}</div>
                    <div>负责人：{String(task.assigneeUuid ?? '未指派')}</div>
                    <div>描述：{String(task.description || '暂无描述')}</div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

const PlansPanel: React.FC<WorkspacePanelsProps> = ({
  workspace,
  remoteUuid,
  busy,
  onAddPlan,
  onTogglePlan,
  onDeletePlan,
}) => {
  const items = workspace?.planItems ?? [];
  const [title, setTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const canWrite = Boolean(remoteUuid);
  const submit = async () => {
    const text = title.trim();
    if (!text || submitting || !canWrite) return;
    setSubmitting(true);
    try {
      const ok = await onAddPlan(text);
      if (ok) setTitle('');
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <div data-testid="workspace-panel-plans">
      {!remoteUuid && <LocalOnlyHint />}
      {canWrite && (
        <div className="flex items-center gap-2 mb-3">
          <input
            data-testid="workspace-plan-input"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit();
            }}
            placeholder="新增计划事项…"
            className="flex-1 bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
          />
          <button
            type="button"
            data-testid="workspace-plan-add"
            onClick={() => void submit()}
            disabled={!title.trim() || submitting || busy}
            className="px-3 py-2 text-xs rounded-lg bg-claude-accent text-white disabled:opacity-50 flex items-center gap-1"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            添加计划
          </button>
        </div>
      )}
      {items.length === 0 ? (
        <EmptyHint testId="workspace-plans-empty" text="暂无计划事项" />
      ) : (
        <div className="space-y-1.5">
          {items.map((item) => {
            const done = item.status === 'done';
            return (
              <div
                key={item.uuid || item.title}
                data-testid="workspace-plan-row"
                className="flex items-center gap-2 px-3 py-2 rounded-lg border border-claude-border bg-white dark:bg-claude-surface"
              >
                <button
                  type="button"
                  data-testid={`workspace-plan-toggle-${item.uuid}`}
                  onClick={() => onTogglePlan(item)}
                  disabled={!canWrite || busy}
                  className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                    done
                      ? 'bg-green-500 border-green-500 text-white'
                      : 'border-claude-border text-transparent hover:border-claude-accent'
                  }`}
                  title={done ? '标记为未完成' : '标记为完成'}
                >
                  ✓
                </button>
                <span
                  className={`text-sm flex-1 truncate ${
                    done ? 'line-through text-claude-textSecondary' : 'text-claude-text'
                  }`}
                >
                  {item.title || '未命名事项'}
                </span>
                {canWrite && (
                  <button
                    type="button"
                    data-testid={`workspace-plan-delete-${item.uuid}`}
                    onClick={() => onDeletePlan(item)}
                    disabled={busy}
                    className="text-claude-textTertiary hover:text-red-500"
                    title="删除计划事项"
                  >
                    <TrashIcon className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

const AssetsPanel: React.FC<WorkspacePanelsProps> = ({
  workspace,
  remoteUuid,
  busy,
  onAddAsset,
  onDeleteAsset,
}) => {
  const assets = workspace?.assets ?? [];
  const [name, setName] = useState('');
  const [type, setType] = useState('doc');
  const [url, setUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const canWrite = Boolean(remoteUuid);
  const submit = async () => {
    const text = name.trim();
    if (!text || submitting || !canWrite) return;
    setSubmitting(true);
    try {
      const ok = await onAddAsset({ name: text, type, url: url.trim() || undefined });
      if (ok) {
        setName('');
        setUrl('');
      }
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <div data-testid="workspace-panel-assets">
      {!remoteUuid && <LocalOnlyHint />}
      {canWrite && (
        <div className="flex items-center gap-2 mb-3">
          <input
            data-testid="workspace-asset-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="资产名称"
            className="flex-1 bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
          />
          <select
            data-testid="workspace-asset-type"
            value={type}
            onChange={(e) => setType(e.target.value)}
            className="bg-claude-surfaceInset border border-claude-border rounded-lg px-2 py-2 text-sm text-claude-text"
          >
            {ASSET_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <input
            data-testid="workspace-asset-url"
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="链接（可选）"
            className="w-36 bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
          />
          <button
            type="button"
            data-testid="workspace-asset-add"
            onClick={() => void submit()}
            disabled={!name.trim() || submitting || busy}
            className="px-3 py-2 text-xs rounded-lg bg-claude-accent text-white disabled:opacity-50 flex items-center gap-1"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            添加资产
          </button>
        </div>
      )}
      {assets.length === 0 ? (
        <EmptyHint testId="workspace-assets-empty" text="暂无资产" />
      ) : (
        <div className="space-y-1.5">
          {assets.map((asset) => (
            <div
              key={asset.uuid || asset.name}
              data-testid="workspace-asset-row"
              className="flex items-center gap-2 px-3 py-2 rounded-lg border border-claude-border bg-white dark:bg-claude-surface"
            >
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary shrink-0">
                {ASSET_TYPE_OPTIONS.find((opt) => opt.value === asset.type)?.label || asset.type}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-sm text-claude-text truncate">{asset.name || '未命名资产'}</div>
                {asset.url && (
                  <div className="text-[11px] text-claude-textSecondary truncate">{asset.url}</div>
                )}
              </div>
              {canWrite && (
                <button
                  type="button"
                  data-testid={`workspace-asset-delete-${asset.uuid}`}
                  onClick={() => onDeleteAsset(asset)}
                  disabled={busy}
                  className="text-claude-textTertiary hover:text-red-500"
                  title="删除资产"
                >
                  <TrashIcon className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const ROLE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'member', label: '成员' },
  { value: 'admin', label: '管理员' },
  { value: 'viewer', label: '只读' },
];

const MembersPanel: React.FC<WorkspacePanelsProps> = ({
  workspace,
  remoteUuid,
  busy,
  onAddMember,
  onUpdateDuty,
}) => {
  const members = workspace?.members ?? [];
  const [userUuid, setUserUuid] = useState('');
  const [role, setRole] = useState('member');
  const [duty, setDuty] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [draftDuty, setDraftDuty] = useState<Record<string, string>>({});
  const canWrite = Boolean(remoteUuid);

  const submit = async () => {
    const uuid = userUuid.trim();
    if (!uuid || submitting || !canWrite) return;
    setSubmitting(true);
    try {
      const ok = await onAddMember({ userUuid: uuid, role, duty: duty.trim() || undefined });
      if (ok) {
        setUserUuid('');
        setDuty('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div data-testid="workspace-panel-members">
      {!remoteUuid && <LocalOnlyHint />}
      {canWrite && (
        <div className="flex items-center gap-2 mb-3">
          <input
            data-testid="workspace-member-user"
            type="text"
            value={userUuid}
            onChange={(e) => setUserUuid(e.target.value)}
            placeholder="成员用户 UUID"
            className="flex-1 bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
          />
          <select
            data-testid="workspace-member-role"
            value={role}
            onChange={(e) => setRole(e.target.value)}
            className="bg-claude-surfaceInset border border-claude-border rounded-lg px-2 py-2 text-sm text-claude-text"
          >
            {ROLE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <input
            data-testid="workspace-member-duty-input"
            type="text"
            value={duty}
            onChange={(e) => setDuty(e.target.value)}
            placeholder="职责（可选）"
            className="w-36 bg-claude-surfaceInset border border-claude-border rounded-lg px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
          />
          <button
            type="button"
            data-testid="workspace-member-add"
            onClick={() => void submit()}
            disabled={!userUuid.trim() || submitting || busy}
            className="px-3 py-2 text-xs rounded-lg bg-claude-accent text-white disabled:opacity-50 flex items-center gap-1"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            添加成员
          </button>
        </div>
      )}
      {members.length === 0 ? (
        <EmptyHint testId="workspace-members-empty" text="暂无成员" />
      ) : (
        <div className="space-y-1.5">
          {members.map((member, index) => {
            const key = String(member.uuid ?? member.userUuid ?? index);
            const currentDuty = String(member.metadata?.duty ?? '');
            const draft = draftDuty[key] ?? currentDuty;
            return (
              <div
                key={key}
                data-testid="workspace-member-row"
                className="flex items-center gap-2 px-3 py-2 rounded-lg border border-claude-border bg-white dark:bg-claude-surface"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-claude-text truncate">
                    {memberDisplayName(member)}
                  </div>
                  <div className="text-[11px] text-claude-textSecondary">
                    角色：{member.role || 'member'}
                  </div>
                </div>
                <input
                  data-testid={`workspace-member-duty-${key}`}
                  type="text"
                  value={draft}
                  onChange={(e) => setDraftDuty((cur) => ({ ...cur, [key]: e.target.value }))}
                  disabled={!canWrite || busy}
                  placeholder="职责"
                  className="w-32 bg-claude-surfaceInset border border-claude-border rounded-md px-2 py-1 text-xs text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
                />
                {canWrite && (
                  <button
                    type="button"
                    data-testid={`workspace-member-duty-save-${key}`}
                    onClick={() => onUpdateDuty(member, draft)}
                    disabled={busy || draft === currentDuty}
                    className="px-2 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-surfaceInset disabled:opacity-50"
                  >
                    保存职责
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
