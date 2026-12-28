/**
 * v1.0.26 — 策略卡片（plan 31 §8.1 / Stage E E-2）。
 *
 * 一张策略 = 标题行（状态点 + 描述 + mode）+ 进度条 + 子任务列表。
 * `awaiting_ceo` 时右上显示「审批」按钮，点开 StrategyApprovalDialog。
 *
 * @module components/OrchestrationPanel/StrategyCard
 */

import React from 'react';
import type { StrategyWithSubs } from '../../services/orchestration/orchestrationService';
import { EmployeeSubTask } from './EmployeeSubTask';
import {
  strategyProgress,
  strategyStatusDotClass,
  strategyStatusLabel,
} from './format';

interface Props {
  withSubs: StrategyWithSubs;
  /** 点击「审批」按钮（仅 awaiting_ceo 状态显示） */
  onApprove?: (withSubs: StrategyWithSubs) => void;
}

const MODE_LABEL: Record<string, string> = {
  serial: '串行',
  parallel: '并行',
  conditional: '条件',
};

export const StrategyCard: React.FC<Props> = ({ withSubs, onApprove }) => {
  const { strategy, subStrategies } = withSubs;
  const progress = strategyProgress(subStrategies);
  const sorted = [...subStrategies].sort((a, b) => a.sortOrder - b.sortOrder);

  return (
    <div className="rounded-lg border border-claude-border bg-claude-surface p-4">
      <div className="flex items-center gap-2">
        <span className={`w-2 h-2 rounded-full ${strategyStatusDotClass(strategy.status)}`} />
        <span className="text-sm font-medium text-claude-text">{strategy.description}</span>
        <span className="text-[11px] text-claude-textTertiary">
          {MODE_LABEL[strategy.mode] ?? strategy.mode}
        </span>
        <span className="text-[11px] text-claude-textSecondary">
          {strategyStatusLabel(strategy.status)}
        </span>
        {strategy.status === 'awaiting_ceo' && onApprove && (
          <button
            onClick={() => onApprove(withSubs)}
            className="ml-auto px-2.5 py-1 text-xs rounded bg-claude-accent text-white hover:bg-claude-accent/90"
          >
            审批
          </button>
        )}
      </div>

      <div className="mt-3">
        <div className="flex justify-between text-[11px] text-claude-textSecondary">
          <span>进度</span>
          <span>
            {progress.completed}/{progress.total} 步
          </span>
        </div>
        <div className="mt-1 h-1.5 rounded-full bg-claude-border overflow-hidden">
          <div
            className="h-full bg-claude-accent transition-all"
            style={{ width: `${progress.percent}%` }}
          />
        </div>
      </div>

      <div className="mt-3 space-y-2">
        {sorted.map((sub) => (
          <EmployeeSubTask key={sub.id} sub={sub} />
        ))}
      </div>
    </div>
  );
};
