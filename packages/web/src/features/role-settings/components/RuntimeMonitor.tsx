import React, { useMemo, useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector, useDispatch } from 'react-redux';
import {
  XMarkIcon,
  ChartBarIcon,
  ClockIcon,
  CpuChipIcon,
  BoltIcon,
  CheckCircleIcon,
  ExclamationCircleIcon,
  XCircleIcon,
  ArrowPathIcon,
  ArrowRightIcon,
} from '@heroicons/react/24/solid';
import type { AppDispatch } from '../../../store';
import { fetchDelegationChains, selectAllChains, fetchQueuedTasks, selectAllTasks } from '../../delegation-chain';
import { selectBusAgents, fetchBusAgents, connectBus } from '../../../store/slices/unified/daoBusSlice';
import {
  selectDelegationChains as selectTeamDelegationChains,
  selectNodeStatuses,
  selectOrgStatus,
  selectTeamActivities,
} from '../../../store/slices/teamRuntime.slice';
import { selectAllEmployees } from '../../../store/slices/employee.slice';

interface RuntimeMonitorProps {
  isOpen?: boolean;
  onClose?: () => void;
  embedded?: boolean;
}

export const RuntimeMonitor: React.FC<RuntimeMonitorProps> = ({ isOpen = true, onClose, embedded = false }) => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();

  const [activeTab, setActiveTab] = useState<'status' | 'queue' | 'delegation'>('status');

  const busAgents = useSelector(selectBusAgents);
  const delegationChains = useSelector(selectAllChains);
  const queuedTasks = useSelector(selectAllTasks);
  const teamNodeStatuses = useSelector(selectNodeStatuses);
  const teamChains = useSelector(selectTeamDelegationChains);
  const teamActivities = useSelector(selectTeamActivities);
  const orgStatus = useSelector(selectOrgStatus);
  const employees = useSelector(selectAllEmployees);

  useEffect(() => {
    if (!embedded && !isOpen) return;
    void dispatch(connectBus());
    void dispatch(fetchBusAgents());
    void dispatch(fetchDelegationChains());
    void dispatch(fetchQueuedTasks());
  }, [embedded, isOpen, dispatch]);

  const localAgentRows = useMemo(() => {
    if (busAgents.length > 0) return null;
    return employees.map((emp) => {
      const snapshot = teamNodeStatuses[emp.id];
      return {
        id: emp.id,
        name: emp.name,
        status: (snapshot?.status ?? emp.status ?? 'idle') as string,
        lastSeen: snapshot?.lastHeartbeatAt,
      };
    });
  }, [busAgents.length, employees, teamNodeStatuses]);

  const showLocalFallback = busAgents.length === 0;

  const tabs = [
    { key: 'status' as const, label: t('runtimeMonitor.tabs.status'), icon: ChartBarIcon },
    { key: 'queue' as const, label: t('runtimeMonitor.tabs.queue'), icon: ClockIcon },
    { key: 'delegation' as const, label: t('runtimeMonitor.tabs.delegation'), icon: ArrowRightIcon },
  ];

  const getStatusIcon = (status: 'online' | 'offline' | 'busy' | 'error') => {
    switch (status) {
      case 'online':
        return <CheckCircleIcon className="w-4 h-4 text-green-500" />;
      case 'busy':
        return <ArrowPathIcon className="w-4 h-4 text-yellow-500 animate-spin" />;
      case 'error':
        return <XCircleIcon className="w-4 h-4 text-red-500" />;
      default:
        return <ExclamationCircleIcon className="w-4 h-4 text-gray-400" />;
    }
  };

  const getPriorityClass = (priority: 'low' | 'medium' | 'high') => {
    switch (priority) {
      case 'high':
        return 'bg-red-100 text-red-600';
      case 'medium':
        return 'bg-yellow-100 text-yellow-600';
      default:
        return 'bg-gray-100 text-gray-600';
    }
  };

  if (!embedded && !isOpen) return null;

  const content = (
    <>
      {/* 头部 */}
      {!embedded && (
        <div className="flex items-center justify-between p-4 border-b border-claude-border">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-claude-accent/10 rounded-lg flex items-center justify-center">
              <ChartBarIcon className="w-5 h-5 text-claude-accent" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-claude-text">
                {t('runtimeMonitor.title')}
              </h2>
              <p className="text-sm text-claude-textSecondary">
                {t('runtimeMonitor.subtitle')}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-claude-surfaceInset text-claude-textSecondary transition-colors"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>
      )}

      {/* Tab 导航 */}
      <div className="flex border-b border-claude-border">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`flex-1 flex items-center justify-center gap-2 py-3 text-sm font-medium transition-colors relative ${
                activeTab === tab.key
                  ? 'text-claude-accent'
                  : 'text-claude-textSecondary hover:text-claude-text'
              }`}
            >
              <Icon className="w-4 h-4" />
              {tab.label}
              {activeTab === tab.key && (
                <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-claude-accent" />
              )}
            </button>
          );
        })}
      </div>

      {/* 内容区域 */}
      <div className="flex-1 overflow-auto p-4">
        {/* 状态监控 */}
        {activeTab === 'status' && (
          <div className="space-y-4">
              {/* 组织级状态 */}
              <div className="flex items-center justify-between px-4 py-3 bg-claude-surfaceInset rounded-lg">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full" style={{
                    backgroundColor:
                      orgStatus === 'running' ? '#10B981' :
                      orgStatus === 'active' ? '#3B82F6' :
                      orgStatus === 'paused' ? '#F59E0B' :
                      orgStatus === 'archived' ? '#9CA3AF' :
                      '#6B7280'
                  }} />
                  <span className="text-sm font-medium text-claude-text">组织状态：{orgStatus}</span>
                </div>
                {showLocalFallback && (
                  <span className="text-xs text-claude-textSecondary">
                    使用本地团队数据（未连接 Bus）
                  </span>
                )}
              </div>

              {/* 统计卡片 */}
              <div className="grid grid-cols-3 gap-3">
                <div className="bg-claude-surfaceInset rounded-lg p-4">
                  <div className="flex items-center gap-2 text-claude-textSecondary text-sm">
                    <BoltIcon className="w-4 h-4" />
                    {t('runtimeMonitor.status.onlineAgents')}
                  </div>
                  <div className="text-2xl font-bold text-claude-text mt-1">
                    {showLocalFallback
                      ? (localAgentRows ?? []).filter((a: any) =>a.status === 'idle' || a.status === 'busy' || a.status === 'working' || a.status === 'ready').length
                      : busAgents.filter((a: any) =>a.status === 'online').length}
                  </div>
                </div>
                <div className="bg-claude-surfaceInset rounded-lg p-4">
                  <div className="flex items-center gap-2 text-claude-textSecondary text-sm">
                    <ClockIcon className="w-4 h-4" />
                    {t('runtimeMonitor.status.activeTasks')}
                  </div>
                  <div className="text-2xl font-bold text-claude-text mt-1">
                    {queuedTasks.filter((q: any) => q.status === 'processing').length}
                  </div>
                </div>
                <div className="bg-claude-surfaceInset rounded-lg p-4">
                  <div className="flex items-center gap-2 text-claude-textSecondary text-sm">
                    <CpuChipIcon className="w-4 h-4" />
                    {t('runtimeMonitor.status.totalAgents')}
                  </div>
                  <div className="text-2xl font-bold text-claude-text mt-1">
                    {showLocalFallback ? employees.length : busAgents.length}
                  </div>
                </div>
              </div>

              {/* Agent 状态列表 */}
              <div className="bg-claude-surfaceInset rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-claude-border flex items-center justify-between">
                  <span className="font-medium text-claude-text">{t('runtimeMonitor.status.agentList')}</span>
                  <span className="text-sm text-claude-textSecondary">
                    {t('runtimeMonitor.status.totalAgents')} {showLocalFallback ? employees.length : busAgents.length}
                  </span>
                </div>
                <div className="divide-y divide-claude-border">
                  {showLocalFallback ? (
                    (localAgentRows ?? []).map((agent) => (
                      <div
                        key={agent.id}
                        className="px-4 py-3 flex items-center justify-between hover:bg-claude-surfaceMuted/50 transition-colors"
                      >
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 bg-claude-accent/10 rounded-full flex items-center justify-center text-claude-accent">
                            <CheckCircleIcon className="w-4 h-4" />
                          </div>
                          <div>
                            <div className="font-medium text-claude-text">{agent.name}</div>
                            <div className="text-sm text-claude-textSecondary">
                              心跳：{agent.lastSeen ? new Date(agent.lastSeen).toLocaleTimeString() : '-'}
                            </div>
                          </div>
                        </div>
                        <div className="px-2 py-1 rounded-full text-xs font-medium bg-claude-surfaceMuted text-claude-text">
                          {agent.status}
                        </div>
                      </div>
                    ))
                  ) : (
                    busAgents.map((agent) => (
                      <div
                        key={agent.id}
                        className="px-4 py-3 flex items-center justify-between hover:bg-claude-surfaceMuted/50 transition-colors"
                      >
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 bg-claude-accent/10 rounded-full flex items-center justify-center">
                            {getStatusIcon(agent.status)}
                          </div>
                          <div>
                            <div className="font-medium text-claude-text">{agent.name}</div>
                            <div className="text-sm text-claude-textSecondary">
                              {t(`runtimeMonitor.status.lastActive`)}: -
                            </div>
                          </div>
                        </div>
                        <div className="flex gap-6">
                          <div className={`px-2 py-1 rounded-full text-xs font-medium ${
                            agent.status === 'online' ? 'bg-green-100 text-green-600' :
                            agent.status === 'busy' ? 'bg-yellow-100 text-yellow-600' :
                            'bg-gray-100 text-gray-600'
                          }`}>
                            {t(`runtimeMonitor.status.${agent.status}`)}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* 最近活动（来自 teamRuntime） */}
              {teamActivities.length > 0 && (
                <div className="bg-claude-surfaceInset rounded-lg overflow-hidden">
                  <div className="px-4 py-3 border-b border-claude-border flex items-center justify-between">
                    <span className="font-medium text-claude-text">最近活动</span>
                    <span className="text-sm text-claude-textSecondary">{teamActivities.length} 条</span>
                  </div>
                  <ul className="divide-y divide-claude-border max-h-48 overflow-auto">
                    {teamActivities.slice(0, 30).map((a: any) =>(
                      <li key={a.id} className="px-4 py-2">
                        <div className="text-sm text-claude-text">{a.title}</div>
                        {a.detail && (
                          <div className="text-xs text-claude-textSecondary">{a.detail}</div>
                        )}
                        <div className="text-[10px] text-claude-textSecondary mt-0.5">
                          {new Date(a.at).toLocaleString()}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* 任务队列 */}
          {activeTab === 'queue' && (
            <div className="space-y-4">
              {/* 队列统计 */}
              <div className="flex items-center justify-between">
                <h3 className="font-medium text-claude-text">{t('runtimeMonitor.queue.title')}</h3>
                <span className="text-sm text-claude-textSecondary">
                  {queuedTasks.filter((a: any) => a.status === 'pending').length} {t('runtimeMonitor.queue.pendingTasks')}
                </span>
              </div>

              {/* 队列列表 */}
              <div className="space-y-3">
                {queuedTasks.map((item) => (
                  <div
                    key={item.id}
                    className="bg-claude-surfaceInset rounded-lg p-4 flex items-center justify-between"
                  >
                    <div className="flex items-center gap-3">
                      <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                        item.status === 'processing' ? 'bg-blue-100' :
                        item.status === 'completed' ? 'bg-green-100' :
                        'bg-gray-100'
                      }`}>
                        {item.status === 'processing' ? (
                          <ArrowPathIcon className="w-4 h-4 text-blue-600 animate-spin" />
                        ) : item.status === 'completed' ? (
                          <CheckCircleIcon className="w-4 h-4 text-green-600" />
                        ) : (
                          <ClockIcon className="w-4 h-4 text-gray-500" />
                        )}
                      </div>
                      <div>
                        <div className="font-medium text-claude-text">{item.title}</div>
                        <div className="text-sm text-claude-textSecondary">
                          {t('runtimeMonitor.queue.createdAt')} {item.createdAt}
                          {item.assignee && ` · ${t('runtimeMonitor.queue.assignedTo')} ${item.assignee}`}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className={`px-2 py-1 rounded-full text-xs font-medium ${getPriorityClass(item.priority)}`}>
                        {t(`runtimeMonitor.queue.priorities.${item.priority}`)}
                      </span>
                      <span className={`text-xs font-medium ${
                        item.status === 'processing' ? 'text-blue-600' :
                        item.status === 'completed' ? 'text-green-600' :
                        'text-gray-500'
                      }`}>
                        {t(`runtimeMonitor.queue.statuses.${item.status}`)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 委派链 */}
          {activeTab === 'delegation' && (
            <div className="space-y-4">
              <h3 className="font-medium text-claude-text">{t('runtimeMonitor.delegation.title')}</h3>

              <div className="space-y-4">
                {delegationChains.length > 0 ? (
                  delegationChains.map((chain) => (
                    <div
                      key={chain.id}
                      className="bg-claude-surfaceInset rounded-lg p-4"
                    >
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2">
                          <h4 className="font-medium text-claude-text">{chain.name}</h4>
                          <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                            chain.status === 'running' ? 'bg-blue-100 text-blue-600' :
                            chain.status === 'completed' ? 'bg-green-100 text-green-600' :
                            chain.status === 'failed' ? 'bg-red-100 text-red-600' :
                            'bg-gray-100 text-gray-600'
                          }`}>
                            {t(`runtimeMonitor.delegation.statuses.${chain.status}`)}
                          </span>
                        </div>
                        <span className="text-sm text-claude-textSecondary">{chain.progress}%</span>
                      </div>

                      <div className="h-2 bg-claude-surfaceMuted rounded-full overflow-hidden mb-4">
                        <div
                          className={`h-full rounded-full transition-all ${
                            chain.status === 'running' ? 'bg-claude-accent' :
                            chain.status === 'completed' ? 'bg-green-500' :
                            'bg-red-500'
                          }`}
                          style={{ width: `${chain.progress}%` }}
                        />
                      </div>

                      <div className="flex items-center justify-between">
                        {chain.nodes.map((node, index) => (
                          <div key={node.id} className="flex items-center">
                            <div className="flex flex-col items-center">
                              <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-medium ${
                                node.action === 'process' ? 'bg-green-100 text-green-600' :
                                node.action === 'approve' ? 'bg-blue-100 text-blue-600' :
                                node.action === 'review' ? 'bg-yellow-100 text-yellow-600' :
                                'bg-gray-100 text-gray-500'
                              }`}>
                                {node.action === 'process' ? (
                                  <CheckCircleIcon className="w-4 h-4" />
                                ) : node.action === 'approve' ? (
                                  <CheckCircleIcon className="w-4 h-4" />
                                ) : node.action === 'review' ? (
                                  <ArrowPathIcon className="w-4 h-4 animate-spin" />
                                ) : (
                                  index + 1
                                )}
                              </div>
                              <span className="text-xs text-claude-textSecondary mt-1">{node.role}</span>
                            </div>
                            {index < chain.nodes.length - 1 && (
                              <ArrowRightIcon className="w-4 h-4 text-claude-border mx-2" />
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                ) : teamChains.length > 0 ? (
                  teamChains.map((chain) => {
                    const employeeNameById = (id: string) =>
                      employees.find((a: any) => a.id === id)?.name ?? id;
                    return (
                      <div key={chain.rootTaskId} className="bg-claude-surfaceInset rounded-lg p-4">
                        <div className="flex items-center justify-between mb-3">
                          <div className="flex items-center gap-2">
                            <h4 className="font-medium text-claude-text">任务 {chain.rootTaskId}</h4>
                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                              chain.status === 'active' ? 'bg-blue-100 text-blue-600' :
                              chain.status === 'completed' ? 'bg-green-100 text-green-600' :
                              'bg-red-100 text-red-600'
                            }`}>
                              {chain.status}
                            </span>
                          </div>
                          <span className="text-xs text-claude-textSecondary">
                            {new Date(chain.updatedAt).toLocaleTimeString()}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1 text-sm">
                          {chain.chain.map((id, idx) => (
                            <React.Fragment key={`${id}-${idx}`}>
                              <span className="px-2 py-0.5 rounded bg-white border border-claude-border text-claude-text">
                                {employeeNameById(id)}
                              </span>
                              {idx < chain.chain.length - 1 && (
                                <ArrowRightIcon className="w-3 h-3 text-claude-border" />
                              )}
                            </React.Fragment>
                          ))}
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="text-center py-12 text-claude-textSecondary text-sm">
                    暂无委派链。可在 CEO Chat 中触发 <code>&lt;&lt;delegate&gt;&gt;</code> 标签来生成。
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 底部 */}
        {!embedded && (
          <div className="p-4 border-t border-claude-border">
            <button
              onClick={onClose}
              className="w-full py-2 bg-claude-surfaceInset hover:bg-claude-surfaceMuted text-claude-text rounded-lg transition-colors"
            >
              {t('common.close')}
            </button>
          </div>
        )}
      </>
    );

  if (embedded) {
    return (
      <div className="h-full flex flex-col bg-claude-bg">
        {content}
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
      />
      <div className="relative w-full max-w-3xl bg-white rounded-xl shadow-2xl flex flex-col max-h-[80vh]">
        {content}
      </div>
    </div>
  );
};