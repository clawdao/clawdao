/**
 * v1.0.24 — BossPage / AttemptReview panel.
 *
 * Lists all pending promotion records from the A4 attemptState engine and
 * lets the user approve / reject them. On approve we also call
 * `applyAttempt` so the bookkeeping row flips to `succeeded`.
 *
 * Diff display: we show `payload.before` / `payload.after` when the kind
 * is `prompt_update`; other kinds fall back to a JSON view.
 */

import React, { useEffect, useState, useCallback } from 'react';
import { CheckIcon, XMarkIcon, ClockIcon } from '@heroicons/react/24/solid';
import {
  listPendingPromotions,
  reviewPromotion,
  applyAttempt,
  parsePayload,
  type PendingPromotionView,
} from '../../services/employee/attemptEngine';

const TIER_LABEL: Record<string, { zh: string; color: string }> = {
  micro: { zh: '微小改动', color: 'bg-green-500/20 text-green-400' },
  minor: { zh: '小改动', color: 'bg-yellow-500/20 text-yellow-400' },
  major: { zh: '重大改动', color: 'bg-red-500/20 text-red-400' },
};

const KIND_LABEL: Record<string, string> = {
  prompt_update: 'Prompt 更新',
  memory_promote: '记忆晋升',
  tool_add: '添加工具',
  persona_adjust: '人格调整',
};

interface AttemptReviewProps {
  reviewerId: string;
}

export const AttemptReview: React.FC<AttemptReviewProps> = ({ reviewerId }) => {
  const [items, setItems] = useState<PendingPromotionView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listPendingPromotions(20);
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

  const decide = useCallback(
    async (item: PendingPromotionView, decision: 'approve' | 'reject') => {
      try {
        const reviewed = await reviewPromotion(item.promotion_id, reviewerId, decision);
        if (decision === 'approve') {
          await applyAttempt(item.attempt_id);
        }
        // Optimistic removal — the engine has flipped state out of pending.
        setItems((prev) => prev.filter((p) => p.promotion_id !== reviewed.id));
      } catch (e: any) {
        setError(e?.message ?? String(e));
      }
    },
    [reviewerId],
  );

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
    return (
      <div className="p-6 text-center text-sm text-claude-textSecondary">
        <ClockIcon className="w-8 h-8 mx-auto mb-2 opacity-50" />
        暂无待审 promotion。
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {items.map((item) => (
        <AttemptCard key={item.promotion_id} item={item} onDecide={decide} />
      ))}
    </div>
  );
};

interface AttemptCardProps {
  item: PendingPromotionView;
  onDecide: (item: PendingPromotionView, decision: 'approve' | 'reject') => void;
}

const AttemptCard: React.FC<AttemptCardProps> = ({ item, onDecide }) => {
  const payload = parsePayload<{ before?: string; after?: string; reason?: string }>(item);
  const tier = TIER_LABEL[item.promotion_tier] ?? { zh: item.promotion_tier, color: '' };
  const kind = KIND_LABEL[item.kind] ?? item.kind;

  return (
    <div className="rounded-lg border border-claude-border bg-claude-surface p-4">
      <div className="flex items-start justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className={`text-xs px-2 py-0.5 rounded-full ${tier.color}`}>{tier.zh}</span>
            <span className="text-sm font-medium text-claude-text">{kind}</span>
          </div>
          <div className="text-xs text-claude-textSecondary mt-1">
            employee={item.employee_id.slice(0, 8)} · session={item.session_id.slice(0, 8)} ·{' '}
            {new Date(item.created_at * 1000).toLocaleString()}
          </div>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => onDecide(item, 'reject')}
            className="px-3 py-1.5 text-xs rounded-md border border-claude-border text-claude-textSecondary hover:bg-claude-surfaceInset"
          >
            <XMarkIcon className="w-4 h-4 inline-block mr-1" />
            拒绝
          </button>
          <button
            onClick={() => onDecide(item, 'approve')}
            className="px-3 py-1.5 text-xs rounded-md bg-claude-accent text-white hover:bg-claude-accent/90"
          >
            <CheckIcon className="w-4 h-4 inline-block mr-1" />
            批准
          </button>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
        {payload.before !== undefined && (
          <div className="rounded bg-claude-surfaceInset p-2">
            <div className="text-claude-textSecondary mb-1">Before</div>
            <pre className="whitespace-pre-wrap text-claude-text">{payload.before}</pre>
          </div>
        )}
        {payload.after !== undefined && (
          <div className="rounded bg-claude-surfaceInset p-2">
            <div className="text-claude-textSecondary mb-1">After</div>
            <pre className="whitespace-pre-wrap text-claude-text">{payload.after}</pre>
          </div>
        )}
      </div>

      {payload.reason && (
        <div className="mt-2 text-xs text-claude-textSecondary">
          <span className="font-medium">触发原因：</span>{payload.reason}
        </div>
      )}
    </div>
  );
};
