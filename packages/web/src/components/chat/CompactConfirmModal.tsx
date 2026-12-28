/**
 * CompactConfirmModal — Plan 048 W4
 *
 * Confirmation modal opened by `TokenUsageStrip` when the user clicks
 * the pill. Displays current usage + estimated post-compact state
 * (heuristic: ~85% reduction based on auto-compact.ts W3 measurements),
 * then triggers `manualCompactNow()` on confirm.
 *
 * Mirrors `AskUserQuestionModal.tsx` style (createPortal, dark backdrop,
 * Esc key, backdrop click → cancel).
 */

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

interface CompactConfirmModalProps {
  open: boolean;
  sessionKey: string;
  contextWindow: number;
  tokensBefore: number;
  percentBefore: number;
  onClose: () => void;
  /** v1.0.32 — 返回 ok；false + error 时弹窗内红字提示并保持打开
   *  （修「确认压缩点了没反应」：失败不再静默关窗）。 */
  onConfirm: () => Promise<{ ok: boolean; error?: string }>;
}

const BACKDROP_CLASS = 'fixed inset-0 z-[100] flex items-center justify-center bg-black/55 backdrop-blur-sm';
const PANEL_CLASS =
  'w-[420px] max-w-[92vw] rounded-xl border border-claude-border bg-claude-surface shadow-2xl p-5';

function fmt(n: number): string {
  if (n >= 10000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

export const CompactConfirmModal: React.FC<CompactConfirmModalProps> = ({
  open,
  sessionKey,
  contextWindow,
  tokensBefore,
  percentBefore,
  onClose,
  onConfirm,
}) => {
  // Esc → cancel
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { ok, error: err } = await onConfirm();
      if (!ok) setError(err ?? '压缩失败，请稍后重试');
      // ok → 父组件已自行关闭（onClose）
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!open || typeof document === 'undefined') return null;

  // Heuristic estimate — auto-compact.ts measurements show ~85% drop
  // when the placeholder summary is appended (the JSONL entry is
  // tiny vs. accumulated tool results + thinking). This is just an
  // estimate to anchor the user's expectation; actual comes from
  // manualCompactNow's tokensAfter field.
  const estimatedAfter = Math.max(1, Math.round(tokensBefore * 0.15));
  const estimatedPercent = contextWindow > 0
    ? Math.min(100, Math.round((estimatedAfter / contextWindow) * 100))
    : 0;

  return createPortal(
    <div className={BACKDROP_CLASS} onClick={onClose} role="dialog" aria-modal="true">
      <div className={PANEL_CLASS} onClick={(e) => e.stopPropagation()}>
        <h2 className="text-[16px] font-semibold text-claude-text mb-1">
          压缩会话上下文？
        </h2>
        <p className="text-[13px] text-claude-textSecondary mb-4">
          会话 <span className="font-mono text-[12px]">{sessionKey}</span> 当前已使用
          {' '}<span className="font-semibold text-claude-text">{fmt(tokensBefore)}</span> tokens
          {' '}({percentBefore}%)，手动压缩会插入一段总结并丢弃早期条目。
        </p>

        <div className="rounded-lg border border-claude-border bg-claude-surfaceInset p-3 mb-4">
          <div className="flex justify-between text-[12px] mb-1">
            <span className="text-claude-textTertiary">压缩前</span>
            <span className="font-mono text-claude-text">{fmt(tokensBefore)} ({percentBefore}%)</span>
          </div>
          <div className="flex justify-between text-[12px]">
            <span className="text-claude-textTertiary">预估压缩后</span>
            <span className="font-mono text-emerald-400">~{fmt(estimatedAfter)} ({estimatedPercent}%)</span>
          </div>
        </div>

        <p className="text-[12px] text-claude-textTertiary mb-4">
          注意：会话不会丢失，模型再次回复时会基于新上下文继续。已发出的 IM 消息不受影响。
        </p>

        {/* v1.0.32 — 失败原因红字提示，弹窗保持打开可重试 */}
        {error && (
          <div
            className="mb-3 px-3 py-2 rounded-lg border border-red-200 bg-red-50 text-red-700 text-[12px]"
            role="alert"
            data-compact-error
          >
            {error}
          </div>
        )}

        <div className="flex gap-2 justify-end">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-4 py-1.5 text-[13px] rounded-lg border border-claude-border bg-claude-surface hover:bg-claude-surfaceInset text-claude-text disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void confirm()}
            disabled={busy}
            className="px-4 py-1.5 text-[13px] rounded-lg bg-claude-accent text-white hover:bg-claude-accent/90 disabled:opacity-60 flex items-center gap-1.5"
            data-compact-confirm
          >
            {busy ? (
              <>
                <span className="w-3 h-3 rounded-full border-2 border-white/40 border-t-white animate-spin" />
                压缩中…
              </>
            ) : (
              '确认压缩'
            )}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};