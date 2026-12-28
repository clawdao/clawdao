/**
 * ProjectDetail — 项目详情页
 *
 * 展示项目的详细信息，包括关联的会话列表、CEO 对话列表、项目文件等。
 * 这是打开项目后的主视图。
 */

import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeftIcon,
  FolderOpenIcon,
  ChatBubbleLeftRightIcon,
  UserIcon,
  DocumentTextIcon,
  GlobeAltIcon,
  CodeBracketIcon,
  PlayIcon,
  StopIcon,
  ArrowPathIcon,
} from '@heroicons/react/24/solid';
import type { Project, ProjectSummary, ProtocolTaskRecord } from '../types';
import { useProjectMeta } from '../hooks/useProjectMeta';
import { getProjectStatus, startProject, stopProject } from '../../../services/project/runtime';
import { listProjectTasks } from '../../../services/project/protocol';

export interface ProjectDetailProps {
  project: Project;
  summary?: ProjectSummary;
  onBack: () => void;
  onEdit: () => void;
}

export const ProjectDetail: React.FC<ProjectDetailProps> = ({
  project,
  summary,
  onBack,
  onEdit,
}) => {
  const { t } = useTranslation();
  const { state } = useProjectMeta(project.path);
  const meta = state.status === 'ok' ? state.meta : null;
  const protocolActions = meta?.protocol?.actions;
  
  const [runtimeStatus, setRuntimeStatus] = useState<{ running: boolean; healthy: boolean; uptime?: number; version?: string }>({ running: false, healthy: false });
  const [tasks, setTasks] = useState<ProtocolTaskRecord[]>([]);
  const [starting, setStarting] = useState(false);

  // 轮询运行状态和任务列表
  useEffect(() => {
    if (!protocolActions || Object.keys(protocolActions).length === 0) return;
    const poll = async () => {
      const status = await getProjectStatus(project.path);
      setRuntimeStatus(status);
      if (status.healthy) {
        const taskList = await listProjectTasks(project.path);
        setTasks(taskList);
      }
    };
    poll();
    const interval = setInterval(poll, 5000);
    return () => clearInterval(interval);
  }, [project.path, protocolActions]);

  const handleStart = async () => {
    setStarting(true);
    await startProject(project.path);
    setStarting(false);
  };

  const handleStop = async () => {
    await stopProject(project.path);
    setRuntimeStatus({ running: false, healthy: false, uptime: 0, version: '' });
    setTasks([]);
  };

  const sourceLabels: Record<string, string> = {
    local: t('project.detail.localApp'),
    git: 'Git 仓库',
    downloaded: '已下载',
    template: '模板',
  };

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="flex items-center gap-3 px-4 py-3 border-b border-claude-border">
        <button
          onClick={onBack}
          className="w-8 h-8 rounded-lg hover:bg-claude-bg flex items-center justify-center text-claude-textSecondary"
        >
          <ArrowLeftIcon className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-3 flex-1">
          <div className="w-10 h-10 rounded-xl bg-claude-accent/10 flex items-center justify-center">
            <FolderOpenIcon className="w-6 h-6 text-claude-accent" />
          </div>
          <div>
            <h2 className="font-semibold text-claude-text">{project.name}</h2>
            <p className="text-xs text-claude-textSecondary">{sourceLabels[project.sourceType]}</p>
          </div>
        </div>
        <button
          onClick={onEdit}
          className="px-3 py-1.5 text-sm text-claude-textSecondary hover:text-claude-text rounded-lg hover:bg-claude-bg transition-colors"
        >
          设置
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* 描述 */}
        {project.description && (
          <div className="bg-claude-surface rounded-xl border border-claude-border p-4">
            <p className="text-sm text-claude-textSecondary">{project.description}</p>
          </div>
        )}

        {/* 标签 */}
        {project.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {project.tags.map((tag) => (
              <span
                key={tag}
                className="text-xs px-2.5 py-1 bg-claude-bg rounded-md text-claude-textSecondary border border-claude-borderLight"
              >
                {tag}
              </span>
            ))}
          </div>
        )}

        {/* ClawDao 协议状态 */}
        {protocolActions && Object.keys(protocolActions).length > 0 && (
          <div className="bg-claude-surface rounded-xl border border-claude-border p-4 space-y-3">
            {/* 能力标签 */}
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(protocolActions).sort().map(([id, action]: [string, any]) => (
                <span
                  key={id}
                  className="text-xs px-2.5 py-1 bg-blue-50 dark:bg-blue-900/20 rounded-md text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-800"
                  title={action.description || action.name}
                >
                  {action.name || id}
                </span>
              ))}
            </div>

            {/* 运行状态 */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full ${runtimeStatus.healthy ? 'bg-green-500' : runtimeStatus.running ? 'bg-yellow-500' : 'bg-gray-400'}`} />
                <span className="text-sm text-claude-text">
                  {runtimeStatus.healthy ? '运行中' : runtimeStatus.running ? '启动中...' : '未启动'}
                </span>
                {runtimeStatus.version && (
                  <span className="text-xs text-claude-textSecondary">v{runtimeStatus.version}</span>
                )}
                {runtimeStatus.uptime > 0 && (
                  <span className="text-xs text-claude-textSecondary">
                    已运行 {Math.floor(runtimeStatus.uptime / 60)} 分钟
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {runtimeStatus.healthy && (
                  <button
                    onClick={handleStop}
                    className="px-3 py-1 text-xs bg-red-500 text-white rounded-lg hover:bg-red-600 transition-colors flex items-center gap-1"
                  >
                    <StopIcon className="w-3 h-3" />
                    停止
                  </button>
                )}
                {!runtimeStatus.running && (
                  <button
                    onClick={handleStart}
                    disabled={starting}
                    className="px-3 py-1 text-xs bg-green-500 text-white rounded-lg hover:bg-green-600 disabled:opacity-50 transition-colors flex items-center gap-1"
                  >
                    {starting ? (
                      <><ArrowPathIcon className="w-3 h-3 animate-spin" /> 启动中...</>
                    ) : (
                      <><PlayIcon className="w-3 h-3" /> 启动</>
                    )}
                  </button>
                )}
              </div>
            </div>

            {/* 任务列表 */}
            {tasks.length > 0 && (
              <div>
                <h4 className="text-xs font-semibold text-claude-textSecondary mb-2 flex items-center gap-1">
                  <ArrowPathIcon className="w-3 h-3" />
                  最近任务
                </h4>
                <div className="space-y-1">
                  {tasks.slice(0, 5).map((task) => (
                    <div key={task.id} className="flex items-center justify-between px-2 py-1.5 bg-claude-bg rounded text-xs">
                      <div className="flex items-center gap-2">
                        <span className="text-claude-text font-medium">{task.type}</span>
                        {task.message && (
                          <span className="text-claude-textSecondary">{task.message}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {task.status === 'running' && (
                          <div className="w-16 bg-gray-200 rounded-full h-1.5">
                            <div className="bg-blue-500 h-1.5 rounded-full transition-all" style={{ width: `${(task.progress || 0) * 100}%` }} />
                          </div>
                        )}
                        <span className={`${task.status === 'completed' ? 'text-green-500' : task.status === 'failed' ? 'text-red-500' : 'text-yellow-500'}`}>
                          {task.status === 'completed' ? '完成' : task.status === 'failed' ? '失败' : '运行中'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 统计概览 */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { icon: ChatBubbleLeftRightIcon, label: '会话', value: summary?.sessionCount ?? 0 },
            { icon: UserIcon, label: 'CEO 对话', value: summary?.ceoChatCount ?? 0 },
            { icon: DocumentTextIcon, label: '文件', value: summary?.fileCount ?? 0 },
            { icon: FolderOpenIcon, label: '员工', value: summary?.employeeCount ?? 0 },
          ].map((stat) => (
            <div
              key={stat.label}
              className="bg-claude-surface rounded-xl border border-claude-border p-3"
            >
              <div className="flex items-center gap-2 mb-1">
                <stat.icon className="w-4 h-4 text-claude-accent" />
                <span className="text-xs text-claude-textSecondary">{stat.label}</span>
              </div>
              <span className="text-2xl font-bold text-claude-text">{stat.value}</span>
            </div>
          ))}
        </div>

        {/* 项目信息 */}
        <div className="bg-claude-surface rounded-xl border border-claude-border p-4">
          <h3 className="text-sm font-semibold text-claude-text mb-3">{t('project.detail.infoTitle')}</h3>
          <div className="space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-claude-textSecondary">路径</span>
              <span className="font-mono text-claude-text max-w-[300px] truncate">{project.path}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-claude-textSecondary">版本</span>
              <span className="text-claude-text">{project.version}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-claude-textSecondary">来源</span>
              <span className="text-claude-text flex items-center gap-1">
                {project.sourceType === 'git' ? (
                  <CodeBracketIcon className="w-3.5 h-3.5" />
                ) : (
                  <GlobeAltIcon className="w-3.5 h-3.5" />
                )}
                {sourceLabels[project.sourceType]}
              </span>
            </div>
            {project.sourceUrl && (
              <div className="flex justify-between">
                <span className="text-claude-textSecondary">来源 URL</span>
                <span className="font-mono text-claude-accent max-w-[300px] truncate">{project.sourceUrl}</span>
              </div>
            )}
            {project.author && (
              <div className="flex justify-between">
                <span className="text-claude-textSecondary">作者</span>
                <span className="text-claude-text">{project.author}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-claude-textSecondary">创建时间</span>
              <span className="text-claude-text">{new Date(project.createdAt).toLocaleString('zh-CN')}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-claude-textSecondary">更新时间</span>
              <span className="text-claude-text">{new Date(project.updatedAt).toLocaleString('zh-CN')}</span>
            </div>
          </div>
        </div>

        {/* 关联会话列表（占位） */}
        <div className="bg-claude-surface rounded-xl border border-claude-border p-4">
          <h3 className="text-sm font-semibold text-claude-text mb-3">关联会话</h3>
          <p className="text-xs text-claude-textSecondary">
            {summary?.sessionCount
              ? t('project.detail.sessionCount', {
                  count: summary.sessionCount,
                  total: summary.ceoChatCount,
                })
              : t('project.detail.noSessions')}
          </p>
        </div>
      </div>
    </div>
  );
};
