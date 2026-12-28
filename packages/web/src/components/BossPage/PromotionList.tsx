/**
 * v1.0.24 — BossPage / PromotionList (history).
 *
 * Shows the last 20 promotion records (any state) for the user to audit.
 * Pure read-side; uses `attempt_state_list_history` (Tauri).
 */

import React, { useEffect, useState, useCallback } from 'react';
import {
  listPromotionHistory,
  type PendingPromotionView,
} from '../../services/employee/attemptEngine';

const STATE_LABEL: Record<string, { zh: string; color: string }> = {
  pending: { zh: '待审', color: 'bg-yellow-500/20 text-yellow-400' },
  approved: { zh: '已批准', color: 'bg-green-500/20 text-green-400' },
  rejected: { zh: '已拒绝', color: 'bg-red-500/20 text-red-400' },
  rolled_back: { zh: '已回滚', color: 'bg-gray-500/20 text-gray-400' },
  succeeded: { zh: '已生效', color: 'bg-green-600/20 text-green-300' },
  failed: { zh: '已失败', color: 'bg-red-600/20 text-red-300' },
};

export const PromotionList: React.FC = () => {
  const [items, setItems] = useState<PendingPromotionView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listPromotionHistory(20);
      setItems(data);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  if (loading && items.length === 0) {
    return <div className="p-4 text-sm text-claude-textSecondary">加载中…</div>;
  }
  if (error) {
    return (
      <div className="p-4 text-sm text-red-400 bg-red-500/10 rounded">
        {error}
        <button onClick={refresh} className="ml-2 underline">重试</button>
      </div>
    );
  }
  if (items.length === 0) {
    return <div className="p-4 text-sm text-claude-textSecondary">还没有 promotion 历史。</div>;
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left text-claude-textSecondary border-b border-claude-border">
            <th className="py-2 pr-3">时间</th>
            <th className="py-2 pr-3">员工</th>
            <th className="py-2 pr-3">类型</th>
            <th className="py-2 pr-3">Tier</th>
            <th className="py-2 pr-3">状态</th>
            <th className="py-2 pr-3">Approval</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const state = STATE_LABEL[item.kind] ?? { zh: item.kind, color: '' };
            // We don't get promotion_state in PendingPromotionView (it has
            // attempt.status as a proxy). The Rust list_promotion_history
            // returns status as the attempt status, so derive the visual
            // label from that.
            const label = STATE_LABEL[item.kind] ?? state;
            return (
              <tr key={item.attempt_id} className="border-b border-claude-border/40">
                <td className="py-2 pr-3 font-mono">{new Date(item.created_at * 1000).toLocaleString()}</td>
                <td className="py-2 pr-3 font-mono">{item.employee_id.slice(0, 8)}</td>
                <td className="py-2 pr-3">{item.kind}</td>
                <td className="py-2 pr-3">{item.promotion_tier}</td>
                <td className="py-2 pr-3">
                  <span className={`px-2 py-0.5 rounded-full ${label.color}`}>
                    {label.zh}
                  </span>
                </td>
                <td className="py-2 pr-3 text-claude-textSecondary">{item.required_approval_mode}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
