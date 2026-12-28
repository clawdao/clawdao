/**
 * components/common/GatewayStatusChip.tsx — added 2026-07-18.
 *
 * Tiny status pill for the Pi HTTP Gateway sidecar (port 5291).
 * Lives in ChatInput's `rightToolbar` slot — sits beside the
 * ModelPicker so the user sees sidecar health without scrolling.
 *
 * Behavior:
 *   - running  → green dot + "Pi Gateway" (passive indicator)
 *   - starting → amber pulsing dot + "启动中…" (transient)
 *   - stopped  → amber dot + clickable "离线 · 重启" affordance
 *   - error    → red dot + clickable "出错 · 重试" affordance
 *   - unknown  → grey dot + "检测中…" (first poll in flight)
 *
 * ponytail: no fancy animations or tooltips — the chip is a
 * 1-line affordance. Wording follows the user's
 * screenshot_2026-07-18 complaint "为什么频繁出错, 无法启动?
 * 而且还没有 log 信息" — the chip turns the failure from invisible
 * into actionable.
 */
import React from 'react';
import { useGatewayStatus } from '../../hooks/useGatewayStatus';

export const GatewayStatusChip: React.FC = () => {
  const { health, retry, retrying } = useGatewayStatus();

  if (health === 'running') {
    return (
      <span
        className="inline-flex items-center gap-1 text-[10px] text-claude-textTertiary"
        title="Pi Gateway sidecar 在 5291 端口运行中"
      >
        <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
        Pi Gateway
      </span>
    );
  }

  if (health === 'starting') {
    return (
      <span
        className="inline-flex items-center gap-1 text-[10px] text-claude-textTertiary"
        title="sidecar 启动中…"
      >
        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
        Pi Gateway 启动中…
      </span>
    );
  }

  // stopped / error / unknown — show clickable retry affordance.
  const isError = health === 'error';
  const label =
    retrying
      ? '正在重启…'
      : isError
        ? 'Pi Gateway 出错 · 重试'
        : health === 'unknown'
          ? 'Pi Gateway 检测中…'
          : 'Pi Gateway 离线 · 重试';

  return (
    <button
      type="button"
      onClick={() => void retry()}
      disabled={retrying || health === 'unknown'}
      className={`inline-flex items-center gap-1 text-[10px] rounded px-1 transition-colors disabled:opacity-60 ${
        isError
          ? 'text-red-500 hover:text-red-600'
          : 'text-amber-600 hover:text-amber-700'
      }`}
      title="点击调用 gateway_start 重启 sidecar"
    >
      <span
        className={`w-1.5 h-1.5 rounded-full animate-pulse ${
          isError ? 'bg-red-500' : 'bg-amber-500'
        }`}
      />
      {label}
    </button>
  );
};

export default GatewayStatusChip;
