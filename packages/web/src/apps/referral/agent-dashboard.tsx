import React, { useState } from 'react';

interface AgentStats {
  totalOrders: number;
  totalCommission: number;
  currentMonthOrders: number;
  currentMonthCommission: number;
  tier: string;
  nextTierThreshold: number;
}

const MOCK_AGENT_STATS: AgentStats = {
  totalOrders: 156,
  totalCommission: 12800,
  currentMonthOrders: 12,
  currentMonthCommission: 980,
  tier: 'Silver',
  nextTierThreshold: 200,
};

const RECENT_ORDERS = [
  { id: 'ORD-001', item: '直播团队套装', amount: 99, commission: 49.5, date: '2026-05-14', status: 'completed' },
  { id: 'ORD-002', item: '数据分析助手', amount: 19.9, commission: 9.95, date: '2026-05-13', status: 'completed' },
  { id: 'ORD-003', item: '代码审查助手', amount: 29.9, commission: 14.95, date: '2026-05-12', status: 'pending' },
  { id: 'ORD-004', item: '开发团队套装', amount: 149, commission: 74.5, date: '2026-05-10', status: 'completed' },
  { id: 'ORD-005', item: '技术支持 Jason', amount: 0, commission: 0, date: '2026-05-08', status: 'completed' },
];

export const AgentDashboard: React.FC = () => {
  const [stats] = useState<AgentStats>(MOCK_AGENT_STATS);

  return (
    <div className="h-full flex flex-col bg-claude-bg overflow-y-auto">
      <div className="p-4 space-y-4">
        {/* Agent Tier */}
        <div className="bg-claude-surface border border-claude-border rounded-lg p-4">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-claude-text">
              Agent 等级
            </h2>
            <span className="text-sm font-bold text-claude-accent">{stats.tier}</span>
          </div>
          <div className="flex items-center justify-between text-xs text-claude-textSecondary mb-1">
            <span>当前订单: {stats.totalOrders}</span>
            <span>目标: {stats.nextTierThreshold}</span>
          </div>
          <div className="w-full bg-claude-border rounded-full h-1.5">
            <div
              className="bg-claude-accent h-1.5 rounded-full"
              style={{
                width: `${Math.min(
                  100,
                  (stats.totalOrders / stats.nextTierThreshold) * 100
                )}%`,
              }}
            />
          </div>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-claude-surface border border-claude-border rounded-lg p-3">
            <div className="text-2xl font-bold text-claude-text">
              {stats.totalOrders}
            </div>
            <div className="text-xs text-claude-textSecondary">总订单</div>
          </div>
          <div className="bg-claude-surface border border-claude-border rounded-lg p-3">
            <div className="text-2xl font-bold text-claude-accent">
              ¥{stats.totalCommission.toLocaleString()}
            </div>
            <div className="text-xs text-claude-textSecondary">总佣金</div>
          </div>
          <div className="bg-claude-surface border border-claude-border rounded-lg p-3">
            <div className="text-lg font-bold text-claude-text">
              {stats.currentMonthOrders}
            </div>
            <div className="text-xs text-claude-textSecondary">本月订单</div>
          </div>
          <div className="bg-claude-surface border border-claude-border rounded-lg p-3">
            <div className="text-lg font-bold text-claude-accent">
              ¥{stats.currentMonthCommission}
            </div>
            <div className="text-xs text-claude-textSecondary">本月佣金</div>
          </div>
        </div>

        {/* Recent Orders */}
        <div>
          <h3 className="text-sm font-semibold text-claude-text mb-2">
            最近订单
          </h3>
          <div className="space-y-1">
            {RECENT_ORDERS.map((order) => (
              <div
                key={order.id}
                className="bg-claude-surface border border-claude-border rounded-lg p-3 flex items-center justify-between"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-claude-text truncate">
                      {order.item}
                    </span>
                    <span
                      className={`text-xs px-1.5 py-0.5 rounded-full ${
                        order.status === 'completed'
                          ? 'bg-green-500/10 text-green-500'
                          : 'bg-yellow-500/10 text-yellow-500'
                      }`}
                    >
                      {order.status}
                    </span>
                  </div>
                  <div className="text-xs text-claude-textSecondary mt-0.5">
                    {order.id} · {order.date}
                  </div>
                </div>
                <div className="text-right ml-3">
                  <div className="text-sm text-claude-text">¥{order.commission}</div>
                  <div className="text-xs text-claude-textSecondary">
                    金额: ¥{order.amount}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
