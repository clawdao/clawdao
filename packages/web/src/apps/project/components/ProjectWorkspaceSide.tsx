/**
 * ProjectWorkspaceSide — 项目工作区右侧三卡（关联应用 / 执行配置 / 项目资料）
 *
 * plan 200 W1/W2。执行配置只写冻结键 `instruction / connectors / employees`。
 */

import React, { useMemo, useState } from 'react';
import { PencilSquareIcon, GlobeAltIcon, CheckIcon } from '@heroicons/react/24/outline';
import type { Project } from '../types';
import type { ProjectExecutionConfig, ProjectWorkspaceData } from '../services/projectWorkspaceApi';
import { onlineInfoFromWorkspace } from '../services/projectWorkspaceApi';

export interface WorkspaceSideCardsProps {
  project: Project;
  remoteUuid: string | null;
  workspace: ProjectWorkspaceData | null;
  sourceLabel: string;
  connectorOptions?: string[];
  employeeOptions?: Array<{ id: string; name: string }>;
  savingExec?: boolean;
  onSaveExecutionConfig: (config: ProjectExecutionConfig) => Promise<boolean>;
}

function formatDate(value: unknown): string {
  if (typeof value !== 'string' || !value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

const Card: React.FC<{ testId: string; title: string; children: React.ReactNode }> = ({
  testId,
  title,
  children,
}) => (
  <section
    data-testid={testId}
    className="rounded-xl border border-claude-border bg-white dark:bg-claude-surface p-3 space-y-2"
  >
    <h3 className="text-xs font-semibold text-claude-text">{title}</h3>
    {children}
  </section>
);

export const WorkspaceSideCards: React.FC<WorkspaceSideCardsProps> = ({
  project,
  remoteUuid,
  workspace,
  sourceLabel,
  connectorOptions = [],
  employeeOptions = [],
  savingExec,
  onSaveExecutionConfig,
}) => {
  const online = onlineInfoFromWorkspace(workspace);
  const app = workspace?.app ?? null;
  const exec = workspace?.executionConfig ?? { instruction: '', connectors: [], employees: [] };
  const [editing, setEditing] = useState(false);
  const [instruction, setInstruction] = useState(exec.instruction);
  const [connectors, setConnectors] = useState<string[]>(exec.connectors);
  const [employees, setEmployees] = useState(exec.employees);

  const allConnectors = useMemo(() => {
    const set = new Set<string>([...exec.connectors, ...connectorOptions]);
    return Array.from(set).filter(Boolean);
  }, [exec.connectors, connectorOptions]);

  const allEmployees = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const item of [...exec.employees, ...employeeOptions]) {
      if (item?.id) map.set(item.id, { id: item.id, name: item.name || item.id });
    }
    return Array.from(map.values());
  }, [exec.employees, employeeOptions]);

  const startEdit = () => {
    setInstruction(exec.instruction);
    setConnectors([...exec.connectors]);
    setEmployees([...exec.employees]);
    setEditing(true);
  };

  const toggleConnector = (id: string) => {
    setConnectors((cur) => (cur.includes(id) ? cur.filter((c) => c !== id) : [...cur, id]));
  };

  const toggleEmployee = (id: string) => {
    setEmployees((cur) => {
      if (cur.some((e) => e.id === id)) return cur.filter((e) => e.id !== id);
      const found = allEmployees.find((e) => e.id === id);
      return [...cur, found ?? { id, name: id }];
    });
  };

  const save = async () => {
    const ok = await onSaveExecutionConfig({ instruction, connectors, employees });
    if (ok) setEditing(false);
  };

  const ownerUuid = asText(workspace?.project?.ownerUuid) || asText(workspace?.project?.creatorUuid);

  return (
    <aside data-testid="workspace-side-cards" className="space-y-3">
      {/* 关联应用 */}
      <Card testId="workspace-card-app" title="关联应用">
        {!remoteUuid ? (
          <div className="text-[11px] text-claude-textSecondary space-y-1">
            <div>本地应用（未关联平台项目）</div>
            <div className="font-mono break-all">{project.path}</div>
          </div>
        ) : (
          <div className="text-xs space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-claude-text truncate">
                {asText(app?.name) || project.name}
              </span>
              <span
                data-testid="workspace-app-status"
                data-online={online.online ? 'true' : 'false'}
                className={`text-[10px] px-1.5 py-0.5 rounded-full shrink-0 ${
                  online.online
                    ? 'bg-green-50 text-green-600 dark:bg-green-900/20 dark:text-green-400'
                    : 'bg-claude-surfaceInset text-claude-textSecondary'
                }`}
              >
                {online.online ? '已上线' : '未上线'}
              </span>
            </div>
            {online.slug && (
              <div data-testid="workspace-app-slug" className="text-[11px] text-claude-textSecondary">
                标识：{online.slug}
              </div>
            )}
            {online.url && (
              <div
                data-testid="workspace-app-url"
                className="text-[11px] text-claude-accent font-mono break-all flex items-center gap-1"
              >
                <GlobeAltIcon className="w-3.5 h-3.5 shrink-0" />
                {online.url}
              </div>
            )}
            {!app && (
              <div className="text-[11px] text-claude-textSecondary">
                平台项目尚未关联在线应用实例
              </div>
            )}
          </div>
        )}
      </Card>

      {/* 执行配置 */}
      <Card testId="workspace-card-exec" title="执行配置">
        {!editing ? (
          <div className="space-y-2 text-xs">
            <div>
              <div className="text-[11px] text-claude-textSecondary mb-0.5">执行指令</div>
              <div data-testid="workspace-exec-instruction-text" className="text-claude-text whitespace-pre-wrap break-words">
                {exec.instruction || '未配置执行指令'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-claude-textSecondary mb-0.5">连接器</div>
              <div data-testid="workspace-exec-connectors-text" className="flex flex-wrap gap-1">
                {exec.connectors.length === 0 ? (
                  <span className="text-claude-textTertiary">未选择</span>
                ) : (
                  exec.connectors.map((id) => (
                    <span key={id} className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset">
                      {id}
                    </span>
                  ))
                )}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-claude-textSecondary mb-0.5">员工</div>
              <div data-testid="workspace-exec-employees-text" className="flex flex-wrap gap-1">
                {exec.employees.length === 0 ? (
                  <span className="text-claude-textTertiary">未选择</span>
                ) : (
                  exec.employees.map((e) => (
                    <span key={e.id} className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset">
                      {e.name || e.id}
                    </span>
                  ))
                )}
              </div>
            </div>
            <button
              type="button"
              data-testid="workspace-exec-edit"
              disabled={!remoteUuid}
              onClick={startEdit}
              className="px-2.5 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-surfaceInset disabled:opacity-50 flex items-center gap-1"
            >
              <PencilSquareIcon className="w-3.5 h-3.5" />
              编辑执行配置
            </button>
          </div>
        ) : (
          <div data-testid="workspace-exec-form" className="space-y-2 text-xs">
            <div>
              <div className="text-[11px] text-claude-textSecondary mb-1">执行指令</div>
              <textarea
                data-testid="workspace-exec-instruction"
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                rows={3}
                className="w-full bg-claude-surfaceInset border border-claude-border rounded-lg px-2 py-1.5 text-xs text-claude-text focus:outline-none focus:ring-1 focus:ring-claude-accent resize-none"
              />
            </div>
            <div>
              <div className="text-[11px] text-claude-textSecondary mb-1">连接器</div>
              {allConnectors.length === 0 ? (
                <div className="text-[11px] text-claude-textTertiary">未检测到已启用的连接器</div>
              ) : (
                <div className="space-y-1">
                  {allConnectors.map((id) => (
                    <label key={id} className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        data-testid={`workspace-exec-connector-${id}`}
                        checked={connectors.includes(id)}
                        onChange={() => toggleConnector(id)}
                        className="w-3.5 h-3.5 rounded border-claude-border text-claude-accent"
                      />
                      <span>{id}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
            <div>
              <div className="text-[11px] text-claude-textSecondary mb-1">员工</div>
              {allEmployees.length === 0 ? (
                <div className="text-[11px] text-claude-textTertiary">暂无可选员工</div>
              ) : (
                <div className="space-y-1">
                  {allEmployees.map((e) => (
                    <label key={e.id} className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        data-testid={`workspace-exec-employee-${e.id}`}
                        checked={employees.some((x) => x.id === e.id)}
                        onChange={() => toggleEmployee(e.id)}
                        className="w-3.5 h-3.5 rounded border-claude-border text-claude-accent"
                      />
                      <span>{e.name || e.id}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="workspace-exec-save"
                onClick={() => void save()}
                disabled={savingExec}
                className="px-2.5 py-1 text-xs rounded bg-claude-accent text-white disabled:opacity-50 flex items-center gap-1"
              >
                <CheckIcon className="w-3.5 h-3.5" />
                保存
              </button>
              <button
                type="button"
                data-testid="workspace-exec-cancel"
                onClick={() => setEditing(false)}
                disabled={savingExec}
                className="px-2.5 py-1 text-xs rounded border border-claude-border text-claude-textSecondary"
              >
                取消
              </button>
            </div>
          </div>
        )}
      </Card>

      {/* 项目资料 */}
      <Card testId="workspace-card-info" title="项目资料">
        <div className="text-xs space-y-1">
          <div className="flex justify-between gap-2">
            <span className="text-claude-textSecondary">来源</span>
            <span data-testid="workspace-source" className="text-claude-text">{sourceLabel}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-claude-textSecondary">负责人</span>
            <span data-testid="workspace-owner" className="text-claude-text truncate">
              {ownerUuid || '—'}
            </span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-claude-textSecondary">创建时间</span>
            <span className="text-claude-text">
              {formatDate(workspace?.project?.createdAt ?? project.createdAt)}
            </span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-claude-textSecondary">更新时间</span>
            <span className="text-claude-text">
              {formatDate(workspace?.project?.updatedAt ?? project.updatedAt)}
            </span>
          </div>
          {remoteUuid && (
            <div className="pt-1 border-t border-claude-borderLight">
              <div className="text-[11px] text-claude-textSecondary">项目编号</div>
              <div className="text-[11px] font-mono text-claude-text break-all">{remoteUuid}</div>
            </div>
          )}
        </div>
      </Card>
    </aside>
  );
};
