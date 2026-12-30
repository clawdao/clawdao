/**
 * features/feedback/components/DiscoverConnectionChip.tsx —— 发现页页头「ClawDao 已连接」chip
 *
 * 版式对齐 demo：连接状态收进页头（不再靠反馈页左栏常驻面板）。
 * 只读 `issue_agent_status`（30s 轮询）—— **不**触发配对副作用（配对仍归 `useAutoPair`）。
 *
 * @module features/feedback/components/DiscoverConnectionChip
 */
import React, { useEffect, useState } from 'react';

import { fetchDeviceStatus } from '../agentApi';
import type { FeedbackDeviceStatus } from '../types';
import type { DeviceConnectionState } from '../useAutoPair';

export function useDiscoverConnection(): {
  status: FeedbackDeviceStatus | null;
  connection: DeviceConnectionState;
} {
  const [status, setStatus] = useState<FeedbackDeviceStatus | null>(null);
  const [connection, setConnection] = useState<DeviceConnectionState>('connecting');

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const next = await fetchDeviceStatus();
        if (!alive) return;
        setStatus(next);
        setConnection(next?.paired ? 'connected' : 'needs-login');
      } catch {
        if (!alive) return;
        setConnection('error');
      }
    };
    void load();
    const timer = window.setInterval(() => {
      void load();
    }, 30_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  return { status, connection };
}

export function connectionChipLabel(connection: DeviceConnectionState): string {
  switch (connection) {
    case 'connected':
      return '已连接';
    case 'connecting':
      return '连接中…';
    default:
      return '未连接';
  }
}

export function DiscoverConnectionChip({
  status,
  connection,
}: {
  status: FeedbackDeviceStatus | null;
  connection: DeviceConnectionState;
}) {
  const connected = connection === 'connected' && Boolean(status?.paired);
  return (
    <span
      data-testid="discover-connection-chip"
      data-connected={connected ? 'true' : 'false'}
      className={`h-7 inline-flex items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] whitespace-nowrap ${
        connected
          ? 'border-claude-border bg-claude-surface text-claude-text'
          : 'border-claude-border bg-claude-surface text-claude-textSecondary'
      }`}
      title={connected ? '本机 ClawDao 已连接亿检链账号' : '本机 ClawDao 尚未连接亿检链账号'}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-claude-accent' : 'bg-claude-textTertiary'}`} />
      <span>ClawDao {connectionChipLabel(connection)}</span>
      {connected && status?.deviceName ? (
        <span className="text-claude-textTertiary truncate max-w-[180px]">· {status.deviceName}</span>
      ) : null}
    </span>
  );
}

export default DiscoverConnectionChip;
