import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { OrgNode, OrgEdge } from '../types';
import { EDGE_TYPES, STATUS_COLORS } from '../constants';
import { useAppSelector } from '../../../store/hooks';
import type { DelegationChainSnapshot } from '../../../store/slices/teamRuntime.slice';
import { selectDelegationChains, selectNodeStatuses } from '../../../store/slices/teamRuntime.slice';
import { selectAllEmployees } from '../../../store/slices/employee.slice';
import { CheckCircleIcon, XCircleIcon, ClockIcon, ArrowRightIcon } from '@heroicons/react/24/solid';

interface OrgMonitorPanelProps {
  nodes: OrgNode[];
  edges: OrgEdge[];
  activities?: Array<{
    id: string;
    title: string;
    detail?: string;
    at: string;
  }>;
  onSelectNode?: (id: string) => void;
}

type Tab = 'status' | 'pipeline';

export const OrgMonitorPanel: React.FC<OrgMonitorPanelProps> = ({
  nodes,
  edges,
  activities = [],
  onSelectNode,
}) => {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<Tab>('status');
  const delegationChains = useAppSelector(selectDelegationChains);
  const nodeStatuses = useAppSelector(selectNodeStatuses);
  const employees = useAppSelector(selectAllEmployees);

  const statusGroups = nodes.reduce<Record<string, OrgNode[]>>((acc, node) => {
    const status = node.data.status ?? 'idle';
    if (!acc[status]) acc[status] = [];
    acc[status].push(node);
    return acc;
  }, {});

  const edgeStats = EDGE_TYPES.map((edgeType) => ({
    ...edgeType,
    count: edges.filter((edge) => {
      const id = edge.id ?? '';
      return id.startsWith(`${edgeType.type}-`) || edge.type === edgeType.type;
    }).length,
  }));

  // v2.5: 获取员工名称
  const getEmployeeName = (employeeId: string) => {
    const emp = employees.find((e: { id: string }) => e.id === employeeId);
    if (emp) return emp.name;
    const node = nodes.find((n) => n.id === employeeId || n.data.employeeId === employeeId);
    return node?.data.name ?? employeeId;
  };

  // v2.5: 获取节点头像/图标
  const getEmployeeIcon = (employeeId: string) => {
    const node = nodes.find((n) => n.id === employeeId || n.data.employeeId === employeeId);
    return node?.data.icon ?? '👤';
  };

  // v2.5: Pipeline 状态颜色
  const chainStatusColor: Record<string, string> = {
    active: 'bg-blue-500',
    completed: 'bg-green-500',
    failed: 'bg-red-500',
  };
  const ChainStatusIcon: Record<string, React.FC<{ className?: string }>> = {
    active: ({ className }) => <ClockIcon className={className} />,
    completed: ({ className }) => <CheckCircleIcon className={className} />,
    failed: ({ className }) => <XCircleIcon className={className} />,
  };

  return (
    <aside className="absolute bottom-4 left-4 z-10 w-[340px] max-h-[55vh] bg-white border border-claude-border rounded-2xl shadow-lg flex flex-col overflow-hidden">
      <header className="px-4 py-3 border-b border-claude-border">
        <h3 className="text-sm font-semibold text-claude-text">运行监控</h3>
        <p className="text-xs text-claude-textSecondary mt-0.5">
          实时观察组织节点、连线和活动
        </p>
      </header>

      {/* Tab 切换 */}
      <div className="px-4 py-2 border-b border-claude-border flex gap-1">
        <button
          onClick={() => setActiveTab('status')}
          className={`text-xs px-3 py-1 rounded-lg transition-colors ${
            activeTab === 'status'
              ? 'bg-claude-accent text-white'
              : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
          }`}
        >
          状态
        </button>
        <button
          onClick={() => setActiveTab('pipeline')}
          className={`text-xs px-3 py-1 rounded-lg transition-colors ${
            activeTab === 'pipeline'
              ? 'bg-claude-accent text-white'
              : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
          }`}
        >
          委派 Pipeline
          {delegationChains.length > 0 && (
            <span className="ml-1.5 inline-flex items-center justify-center w-4 h-4 text-[10px] rounded-full bg-claude-blue text-white">
              {delegationChains.length}
            </span>
          )}
        </button>
      </div>

      {activeTab === 'status' ? (
        <>
          <div className="px-4 py-3 border-b border-claude-border space-y-2">
            <h4 className="text-xs uppercase tracking-wide text-claude-textSecondary">
              节点状态
            </h4>
            {Object.keys(statusGroups).length === 0 ? (
              <p className="text-xs text-claude-textSecondary">暂无节点</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(statusGroups).map(([status, group]) => (
                  <span
                    key={status}
                    className="inline-flex items-center gap-1.5 text-xs px-2 py-1 rounded-full bg-claude-surfaceInset"
                  >
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: STATUS_COLORS[status] ?? '#9CA3AF' }}
                    />
                    {/* ⚠️ 2026-10-12 用户反馈：原来直接渲染裸值 `idle`，
                        用户看不懂。状态分组标题同样走 i18n。 */}
                    {t(`orgEditor.nodeStatuses.${status}`, { defaultValue: status })}
                    <span className="text-claude-textSecondary">×{group.length}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="px-4 py-3 border-b border-claude-border space-y-2">
            <h4 className="text-xs uppercase tracking-wide text-claude-textSecondary">
              连线分布
            </h4>
            <div className="grid grid-cols-2 gap-1.5">
              {edgeStats.map((edge) => (
                <div
                  key={edge.type}
                  className="flex items-center justify-between px-2 py-1 rounded-md bg-claude-surfaceInset/60 text-xs"
                >
                  <span className="flex items-center gap-1.5">
                    <span
                      className="inline-block w-3 h-0.5"
                      style={{
                        backgroundColor: edge.color,
                        borderTop:
                          edge.style === 'dashed'
                            ? `1px dashed ${edge.color}`
                            : undefined,
                      }}
                    />
                    {edge.label}
                  </span>
                  <span className="font-medium text-claude-text">{edge.count}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="flex-1 min-h-0 px-4 py-3 space-y-2 overflow-auto">
            <h4 className="text-xs uppercase tracking-wide text-claude-textSecondary">
              最近活动
            </h4>
            {activities.length === 0 ? (
              <p className="text-xs text-claude-textSecondary">暂无活动记录</p>
            ) : (
              <ul className="space-y-2">
                {activities.map((item) => (
                  <li
                    key={item.id}
                    className="border border-claude-border rounded-lg px-3 py-2 text-xs hover:bg-claude-surfaceInset cursor-pointer"
                    onClick={() => onSelectNode?.(item.id)}
                  >
                    <div className="font-medium text-claude-text truncate">
                      {item.title}
                    </div>
                    {item.detail && (
                      <div className="text-claude-textSecondary mt-0.5 line-clamp-2">
                        {item.detail}
                      </div>
                    )}
                    <div className="text-[10px] text-claude-textSecondary mt-1">
                      {item.at}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      ) : (
        /* Pipeline Tab v2.5 */
        <div className="flex-1 min-h-0 px-4 py-3 space-y-3 overflow-auto">
          {delegationChains.length === 0 ? (
            <div className="text-xs text-claude-textSecondary text-center py-8">
              暂无委派链。<br />
              通过聊天分配任务后会生成 Pipeline。
            </div>
          ) : (
            delegationChains.map((chain: DelegationChainSnapshot) => {
              const Icon = ChainStatusIcon[chain.status] ?? ClockIcon;
              return (
                <div
                  key={chain.rootTaskId}
                  className="border border-claude-border rounded-xl p-3 text-xs"
                >
                  {/* Chain Header */}
                  <div className="flex items-center gap-2 mb-2">
                    <div className={`w-5 h-5 rounded-full flex items-center justify-center text-white ${chainStatusColor[chain.status] ?? 'bg-gray-400'}`}>
                      <Icon className="w-3 h-3" />
                    </div>
                    <span className="text-[10px] text-claude-textSecondary">
                      {chain.status === 'active' ? '进行中' : chain.status === 'completed' ? '已完成' : '失败'}
                    </span>
                    <span className="ml-auto text-[10px] text-claude-textSecondary">
                      {new Date(chain.updatedAt).toLocaleTimeString()}
                    </span>
                  </div>

                  {/* Chain Pipeline Nodes */}
                  <div className="flex items-center gap-1 overflow-x-auto pb-1">
                    {chain.chain.map((employeeId: string, idx: number) => (
                     <React.Fragment key={employeeId}>
                       <div className="flex flex-col items-center gap-0.5 shrink-0">
                          <div className="w-8 h-8 rounded-full bg-claude-surfaceInset flex items-center justify-center text-sm">
                            {getEmployeeIcon(employeeId)}
                          </div>
                          <span className="text-[10px] text-claude-textSecondary max-w-[48px] truncate">
                            {getEmployeeName(employeeId)}
                          </span>
                          {/* 当前任务的员工状态 */}
                          {nodeStatuses[employeeId] && (
                            <span className="w-2 h-2 rounded-full" style={{
                              backgroundColor: STATUS_COLORS[nodeStatuses[employeeId].status] ?? '#9CA3AF',
                            }} />
                          )}
                        </div>
                        {idx < chain.chain.length - 1 && (
                          <ArrowRightIcon className="w-3 h-3 text-claude-textSecondary shrink-0" />
                        )}
                      </React.Fragment>
                    ))}
                  </div>

                  {/* 任务数量 */}
                  <div className="mt-1.5 flex items-center gap-3 text-[10px] text-claude-textSecondary">
                    <span>👥 {chain.chain.length} 人</span>
                   <span>🕐 {new Date(chain.startedAt).toLocaleTimeString()}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </aside>
  );
};

export default OrgMonitorPanel;