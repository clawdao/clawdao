/**
 * MemoryTab — Phase 6 + #25 refactor top-level shell.
 *
 * Slim composition root: hooks own the data + consolidator state; subcomponents
 * own the visual blocks. This file routes tabs and wires handlers. Replaces
 * the 676-line monolith with a ~110-line orchestrator.
 *
 * Original responsibilities (now distributed):
 *   - data loading     → useMemoryData.ts
 *   - consolidator     → useConsolidator.ts
 *   - toolbar          → MemoryToolbar.tsx
 *   - search + filters → MemoryFilters.tsx
 *   - memory cards     → MemoryCard.tsx + tabs.tsx::MemoryListTab
 *   - episode list     → tabs.tsx::EpisodesTab + EpisodeCard
 *   - scratchpad form  → tabs.tsx::ScratchpadTab
 *   - kb-link list     → tabs.tsx::KbLinksTab
 *   - edit dialog      → EditMemoryDialog.tsx (with Esc support)
 */

import React, { useMemo, useState } from 'react';
import { InformationCircleIcon } from '@heroicons/react/24/solid';
import type { SemanticMemory } from '../../../../services/memory/types';
import { useMemoryData } from './useMemoryData';
import { useConsolidator } from './useConsolidator';
import { MemoryToolbar } from './MemoryToolbar';
import { MemoryFilters } from './MemoryFilters';
import {
  MemoryListTab,
  EpisodesTab,
  ScratchpadTab,
  KbLinksTab,
} from './tabs';
import { EditMemoryDialog } from './EditMemoryDialog';
import type { TabType, TypeFilter, ScopeFilter } from './types';

export const MemoryTab: React.FC = () => {
  const data = useMemoryData();
  const consolidator = useConsolidator();

  const [activeTab, setActiveTab] = useState<TabType>('memories');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState<TypeFilter>('all');
  const [selectedScope, setSelectedScope] = useState<ScopeFilter>('all');

  // Edit dialog state
  const [editing, setEditing] = useState<SemanticMemory | null>(null);
  const [editContent, setEditContent] = useState('');

  // Filtered, sorted memory list — fold filtering into the parent because
  // both MemoryFilters and MemoryListTab need the result.
  const filteredMemories = useMemo(() => {
    let result = data.memories;
    if (selectedType !== 'all') result = result.filter((m) => m.type === selectedType);
    if (selectedScope !== 'all') result = result.filter((m) => m.scope === selectedScope);
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter(
        (m) =>
          m.content.toLowerCase().includes(q) ||
          m.subject?.toLowerCase().includes(q) ||
          m.tags.some((t) => t.toLowerCase().includes(q)),
      );
    }
    return [...result].sort((a, b) => b.importanceScore - a.importanceScore);
  }, [data.memories, selectedType, selectedScope, searchQuery]);

  const handleDelete = (m: SemanticMemory) => {
    if (!confirm(`确定删除这条记忆？\n\n${m.content.slice(0, 100)}`)) return;
    void data.deleteMemory(m);
  };

  const handleEdit = (m: SemanticMemory) => {
    setEditing(m);
    setEditContent(m.content);
  };

  const handleSaveEdit = async () => {
    if (!editing) return;
    await data.editMemory(editing.id, { content: editContent });
    setEditing(null);
    setEditContent('');
  };

  return (
    <div className="h-full flex flex-col">
      <MemoryToolbar
        stats={data.stats}
        kbLinkCount={data.kbLinks.length}
        pending={consolidator.pending}
        busy={consolidator.busy}
        report={consolidator.report}
        onReload={() => void data.reload()}
        onConsolidate={() => void consolidator.runConsolidate(data.reload)}
        onPromoteAll={() => void consolidator.promoteAll(data.reload)}
        onRefreshWorkspaces={() => void consolidator.refreshWorkspaces(data.memories)}
      />

      <MemoryFilters
        search={searchQuery}
        onSearchChange={setSearchQuery}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        stats={data.stats}
        kbLinkCount={data.kbLinks.length}
        selectedType={selectedType}
        onTypeChange={setSelectedType}
        selectedScope={selectedScope}
        onScopeChange={setSelectedScope}
      />

      <div className="flex-1 overflow-y-auto">
        {data.loading ? (
          <div className="text-center py-8 text-claude-textSecondary">加载中...</div>
        ) : activeTab === 'memories' ? (
          <MemoryListTab memories={filteredMemories} onEdit={handleEdit} onDelete={handleDelete} />
        ) : activeTab === 'episodes' ? (
          <EpisodesTab episodes={data.episodes} />
        ) : activeTab === 'scratchpad' ? (
          <ScratchpadTab
            value={data.scratchpad}
            onChange={data.setScratchpad}
            onSave={() => data.saveScratchpad(data.scratchpad)}
          />
        ) : (
          <KbLinksTab links={data.kbLinks} />
        )}
      </div>

      <div className="mt-4 p-3 rounded-lg bg-claude-surfaceInset border border-claude-border flex items-start gap-2">
        <InformationCircleIcon className="w-4 h-4 text-claude-accent shrink-0 mt-0.5" />
        <div className="text-xs text-claude-textSecondary">
          <p>记忆按 <strong>范围</strong>（全局/员工/会话）和 <strong>类型</strong>（事实/偏好/规则等）组织。</p>
          <p className="mt-1">运行「合并」会用 LLM 去重并标记可提升的稳定记忆；「导出文件」把 AGENT 记忆写回 MEMORY.md。</p>
        </div>
      </div>

      {editing && (
        <EditMemoryDialog
          memory={editing}
          content={editContent}
          onContentChange={setEditContent}
          onSave={() => void handleSaveEdit()}
          onCancel={() => setEditing(null)}
        />
      )}
    </div>
  );
};

export default MemoryTab;
