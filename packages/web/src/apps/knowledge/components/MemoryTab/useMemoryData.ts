/**
 * useMemoryData — Phase 6 refactor (#25).
 *
 * Owns the data-layer state for the Memory tab: memories, episodes,
 * scratchpad, stats, kb-links. Provides `load` (with re-loadable identity)
 * + per-action mutators (edit, delete, save scratchpad). The Memory tab UI
 * is a thin shell on top of this hook.
 *
 * Failures are logged + swallowed at this layer; the UI uses `loading` /
 * action-level return values to decide what to show.
 */

import { useCallback, useEffect, useState } from 'react';
import { memoryManager } from '../../../../services/memory/manager';
import { memoryStorage } from '../../../../services/memory/storage';
import type {
  SemanticMemory,
  Episode,
  MemoryKBLink,
  MemoryStats,
} from '../../../../services/memory/types';

export const EMPTY_STATS: MemoryStats = {
  totalMemories: 0,
  totalEpisodes: 0,
  byType: {
    fact: 0, preference: 0, skill: 0, context: 0, rule: 0,
    error: 0, experience: 0, persona: 0, org: 0, session_meta: 0,
  },
  byPriority: { transient: 0, short_term: 0, long_term: 0, permanent: 0 },
};

export interface MemoryDataState {
  loading: boolean;
  memories: SemanticMemory[];
  episodes: Episode[];
  scratchpad: string;
  stats: MemoryStats;
  kbLinks: MemoryKBLink[];
}

export interface MemoryDataActions {
  reload: () => Promise<void>;
  saveScratchpad: (value: string) => Promise<void>;
  setScratchpad: (value: string) => void;
  deleteMemory: (m: SemanticMemory) => Promise<void>;
  editMemory: (id: string, patch: Partial<SemanticMemory>) => Promise<void>;
}

export function useMemoryData(): MemoryDataState & MemoryDataActions {
  const [loading, setLoading] = useState(true);
  const [memories, setMemories] = useState<SemanticMemory[]>([]);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [scratchpad, setScratchpad] = useState('');
  const [stats, setStats] = useState<MemoryStats>(EMPTY_STATS);
  const [kbLinks, setKbLinks] = useState<MemoryKBLink[]>([]);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      await memoryManager.init();
      const [mems, eps, sp, st] = await Promise.all([
        memoryManager.listAll(),
        memoryStorage.listAllEpisodes(),
        memoryManager.getScratchpad('global', null),
        memoryManager.stats(),
      ]);
      setMemories(mems);
      setEpisodes(eps);
      setScratchpad(sp?.content ?? '');
      setStats(st);
      // Batched KB-link fetch (review fix #12).
      // Do NOT pre-filter by `kbSourceIds.length > 0`: a link row can exist
      // while the memory's mirror field is empty (mirror write is best-effort
      // and swallows failures in kbBridge). Probing all live memory IDs is
      // one batched IPC call and shows every link that still has a memory.
      const candidateIds = mems.map((m) => m.id);
      if (candidateIds.length > 0) {
        try {
          const grouped = await memoryStorage.listKbLinksForMemories(candidateIds);
          setKbLinks(Object.values(grouped).flat());
        } catch (err) {
          console.warn('[MemoryTab] batched kb-link load failed:', err);
          setKbLinks([]);
        }
      } else {
        setKbLinks([]);
      }
    } catch (err) {
      console.error('[MemoryTab] load failed:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const saveScratchpad = useCallback(async (value: string) => {
    await memoryManager.updateScratchpad({ content: value }, 'global', null);
  }, []);

  const deleteMemory = useCallback(async (m: SemanticMemory) => {
    try {
      await memoryManager.delete(m.id);
      await reload();
    } catch (err) {
      console.error('[MemoryTab] delete failed:', err);
    }
  }, [reload]);

  const editMemory = useCallback(async (id: string, patch: Partial<SemanticMemory>) => {
    try {
      await memoryManager.update(id, patch);
      await reload();
    } catch (err) {
      console.error('[MemoryTab] edit failed:', err);
    }
  }, [reload]);

  return {
    loading,
    memories,
    episodes,
    scratchpad,
    stats,
    kbLinks,
    reload,
    saveScratchpad,
    setScratchpad,
    deleteMemory,
    editMemory,
  };
}
