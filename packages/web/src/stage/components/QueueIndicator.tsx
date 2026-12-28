/**
 * components/QueueIndicator.tsx — v1.0.27-pi bug 022 follow-up.
 *
 * Renders a small badge above the chat input when the user has
 * queued one or more messages (sent while a turn is in flight).
 * The badge shows:
 *   - the queue size ("1 条排队中")
 *   - the FIRST queued message as a one-line preview (truncated)
 *   - a 立即发送 (steer) button — cancels the current turn and
 *     sends the next queued message right now
 *   - a × button per queued message — drops that entry
 *
 * The UX matches the reference product (Finder AI) that the user
 * sent as a screenshot — a small floating chip instead of a
 * modal dialog. The default flow (queue + auto-drain with
 * followUp) is implicit; the user can explicitly steer by
 * clicking 立即发送.
 */
import React from 'react';
import { ArrowUpIcon, XMarkIcon } from '@heroicons/react/24/solid';

export interface QueuedMessage {
  id: string;
  text: string;
  attachments?: unknown[];
  selectedSkillIds?: string[];
  createdAt: string;
}

export interface QueueIndicatorProps {
  queue: QueuedMessage[];
  onSteerNext: () => void;
  onRemove: (id: string) => void;
}

const MAX_PREVIEW = 40;

function previewText(text: string): string {
  if (!text) return '';
  const oneLine = text.replace(/\\s+/g, ' ').trim();
  if (oneLine.length <= MAX_PREVIEW) return oneLine;
  return `${oneLine.slice(0, MAX_PREVIEW)}…`;
}

export const QueueIndicator: React.FC<QueueIndicatorProps> = ({
  queue,
  onSteerNext,
  onRemove,
}) => {
  if (queue.length === 0) return null;
  const head = queue[0];
  return (
    <div
      className="mb-2 flex items-center gap-2 rounded-lg border border-claude-accent/30 bg-claude-accent/5 px-2.5 py-1.5"
      // The arrow is `上箭头` per the reference — anchored to the
      // right end of the row. The X is inline with the message
      // text so the user knows which entry they would drop.
      data-testid="ceo-chat-queue-indicator"
    >
      <span
        className="text-[11px] font-medium text-claude-accent whitespace-nowrap shrink-0"
        title="这些消息会在当前 turn 完成后按顺序自动发送"
      >
        {queue.length} 条排队中
      </span>
      <span
        className="flex-1 min-w-0 truncate text-xs text-claude-text"
        title={head.text}
      >
        {previewText(head.text)}
      </span>
      <button
        type="button"
        onClick={onSteerNext}
        // 立即发送 (steer) — cancel the current turn + send this
        // queued message right now. The arrow-up icon matches
        // the reference product.
        className="w-7 h-7 rounded flex items-center justify-center bg-claude-text text-claude-bg hover:bg-claude-text/90 shrink-0"
        title="立即发送（打断当前 turn）"
        aria-label="立即发送（打断当前 turn）"
      >
        <ArrowUpIcon className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={() => onRemove(head.id)}
        className="w-7 h-7 rounded flex items-center justify-center text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset shrink-0"
        title="从队列中移除"
        aria-label="从队列中移除"
      >
        <XMarkIcon className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
