/**
 * v1.0.26 — 策略审批对话框（plan 31 §8.3 / Stage E E-4）。
 *
 * CEO 建议的编排方案确认：列出策略的子任务（员工 + 任务 + 重试策略），
 * 用户选择 [拒绝]（→ cancelled）或 [执行]（→ executeApprovedStrategy）。
 * 「修改方案」留到 v1.1（plan §11 风险表：当前版本只能整体接受/拒绝）。
 *
 * @module components/OrchestrationPanel/StrategyApprovalDialog
 */

import React, { useState } from 'react';
import {
  orchestrationService,
  type StrategyWithSubs,
} from '../../services/orchestration/orchestrationService';
import { executeApprovedStrategy } from '../../services/orchestration/runtime';

interface Props {
  withSubs: StrategyWithSubs;
  onClose: () => void;
}

export const StrategyApprovalDialog: React.FC<Props> = ({ withSubs, onClose }) => {
  const { strategy, subStrategies } = withSubs;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sorted = [...subStrategies].sort((a, b) => a.sortOrder - b.sortOrder);

  const handleReject = async () => {
    setBusy(true);
    setError(null);
    try {
      await orchestrationService.updateStrategyStatus(strategy.id, 'cancelled');
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  const handleExecute = async () => {
    setBusy(true);
    setError(null);
    try {
      await executeApprovedStrategy(strategy.id);
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="w-[480px] max-h-[80vh] overflow-auto rounded-lg bg-claude-surface border border-claude-border shadow-xl p-5">
        <h2 className="text-sm font-semibold text-claude-text">CEO 建议的编排方案</h2>
        <p className="mt-1 text-xs text-claude-textSecondary">
          基于您的目标，建议以下编排方案（{strategy.mode === 'serial' ? '串行' : strategy.mode === 'parallel' ? '并行' : '条件'}）：
        </p>

        <div className="mt-3 space-y-1.5">
          {sorted.map((sub, i) => (
            <div key={sub.id} className="text-xs text-claude-text">
              <span className="text-claude-textTertiary mr-1.5">{i + 1}.</span>
              <span className="font-medium">{sub.employeeName}</span>
              <span className="text-claude-textSecondary"> → {sub.taskDescription}</span>
            </div>
          ))}
        </div>

        {error && <p className="mt-3 text-xs text-red-600">{error}</p>}

        <div className="mt-4 flex justify-end gap-2">
          <button
            onClick={() => void handleReject()}
            disabled={busy}
            className="px-3 py-1.5 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-border/50 disabled:opacity-40"
          >
            拒绝
          </button>
          <button
            onClick={() => void handleExecute()}
            disabled={busy}
            className={`px-3 py-1.5 text-xs font-medium rounded bg-claude-accent text-white hover:bg-claude-accent/90 disabled:opacity-40`}
          >
            {busy ? '执行中…' : '执行'}
          </button>
        </div>
      </div>
    </div>
  );
};
