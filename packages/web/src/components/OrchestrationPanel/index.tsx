/**
 * v1.0.26 — 编排看板（plan 31 §8.1 / Stage E E-1）。
 *
 * BossPage「编排」tab 的主面板：跨 goal 列出所有编排策略，
 * 订阅 OrchestrationService 变更事件自动刷新。
 *
 * 数据流（与 GoalManagerTab 不同 —— 编排没有独立 Redux slice）：
 * 组件挂载 → goalService.listGoals() → 每个 goal listStrategies() →
 * getStrategy() 取子策略 → 本地 state。OrchestrationChangedEvent 触发
 * 增量重取对应 strategy。持久化唯一来源仍是 Rust SQLite（§10）。
 *
 * @module components/OrchestrationPanel
 */
import React, { useCallback, useEffect, useState } from 'react';
import { goalService } from '../../services/goal/GoalService';
import {
  orchestrationService,
  type StrategyWithSubs,
} from '../../services/orchestration/orchestrationService';
import { StrategyApprovalDialog } from './StrategyApprovalDialog';
import { StrategyCard } from './StrategyCard';

export { StrategyApprovalDialog } from './StrategyApprovalDialog';
export { StrategyCard } from './StrategyCard';
export { EmployeeSubTask } from './EmployeeSubTask';

export const OrchestrationPanel: React.FC = () => {
  const [strategies, setStrategies] = useState<StrategyWithSubs[]>([]);
  const [loading, setLoading] = useState(true);
  const [approving, setApproving] = useState<StrategyWithSubs | null>(null);
  const refresh = useCallback(async () => {
    try {
      const goals = await goalService.listGoals();
      const all: StrategyWithSubs[] = [];
      for (const goal of goals) {
        const list = await orchestrationService.listStrategies(goal.goalId);
        for (const s of list) {
          const withSubs = await orchestrationService.getStrategy(s.id);
          if (withSubs) all.push(withSubs);
        }
      }
      all.sort((a, b) => b.strategy.updatedAt - a.strategy.updatedAt);
      setStrategies(all);
    } catch (e) {
      console.warn('[OrchestrationPanel] refresh failed:', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unsubscribe = orchestrationService.subscribe(() => {
      void refresh();
    });
    return unsubscribe;
  }, [refresh]);

  return (
    <div className="p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-claude-text">编排看板</h2>
        <button
          onClick={() => void refresh()}
          className="px-2.5 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-border/50"
        >
          刷新
        </button>
      </div>

      {loading && <div className="text-xs text-claude-textSecondary">加载中…</div>}

      {!loading && strategies.length === 0 && (
        <div className="rounded-lg border border-dashed border-claude-border p-6 text-center text-sm text-claude-textSecondary">
          还没有任何编排策略。在 CEO 对话中提出多员工协作的任务， CEO 会调用
          create_orchestration 生成方案。
        </div>
      )}

      {strategies.map((withSubs) => (
        <StrategyCard key={withSubs.strategy.id} withSubs={withSubs} onApprove={setApproving} />
      ))}

      {approving && (
        <StrategyApprovalDialog withSubs={approving} onClose={() => setApproving(null)} />
      )}
    </div>
  );
};
