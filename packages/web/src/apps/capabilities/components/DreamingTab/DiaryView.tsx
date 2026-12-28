/**
 * DreamingTab/DiaryView.tsx — 日记子视图（v1.0.28 U6）。
 *
 * 读 DREAMS.md → diary.ts 的 parseDiaryEntries（复用解析器，不重写）→
 * 日期 chip 分页 + 单卡片渲染。空态与加载失败各有兜底文案。
 *
 * A11y：日期 chip 用 <button> + aria-pressed（计划硬性要求）。
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  parseDiaryEntries,
  type DreamDiaryEntry,
  type DreamDurability,
} from '../../../../services/memory/dreaming/diary';
import type { DreamDiaryState } from './useDreaming';

const DURABILITY_LABELS: Record<DreamDurability, string> = {
  likely_durable: '可能持久',
  likely_situational: '情境相关',
  unclear: '待定',
};

/** chip 标签：M/D；无日期行 → 序号兜底。 */
function chipLabel(entry: DreamDiaryEntry, index: number): string {
  if (!entry.date) return `条目 ${index + 1}`;
  const ms = Date.parse(entry.date);
  if (!Number.isFinite(ms)) return entry.date;
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wide text-claude-textSecondary">
        {title}
      </div>
      <div className="mt-1">{children}</div>
    </div>
  );
}

function DiaryCard({ entry }: { entry: DreamDiaryEntry }) {
  return (
    <div className="space-y-3 rounded-lg border border-claude-border bg-claude-surface px-4 py-3">
      {entry.date && (
        <div className="text-xs font-medium text-claude-textSecondary">{entry.date}</div>
      )}
      {entry.whatHappened && (
        <Section title="发生了什么">
          <p className="whitespace-pre-wrap text-sm leading-6 text-claude-text">{entry.whatHappened}</p>
        </Section>
      )}
      {entry.reflections && (
        <Section title="反思">
          <p className="whitespace-pre-wrap text-sm leading-6 text-claude-text">{entry.reflections}</p>
        </Section>
      )}
      {entry.candidates.length > 0 && (
        <Section title="候选">
          <ul className="space-y-1">
            {entry.candidates.map((c, i) => (
              <li key={i} className="flex items-start gap-2 text-sm leading-6 text-claude-text">
                <span className="mt-1 inline-block rounded-full bg-claude-surfaceInset px-2 py-0.5 text-[10px] text-claude-textSecondary">
                  {DURABILITY_LABELS[c.durability]}
                </span>
                <span>{c.text}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {entry.lastingUpdates && (
        <Section title="可能的长期更新">
          <p className="whitespace-pre-wrap text-sm leading-6 text-claude-text">{entry.lastingUpdates}</p>
        </Section>
      )}
    </div>
  );
}

export interface DiaryViewProps {
  diary: DreamDiaryState;
  loading: boolean;
  onRefresh: () => void;
}

export const DiaryView: React.FC<DiaryViewProps> = ({ diary, loading, onRefresh }) => {
  const [page, setPage] = useState(0);

  // 最新条目在前（文件序是追加序，新的在末尾）
  const entries = useMemo(
    () => [...parseDiaryEntries(diary.content)].reverse(),
    [diary.content],
  );

  useEffect(() => {
    setPage(0);
  }, [diary.content]);

  if (loading && diary.content === null && !diary.error) {
    return <div className="py-10 text-center text-sm text-claude-textSecondary">加载中…</div>;
  }

  if (diary.error) {
    return (
      <div className="flex min-h-[260px] flex-col items-center justify-center space-y-2 rounded-lg border border-claude-border bg-claude-surface text-center">
        <div className="text-sm font-medium text-claude-text">梦境日记加载失败</div>
        <div className="text-xs text-claude-textSecondary">{diary.error}</div>
        <button
          type="button"
          onClick={onRefresh}
          className="mt-1 rounded-lg border border-claude-border px-3 py-1.5 text-xs text-claude-text hover:bg-claude-surfaceInset"
        >
          重试
        </button>
      </div>
    );
  }

  if (entries.length === 0) {
    return (
      <div className="flex min-h-[260px] flex-col items-center justify-center space-y-2 rounded-lg border border-claude-border bg-claude-surface text-center">
        <div className="text-sm font-medium text-claude-text">还没有梦境日记</div>
        <div className="text-xs text-claude-textSecondary">
          梦境运行时会把每晚的反思写进 DREAMS.md，出现在这里
        </div>
      </div>
    );
  }

  const currentPage = Math.max(0, Math.min(page, entries.length - 1));
  const entry = entries[currentPage];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-xs text-claude-textSecondary">
          系统在回放和整合记忆时写下的原始梦境日记，用于检查记忆系统关注的内容
        </p>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="rounded-lg border border-claude-border bg-claude-surface px-3 py-1.5 text-xs font-medium text-claude-text transition-colors hover:bg-claude-surfaceInset disabled:opacity-50"
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {entries.map((e, idx) => (
          <button
            type="button"
            key={idx}
            aria-pressed={idx === currentPage}
            onClick={() => setPage(idx)}
            className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
              idx === currentPage
                ? 'bg-claude-accent text-white'
                : 'border border-claude-border bg-claude-surface text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text'
            }`}
          >
            {chipLabel(e, idx)}
          </button>
        ))}
      </div>

      {entry && <DiaryCard entry={entry} />}
    </div>
  );
};
