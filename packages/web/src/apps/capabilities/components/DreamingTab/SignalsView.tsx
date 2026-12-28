/**
 * DreamingTab/SignalsView.tsx — 信号子视图（v1.0.28 U6）。
 *
 * 三组列表改为 Tab 切换（严格数据流顺序：等待中条目 / 已扎根信号 / 今日已提升）：
 * 已扎根（被最近梦境捕获进候选，有强化信号）/ 等待中（有召回
 * 信号、未晋升，支持「最近/信号」排序切换）/ 今日已提升。条目四行式：
 * 来源 badge / 摘要 / 计数行 / 晋升或最近召回时间。
 *
 * IM provenance 待确认队列（deep.needsUserConfirm）固定展示在 Tab 上方，
 * 带确认/拒绝按钮（接 U5 确认门，执行路径见 dreaming/confirm.ts）。
 *
 * A11y：Tab 用 role=tablist/tab + aria-selected；排序切换用
 * <button> + aria-pressed（计划硬性要求）。
 */

import React, { useMemo, useState } from 'react';
import type {
  DreamingStatusData,
  DreamSignalEntry,
} from '../../../../services/memory/dreaming/status';
import type { MemorySource } from '../../../../services/memory/types';
import type { DreamDecisionResult } from '../../../../services/memory/dreaming/confirm';

const SOURCE_LABELS: Record<MemorySource, string> = {
  extraction: '对话提取',
  quick_rule: '规则提取',
  auto_sync: '自动同步',
  tool_write: '工具写入',
  user_manual: '手动写入',
  kb_bridge: 'KB 桥接',
  dev_seed: '种子数据',
};

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

// ── 条目卡片（四行式）───────────────────────────────────────────────────────

function SignalEntryRow({ entry }: { entry: DreamSignalEntry }) {
  const counts = [
    entry.recallCount > 0 ? `${entry.recallCount} 次召回` : '',
    entry.uniqueQueryCount > 0 ? `${entry.uniqueQueryCount} 个查询` : '',
    entry.accessCount > 0 ? `访问 ${entry.accessCount} 次` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="space-y-1.5 px-4 py-3">
      <div>
        <span className="inline-block rounded-full bg-claude-surfaceInset px-2 py-0.5 text-[10px] text-claude-textSecondary">
          {SOURCE_LABELS[entry.source] ?? entry.source}
        </span>
      </div>
      <div className="text-sm leading-5 text-claude-text">{entry.snippet}</div>
      {counts && <div className="text-[10px] text-claude-textSecondary">{counts}</div>}
      <div className="text-[10px] text-claude-textSecondary">
        {entry.promotedAt
          ? `晋升于 ${formatDateTime(entry.promotedAt)}`
          : `最近召回 ${formatDateTime(entry.lastRecalledAt)}`}
      </div>
    </div>
  );
}

function SignalGroup({
  title,
  description,
  emptyText,
  entries,
  action,
}: {
  title: string;
  description: string;
  emptyText: string;
  entries: DreamSignalEntry[];
  /** 标题行右侧插槽（等待中组的排序切换） */
  action?: React.ReactNode;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm font-medium text-claude-text">{title}</div>
          <div className="mt-1 text-xs text-claude-textSecondary">{description}</div>
        </div>
        <div className="flex items-center gap-2">
          {action}
          <span className="rounded-full border border-claude-border bg-claude-surfaceInset px-2 py-1 text-xs text-claude-textSecondary">
            {entries.length}
          </span>
        </div>
      </div>
      {entries.length === 0 ? (
        <div className="rounded-lg border border-claude-border bg-claude-surface px-4 py-4 text-sm text-claude-textSecondary">
          {emptyText}
        </div>
      ) : (
        <div className="divide-y divide-claude-border overflow-hidden rounded-lg border border-claude-border bg-claude-surface">
          {entries.map((entry) => (
            <SignalEntryRow key={entry.memoryId} entry={entry} />
          ))}
        </div>
      )}
    </div>
  );
}

// ── IM 待确认队列 ───────────────────────────────────────────────────────────

function ConfirmQueue({
  status,
  confirmBusy,
  onConfirm,
  onReject,
}: {
  status: DreamingStatusData;
  confirmBusy: string | null;
  onConfirm: (runId: string, memoryId: string) => Promise<DreamDecisionResult>;
  onReject: (runId: string, memoryId: string) => Promise<DreamDecisionResult>;
}) {
  const [feedback, setFeedback] = useState<string | null>(null);
  if (status.confirmQueue.length === 0) return null;

  const decide = async (
    action: (runId: string, memoryId: string) => Promise<DreamDecisionResult>,
    runId: string,
    memoryId: string,
  ) => {
    setFeedback(null);
    const result = await action(runId, memoryId);
    if (result.status === 'failed') {
      setFeedback(
        result.error === 'no_llm_credentials'
          ? '当前没有启用的 LLM 配置，无法执行晋升；配置后可重试'
          : `操作失败：${result.error}`,
      );
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-yellow-500/30 bg-yellow-500/5 px-4 py-3">
      <div>
        <div className="text-sm font-medium text-claude-text">待确认（IM 来源）</div>
        <div className="mt-1 text-xs text-claude-textSecondary">
          这些候选的召回信号可追溯到 IM 外部消息，需你确认后才会晋升（防注入闸门）
        </div>
      </div>
      {feedback && (
        <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-300" role="alert">
          {feedback}
        </div>
      )}
      <div className="space-y-2">
        {status.confirmQueue.map((item) => (
          <div
            key={`${item.runId}-${item.memoryId}`}
            className="flex items-start justify-between gap-3 rounded-lg border border-claude-border bg-claude-surface px-3 py-2"
          >
            <div className="min-w-0">
              <div className="text-sm leading-5 text-claude-text">{item.snippet}</div>
              <div className="mt-0.5 text-[10px] text-claude-textSecondary">
                打分 {item.score.toFixed(2)} · 记忆 {item.memoryId.slice(0, 14)}…
              </div>
            </div>
            <div className="flex flex-shrink-0 items-center gap-2">
              <button
                type="button"
                disabled={confirmBusy === item.memoryId}
                onClick={() => void decide(onConfirm, item.runId, item.memoryId)}
                className="rounded-lg bg-claude-accent px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-claude-accentHover disabled:opacity-50"
              >
                {confirmBusy === item.memoryId ? '执行中…' : '确认晋升'}
              </button>
              <button
                type="button"
                disabled={confirmBusy === item.memoryId}
                onClick={() => void decide(onReject, item.runId, item.memoryId)}
                className="rounded-lg border border-claude-border px-3 py-1 text-xs text-claude-textSecondary transition-colors hover:bg-claude-surfaceInset hover:text-claude-text disabled:opacity-50"
              >
                拒绝
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── 主组件 ──────────────────────────────────────────────────────────────────

type WaitingSort = 'recent' | 'signals';
type SignalSection = 'grounded' | 'waiting' | 'promoted';

/** 严格数据流顺序：等待中（原始信号）→ 已扎根（被梦境捕获）→ 今日已提升（晋升结果）。 */
const SECTIONS: Array<{ key: SignalSection; label: string }> = [
  { key: 'waiting', label: '等待中条目' },
  { key: 'grounded', label: '已扎根信号' },
  { key: 'promoted', label: '今日已提升' },
];

export interface SignalsViewProps {
  status: DreamingStatusData | null;
  loading: boolean;
  confirmBusy: string | null;
  onConfirm: (runId: string, memoryId: string) => Promise<DreamDecisionResult>;
  onReject: (runId: string, memoryId: string) => Promise<DreamDecisionResult>;
}

export const SignalsView: React.FC<SignalsViewProps> = ({
  status,
  loading,
  confirmBusy,
  onConfirm,
  onReject,
}) => {
  const [sort, setSort] = useState<WaitingSort>('recent');
  // 默认打开数据流起点：等待中条目（最需要处理的队列）
  const [section, setSection] = useState<SignalSection>('waiting');

  const waitingEntries = useMemo(() => {
    const entries = [...(status?.waiting ?? [])];
    if (sort === 'signals') {
      entries.sort((a, b) => {
        if (b.recallCount !== a.recallCount) return b.recallCount - a.recallCount;
        return b.uniqueQueryCount - a.uniqueQueryCount;
      });
    } else {
      entries.sort((a, b) => {
        const aMs = a.lastRecalledAt ? Date.parse(a.lastRecalledAt) : -Infinity;
        const bMs = b.lastRecalledAt ? Date.parse(b.lastRecalledAt) : -Infinity;
        if (bMs !== aMs) return bMs - aMs;
        return b.recallCount - a.recallCount;
      });
    }
    return entries;
  }, [status?.waiting, sort]);

  if (!status) {
    return (
      <div className="py-10 text-center text-sm text-claude-textSecondary">
        {loading ? '加载中…' : '暂无信号数据'}
      </div>
    );
  }

  const sortToggle = (
    <div className="flex items-center gap-1 rounded-lg border border-claude-border bg-claude-surface p-1">
      {(['recent', 'signals'] as const).map((s) => (
        <button
          type="button"
          key={s}
          aria-pressed={sort === s}
          onClick={() => setSort(s)}
          className={`rounded-lg px-2.5 py-1 text-xs transition-colors ${
            sort === s
              ? 'bg-claude-accent text-white'
              : 'text-claude-textSecondary hover:text-claude-text'
          }`}
        >
          {s === 'recent' ? '最近' : '信号'}
        </button>
      ))}
    </div>
  );

  return (
    <div className="space-y-5">
      <div>
        <p className="text-xs text-claude-textSecondary">
          检视已扎根的召回信号、等待晋升的候选、以及今日已提升的条目
        </p>
        <div className="mt-1 text-xs text-claude-textSecondary">
          {status.grounded.length} 已扎根 · {status.waiting.length} 等待中 ·{' '}
          {status.promotedTodayEntries.length} 今日已提升
        </div>
      </div>

      <ConfirmQueue
        status={status}
        confirmBusy={confirmBusy}
        onConfirm={onConfirm}
        onReject={onReject}
      />

      <div
        className="flex flex-wrap items-center gap-1 rounded-lg border border-claude-border bg-claude-surface p-1"
        role="tablist"
        aria-label="信号分组"
      >
        {SECTIONS.map((s) => {
          const count =
            s.key === 'grounded'
              ? status.grounded.length
              : s.key === 'waiting'
                ? waitingEntries.length
                : status.promotedTodayEntries.length;
          return (
            <button
              type="button"
              key={s.key}
              role="tab"
              aria-selected={section === s.key}
              onClick={() => setSection(s.key)}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                section === s.key
                  ? 'bg-claude-accent text-white'
                  : 'text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text'
              }`}
            >
              {s.label}
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                  section === s.key
                    ? 'bg-white/20 text-white'
                    : 'bg-claude-surfaceInset text-claude-textSecondary'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {section === 'waiting' && (
        <SignalGroup
          title="等待中条目"
          description="有召回信号、尚未晋升的记忆"
          emptyText="暂无等待中条目——记忆被反复召回后会进入这里"
          entries={waitingEntries}
          action={sortToggle}
        />
      )}

      {section === 'grounded' && (
        <SignalGroup
          title="已扎根信号"
          description="被最近一次梦境捕获为候选、已有强化信号的记忆"
          emptyText="暂无已扎根信号——梦境运行后，被捕获的记忆会出现在这里"
          entries={status.grounded}
        />
      )}

      {section === 'promoted' && (
        <SignalGroup
          title="今日已提升"
          description="今天被梦境晋升为更高优先级的记忆"
          emptyText="今日暂无提升"
          entries={status.promotedTodayEntries}
        />
      )}
    </div>
  );
};
