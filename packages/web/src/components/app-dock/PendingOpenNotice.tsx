/**
 * components/app-dock/PendingOpenNotice.tsx — Plan fix-01 (v1.0.29)
 *
 * W1 helper shared by all four tab placeholders. Surfaces a small
 * banner when `pendingOpen` is set, so reviewers can see the R15
 * pipeline working end-to-end even before the tabs have real
 * content. W2-W4 will replace this with proper tab-specific
 * consumption (file-tree reveal, iframe navigation, etc.).
 */
import React from 'react';
import { useAppDispatch } from '../../store/hooks';
import { clearPendingOpen, type PendingOpen } from '../../store/slices/appDock.slice';

export interface PendingOpenNoticeProps {
  pending: PendingOpen | null;
  scope: 'current-app' | 'space' | 'browser';
}

function describe(p: PendingOpen): string {
  if (p.url) return `URL: ${p.url}`;
  if (p.absolutePath) return `路径: ${p.absolutePath}`;
  return '（空）';
}

export function PendingOpenNotice({ pending, scope }: PendingOpenNoticeProps): React.ReactElement | null {
  const dispatch = useAppDispatch();
  if (!pending) return null;
  // Only show when this tab is the destination (URL → browser;
  // path → current-app/space).
  if (pending.url && scope !== 'browser') return null;
  if (pending.absolutePath && scope === 'browser') return null;
  return (
    <div
      className="mb-2 p-2 rounded border border-claude-accent/30 bg-claude-accent/5 text-xs"
      data-testid="dock-pending-open"
    >
      <div className="text-claude-text">{describe(pending)}</div>
      <button
        onClick={() => dispatch(clearPendingOpen())}
        className="mt-1 text-claude-accent hover:underline"
        data-testid="dock-pending-open-ack"
      >
        收到（W1 占位）
      </button>
    </div>
  );
}
