/**
 * v1.0.26 — 审计日志查看面板（plan 32 §10.3 / Stage E E-2）。
 *
 * 订阅 auditLog 的新事件，列表显示最新 50 条；支持按类型筛选、清空。
 * 通过 SettingsPanel「安全」tab 底部入口或直接 mount 使用。
 *
 * @module components/SecurityDialog/AuditLogPanel
 */
import React, { useEffect, useState } from 'react';
import { auditLog } from '../../services/security/audit-log';
import type { AuditEvent, AuditEventType } from '@clawdao/shared-types';

const TYPE_LABEL: Record<AuditEventType, string> = {
  command: '命令',
  file_write: '文件写',
  file_read: '文件读',
  network: '网络',
  approval: '审批',
  mode_change: '模式变更',
  secret_masked: '密钥掩码',
};

const TYPE_COLOR: Record<AuditEventType, string> = {
  command: 'text-blue-600',
  file_write: 'text-amber-600',
  file_read: 'text-claude-textSecondary',
  network: 'text-purple-600',
  approval: 'text-green-600',
  mode_change: 'text-claude-accent',
  secret_masked: 'text-red-600',
};

function decisionLabel(d: AuditEvent['decision']): string {
  switch (d) {
    case 'allow':
    case 'approved':
      return '允许';
    case 'approved_session':
      return 'Session 允许';
    case 'prompt':
      return '询问';
    case 'forbidden':
    case 'denied':
      return '拒绝';
    case 'masked':
      return '已掩码';
    case 'changed':
      return '已变更';
  }
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  return `${d.toLocaleDateString()} ${d.toLocaleTimeString()}`;
}

export const AuditLogPanel: React.FC = () => {
  const [events, setEvents] = useState<AuditEvent[]>(() => auditLog.list({ limit: 50 }));
  const [filter, setFilter] = useState<AuditEventType | 'all'>('all');

  useEffect(() => {
    const unsubscribe = auditLog.subscribe((event) => {
      setEvents((prev) => [event, ...prev].slice(0, 50));
    });
    return unsubscribe;
  }, []);

  const filtered = filter === 'all' ? events : events.filter((e) => e.type === filter);
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-claude-text">审计日志（最近 {events.length} 条）</h3>
        <div className="flex items-center gap-2">
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as typeof filter)}
            className="px-2 py-1 text-xs rounded border border-claude-border bg-claude-bg text-claude-text"
          >
            <option value="all">全部</option>
            {Object.entries(TYPE_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <button
            onClick={() => auditLog.clear()}
            className="px-2 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:bg-claude-border/50"
          >
            清空
          </button>
        </div>
      </div>
      <div className="rounded-lg border border-claude-border bg-claude-surface max-h-96 overflow-auto">
        {filtered.length === 0 ? (
          <div className="p-4 text-xs text-claude-textSecondary text-center">暂无审计日志。</div>
        ) : (
          filtered.map((event) => (
            <div
              key={event.id}
              className="px-3 py-2 text-xs border-b border-claude-border last:border-b-0"
            >
              <div className="flex items-center gap-2">
                <span className={`text-[10px] font-medium ${TYPE_COLOR[event.type]}`}>
                  {TYPE_LABEL[event.type]}
                </span>
                <span className="text-claude-textTertiary">{formatTime(event.timestamp)}</span>
                <span className="ml-auto text-claude-textSecondary">
                  {decisionLabel(event.decision)}
                </span>
              </div>
              <code className="block mt-1 font-mono text-[11px] text-claude-text truncate">
                {event.subject}
              </code>
              {event.justification && (
                <p className="mt-0.5 text-[10px] text-claude-textTertiary">{event.justification}</p>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
