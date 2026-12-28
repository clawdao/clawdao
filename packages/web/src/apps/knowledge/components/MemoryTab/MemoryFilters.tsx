/**
 * MemoryFilters — Phase 6 refactor (#25).
 *
 * Search input + Tab strip + type chips + scope chips. The Tab strip is here
 * (not in index.tsx) because it lives in the same visual band as the search,
 * and routes share the same parent state.
 */

import React from 'react';
import { MagnifyingGlassIcon } from '@heroicons/react/24/solid';
import { MEMORY_TYPE_LABELS } from '../../../../services/memory/types';
import type { MemoryType, MemoryStats } from '../../../../services/memory/types';
import type { TabType, TypeFilter, ScopeFilter } from './types';

export interface MemoryFiltersProps {
  search: string;
  onSearchChange: (v: string) => void;
  activeTab: TabType;
  onTabChange: (t: TabType) => void;
  stats: MemoryStats;
  kbLinkCount: number;
  selectedType: TypeFilter;
  onTypeChange: (t: TypeFilter) => void;
  selectedScope: ScopeFilter;
  onScopeChange: (s: ScopeFilter) => void;
}

const TABS: Array<{ id: TabType; label: (stats: MemoryStats, kbCount: number) => string }> = [
  { id: 'memories', label: (s) => `记忆 (${s.totalMemories})` },
  { id: 'episodes', label: (s) => `情节 (${s.totalEpisodes})` },
  { id: 'scratchpad', label: () => '草稿本' },
  { id: 'kb-links', label: (_s, k) => `KB 链接 (${k})` },
];

const TYPE_OPTIONS: Array<{ value: TypeFilter; label: string }> = [
  { value: 'all', label: '全部' },
  ...((Object.keys(MEMORY_TYPE_LABELS) as MemoryType[]).map((v) => ({
    value: v,
    label: MEMORY_TYPE_LABELS[v],
  }))),
];

const SCOPE_OPTIONS: Array<{ value: ScopeFilter; label: string }> = [
  { value: 'all', label: '全部范围' },
  { value: 'global', label: '全局' },
  { value: 'agent', label: '员工' },
  { value: 'session', label: '会话' },
];

export const MemoryFilters: React.FC<MemoryFiltersProps> = ({
  search, onSearchChange,
  activeTab, onTabChange,
  stats, kbLinkCount,
  selectedType, onTypeChange,
  selectedScope, onScopeChange,
}) => (
  <div className="mb-3 space-y-2">
    <div className="relative">
      <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
      <input
        type="text"
        value={search}
        onChange={(e) => onSearchChange(e.target.value)}
        placeholder="搜索记忆内容、subject、标签..."
        className="w-full pl-10 pr-4 py-2 bg-claude-surface border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
      />
    </div>

    <div className="flex border-b border-claude-border">
      {TABS.map((t) => (
        <button
          key={t.id}
          onClick={() => onTabChange(t.id)}
          className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 ${
            activeTab === t.id
              ? 'text-claude-accent border-claude-accent'
              : 'text-claude-textSecondary border-transparent hover:text-claude-text'
          }`}
        >
          {t.label(stats, kbLinkCount)}
        </button>
      ))}
    </div>

    {activeTab === 'memories' && (
      <>
        <div className="flex flex-wrap gap-2">
          {TYPE_OPTIONS.map((t) => (
            <button
              key={t.value}
              onClick={() => onTypeChange(t.value)}
              className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                selectedType === t.value
                  ? 'bg-claude-accent text-white'
                  : 'bg-claude-surface text-claude-textSecondary hover:text-claude-text border border-claude-border'
              }`}
            >
              {t.label}
              {t.value !== 'all' && (
                <span className="ml-1 opacity-70">
                  ({stats.byType[t.value as MemoryType] ?? 0})
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {SCOPE_OPTIONS.map((s) => (
            <button
              key={s.value}
              onClick={() => onScopeChange(s.value)}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors ${
                selectedScope === s.value
                  ? 'bg-claude-accent/20 text-claude-accent'
                  : 'text-claude-textSecondary hover:text-claude-text'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </>
    )}
  </div>
);
