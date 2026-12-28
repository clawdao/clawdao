/**
 * Memory tab sub-tabs — Phase 6 refactor (#25).
 *
 * Lightweight per-tab body components. Each is < 60 lines so co-locating
 * them in one file is cleaner than four near-empty files. Heavier components
 * (MemoryCard, EditMemoryDialog) live in their own files.
 */

import React, { useState } from 'react';
import type { Episode, MemoryKBLink, SemanticMemory } from '../../../../services/memory/types';
import { MemoryCard } from './MemoryCard';
import { Chip } from './MemoryCard';

// ── memories tab ───────────────────────────────────────────────────────────

export const MemoryListTab: React.FC<{
  memories: SemanticMemory[];
  onEdit: (m: SemanticMemory) => void;
  onDelete: (m: SemanticMemory) => void;
}> = ({ memories, onEdit, onDelete }) => {
  if (memories.length === 0) {
    return <div className="text-center py-8 text-claude-textSecondary">无匹配记忆</div>;
  }
  return (
    <div className="space-y-3">
      {memories.map((m) => (
        <MemoryCard key={m.id} memory={m} onEdit={onEdit} onDelete={onDelete} />
      ))}
    </div>
  );
};

// ── episodes tab ───────────────────────────────────────────────────────────

export const EpisodeCard: React.FC<{ episode: Episode }> = ({ episode }) => (
  <div className="p-4 rounded-lg border border-claude-border bg-claude-surface">
    <div className="flex items-start justify-between mb-2">
      <div>
        <h4 className="font-medium text-claude-text">
          {episode.goal || episode.summary || '未命名情节'}
        </h4>
        <p className="text-xs text-claude-textSecondary mt-1">
          {new Date(episode.startedAt).toLocaleString()} · {episode.outcome}
        </p>
      </div>
      <span
        className={`text-xs px-2 py-0.5 rounded ${
          episode.outcome === 'success'
            ? 'bg-green-500/10 text-green-600'
            : episode.outcome === 'failed'
            ? 'bg-red-500/10 text-red-600'
            : 'bg-yellow-500/10 text-yellow-600'
        }`}
      >
        {episode.outcome}
      </span>
    </div>
    <p className="text-sm text-claude-textSecondary">{episode.summary}</p>
    {episode.linkedMemoryIds.length > 0 && (
      <p className="text-[11px] text-claude-textSecondary mt-2">
        关联记忆: {episode.linkedMemoryIds.length} 条
      </p>
    )}
    {episode.toolsUsed.length > 0 && (
      <div className="flex flex-wrap gap-1 mt-2">
        {episode.toolsUsed.map((tool) => (
          <span
            key={tool}
            className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary font-mono"
          >
            {tool}
          </span>
        ))}
      </div>
    )}
  </div>
);

export const EpisodesTab: React.FC<{ episodes: Episode[] }> = ({ episodes }) => {
  if (episodes.length === 0) {
    return <div className="text-center py-8 text-claude-textSecondary">暂无情节记忆</div>;
  }
  return (
    <div className="space-y-3">
      {episodes.map((ep) => <EpisodeCard key={ep.id} episode={ep} />)}
    </div>
  );
};

// ── scratchpad tab ─────────────────────────────────────────────────────────

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * Scratchpad editor + save button. The save state is local so the button
 * can give the user visible feedback (saving… → saved ✓ / error ✗). The
 * parent's onSave() may be async; we await it and update the state.
 */
export const ScratchpadTab: React.FC<{
  value: string;
  onChange: (v: string) => void;
  onSave: () => Promise<void> | void;
}> = ({ value, onChange, onSave }) => {
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);

  const handleSave = async () => {
    setSaveState('saving');
    setSaveError(null);
    try {
      await onSave();
      setSaveState('saved');
      // Auto-revert the chip to the default label after 1.5s so the
      // user can see confirmation without it lingering forever.
      window.setTimeout(() => setSaveState('idle'), 1500);
    } catch (err) {
      setSaveState('error');
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const buttonLabel =
    saveState === 'saving'
      ? '保存中…'
      : saveState === 'saved'
        ? '已保存 ✓'
        : saveState === 'error'
          ? '保存失败 ✗'
          : '保存草稿';
  const buttonClass =
    saveState === 'saved'
      ? 'bg-green-600 text-white'
      : saveState === 'error'
        ? 'bg-red-600 text-white'
        : 'bg-claude-accent text-white hover:bg-claude-accent/90';

  return (
    <div className="space-y-3">
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="在此记录当前任务、待办事项、思考过程..."
        className="w-full h-64 p-4 bg-claude-surface border border-claude-border rounded-lg text-sm resize-none focus:outline-none focus:border-claude-accent"
      />
      <div className="flex items-center justify-end gap-3">
        {saveError && (
          <span className="text-xs text-red-500" role="alert">
            {saveError}
          </span>
        )}
        <button
          onClick={() => void handleSave()}
          disabled={saveState === 'saving'}
          className={`px-4 py-2 rounded-lg text-sm transition-colors disabled:opacity-60 ${buttonClass}`}
        >
          {buttonLabel}
        </button>
      </div>
    </div>
  );
};

// ── kb-links tab ───────────────────────────────────────────────────────────

const KbLinkCard: React.FC<{ link: MemoryKBLink }> = ({ link }) => (
  <div className="p-3 rounded-lg border border-claude-border bg-claude-surface">
    <div className="flex flex-wrap items-center gap-2 text-[11px] text-claude-textSecondary mb-1">
      <Chip>{link.relationship}</Chip>
      <span>记忆 {link.memoryId.slice(0, 14)}…</span>
      <span>↔</span>
      <span>KB {link.kbId}</span>
      <span>· doc {link.docId}</span>
    </div>
    {link.summary && (
      <p className="text-xs text-claude-text">{link.summary}</p>
    )}
    <p className="text-[10px] text-claude-textSecondary mt-1">
      最近校验：{new Date(link.lastVerifiedAt).toLocaleString()}
    </p>
  </div>
);

export const KbLinksTab: React.FC<{ links: MemoryKBLink[] }> = ({ links }) => {
  if (links.length === 0) {
    return (
      <div className="text-center py-8 text-claude-textSecondary">
        暂无记忆 ↔ KB 链接。<br />
        链接来自三种途径：会话绑定的知识库内容与新记忆匹配（reference）、
        通过 kb_add 写入的文档自动生成索引记忆（source）、
        或记忆被提升进 KB（promotion）。当前会话未绑定 KB 或未命中时为空属正常。
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {links.map((l) => <KbLinkCard key={`${l.memoryId}-${l.kbId}-${l.docId}`} link={l} />)}
    </div>
  );
};
