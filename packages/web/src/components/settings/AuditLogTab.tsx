/**
 * Plan 056 §6.4 — AuditLogTab
 *
 * 列出 `~/.clawdao/audit/*.jsonl`（按日期倒序）
 * 每行：ts / actor / kind / target / status
 * 过滤器：按 actor / kind / 日期范围 / status
 * 「导出」按钮：下载 JSONL
 *
 * ponytail: 单一表格 + 4 个 filter input + 导出按钮。无分页（limit=500），
 * 无实时推送（plan 056 §6.4 YAGNI）。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { invoke } from '@/services/tauri';
import { Table, Input, Select, Button, Tag, Space, Empty, Spin } from 'antd';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';

export interface AuditEvent {
  ts: string;
  actor: string;
  kind: string;
  target: string;
  status: 'success' | 'failure' | 'blocked';
  payload: Record<string, unknown>;
}

const KIND_OPTIONS = [
  'toolbox_call',
  'skill_install',
  'project_start',
  'project_stop',
  'file_write',
  'shell_exec',
];

const STATUS_COLORS: Record<string, string> = {
  success: 'green',
  failure: 'orange',
  blocked: 'red',
};

export const AuditLogTab: React.FC = () => {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [actorFilter, setActorFilter] = useState('');
  const [kindFilter, setKindFilter] = useState<string | undefined>(undefined);
  const [statusFilter, setStatusFilter] = useState<string | undefined>(undefined);

  const load = async () => {
    setLoading(true);
    try {
      const list = await invoke<AuditEvent[]>('audit_list', { days: 30, limit: 500 });
      setEvents(list);
    } catch (e) {
      console.error('[AuditLogTab] load failed:', e);
      setEvents([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const filtered = useMemo(() => {
    return events.filter((e) => {
      if (actorFilter && !e.actor.includes(actorFilter)) return false;
      if (kindFilter && e.kind !== kindFilter) return false;
      if (statusFilter && e.status !== statusFilter) return false;
      return true;
    });
  }, [events, actorFilter, kindFilter, statusFilter]);

  const exportJsonl = () => {
    const lines = filtered.map((e) => JSON.stringify(e)).join('\n');
    const blob = new Blob([lines + '\n'], { type: 'application/x-ndjson' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `clawdao-audit-${new Date().toISOString().slice(0, 10)}.jsonl`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="p-4 h-full flex flex-col gap-3" data-testid="audit-log-tab">
      <div className="flex items-center gap-2 flex-wrap">
        <Input
          placeholder="按 actor 过滤"
          allowClear
          value={actorFilter}
          onChange={(e) => setActorFilter(e.target.value)}
          style={{ width: 180 }}
        />
        <Select
          placeholder="kind"
          allowClear
          value={kindFilter}
          onChange={setKindFilter}
          options={KIND_OPTIONS.map((k) => ({ value: k, label: k }))}
          style={{ width: 160 }}
        />
        <Select
          placeholder="status"
          allowClear
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: 'success', label: 'success' },
            { value: 'failure', label: 'failure' },
            { value: 'blocked', label: 'blocked' },
          ]}
          style={{ width: 140 }}
        />
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void load()}>刷新</Button>
          <Button icon={<DownloadOutlined />} onClick={exportJsonl} disabled={filtered.length === 0}>
            导出 JSONL
          </Button>
        </Space>
        <span className="text-xs text-claude-textSecondary ml-auto">
          {filtered.length} / {events.length} 条（最近 30 天）
        </span>
      </div>

      {loading ? (
        <div className="flex-1 flex items-center justify-center">
          <Spin />
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex-1 flex items-center justify-center">
          <Empty description="暂无审计记录" />
        </div>
      ) : (
        <Table<AuditEvent>
          dataSource={filtered}
          rowKey={(r) => `${r.ts}-${r.actor}-${r.target}`}
          size="small"
          pagination={{ pageSize: 50 }}
          scroll={{ y: 'calc(100vh - 280px)' }}
          columns={[
            { title: '时间', dataIndex: 'ts', width: 180 },
            { title: 'actor', dataIndex: 'actor', width: 100 },
            {
              title: 'kind',
              dataIndex: 'kind',
              width: 120,
              render: (k: string) => <Tag>{k}</Tag>,
            },
            { title: 'target', dataIndex: 'target', ellipsis: true },
            {
              title: 'status',
              dataIndex: 'status',
              width: 90,
              render: (s: string) => (
                <Tag color={STATUS_COLORS[s] ?? 'default'}>{s}</Tag>
              ),
            },
          ]}
        />
      )}
    </div>
  );
};

export default AuditLogTab;
