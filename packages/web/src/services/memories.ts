/**
 * services/memories — Sub-Plan E (U6)
 *
 * Long-term memory service for the renderer. Replaces
 * `services/memory/store.ts` (renamed for naming consistency
 * with the rest of the clawdao shared-products layer — see
 * `services/storage.ts`).
 *
 * ## Migration status
 * - **Phase 2.13-E (this PR)**: the file is content-identical
 *   to the old `memory/store.ts`; the only change is the
 *   filename + the deprecation comment. Storage is still
 *   IndexedDB via `localStore`.
 * - **Phase 4 (future)**: storage will move to a per-session
 *   JSONL file under `~/.clawdao/memories/<scope>.jsonl`, with
 *   the same shape the CEO and Employee Pi sessions can read
 *   directly. Until then, this module is unchanged.
 *
 * ## Deprecation policy
 * The old import path `services/memory/store` and the
 * re-export `services/memory/memory` continue to work (see
 * `memory/store.ts` and `memory/memory.ts` for the shims).
 * New code should import directly from this module.
 */

import { localStore } from './store';
import type {
  SemanticMemory,
  Episode,
  Scratchpad,
  MemoryStats,
  MemoryType,
  MemoryPriority,
} from './memory/types';

const MEMORIES_KEY = 'semantic_memories';
const EPISODES_KEY = 'episodes';
const SCRATCHPAD_KEY = 'scratchpad';

class MemoryStore {
  private memories: SemanticMemory[] = [];
  private episodes: Episode[] = [];
  private scratchpad: Scratchpad | null = null;
  private initialized = false;

  /**
   * 初始化记忆存储
   */
  async init(): Promise<void> {
    if (this.initialized) return;

    try {
      // 加载记忆
      const memories = await localStore.getItem<SemanticMemory[]>(MEMORIES_KEY);
      this.memories = memories || [];

      // 加载情节记忆
      const episodes = await localStore.getItem<Episode[]>(EPISODES_KEY);
      this.episodes = episodes || [];

      // 加载草稿本
      const scratchpad = await localStore.getItem<Scratchpad>(SCRATCHPAD_KEY);
      this.scratchpad = scratchpad;

      this.initialized = true;
      console.log('[MemoryStore] Initialized with', this.memories.length, 'memories,', this.episodes.length, 'episodes');
    } catch (error) {
      console.error('[MemoryStore] Failed to initialize:', error);
      this.memories = [];
      this.episodes = [];
      this.scratchpad = null;
      this.initialized = true;
    }
  }

  /**
   * 保存记忆列表
   */
  private async saveMemories(): Promise<void> {
    await localStore.setItem(MEMORIES_KEY, this.memories);
  }

  /**
   * 保存情节记忆
   */
  private async saveEpisodes(): Promise<void> {
    await localStore.setItem(EPISODES_KEY, this.episodes);
  }

  // ========== 语义记忆 ==========

  /**
   * 添加记忆
   */
  async addMemory(memory: Omit<SemanticMemory, 'id' | 'createdAt' | 'updatedAt' | 'accessCount'>): Promise<SemanticMemory> {
    const now = new Date().toISOString();
    const newMemory: SemanticMemory = {
      ...memory,
      id: `mem-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      createdAt: now,
      updatedAt: now,
      accessCount: 0,
    };

    this.memories.push(newMemory);
    await this.saveMemories();
    return newMemory;
  }

  /**
   * 获取所有记忆
   */
  getAllMemories(): SemanticMemory[] {
    return this.memories;
  }

  /**
   * 获取记忆按类型
   */
  getMemoriesByType(type: MemoryType): SemanticMemory[] {
    return this.memories.filter((m) => m.type === type);
  }

  /**
   * 获取记忆按优先级
   */
  getMemoriesByPriority(priority: MemoryPriority): SemanticMemory[] {
    return this.memories.filter((m) => m.priority === priority);
  }

  /**
   * 更新记忆
   */
  async updateMemory(id: string, updates: Partial<SemanticMemory>): Promise<SemanticMemory | undefined> {
    const index = this.memories.findIndex((m) => m.id === id);
    if (index === -1) return undefined;

    this.memories[index] = {
      ...this.memories[index],
      ...updates,
      updatedAt: new Date().toISOString(),
    };

    await this.saveMemories();
    return this.memories[index];
  }

  /**
   * 删除记忆
   */
  async deleteMemory(id: string): Promise<boolean> {
    const index = this.memories.findIndex((m) => m.id === id);
    if (index === -1) return false;

    this.memories.splice(index, 1);
    await this.saveMemories();
    return true;
  }

  /**
   * 搜索记忆
   */
  searchMemories(query: string): SemanticMemory[] {
    const lowerQuery = query.toLowerCase();
    return this.memories.filter(
      (m) =>
        m.content.toLowerCase().includes(lowerQuery) ||
        m.subject?.toLowerCase().includes(lowerQuery) ||
        m.tags.some((t) => t.toLowerCase().includes(lowerQuery))
    );
  }

  // ========== 情节记忆 ==========

  /**
   * 添加情节记忆
   */
  async addEpisode(episode: Omit<Episode, 'id' | 'accessCount'>): Promise<Episode> {
    const newEpisode: Episode = {
      ...episode,
      id: `ep-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      accessCount: 0,
    };

    this.episodes.push(newEpisode);
    await this.saveEpisodes();
    return newEpisode;
  }

  /**
   * 获取所有情节记忆
   */
  getAllEpisodes(): Episode[] {
    return this.episodes;
  }

  /**
   * 获取情节记忆按会话
   */
  getEpisodesBySession(sessionId: string): Episode[] {
    return this.episodes.filter((e) => e.sessionId === sessionId);
  }

  /**
   * 删除情节记忆
   */
  async deleteEpisode(id: string): Promise<boolean> {
    const index = this.episodes.findIndex((e) => e.id === id);
    if (index === -1) return false;

    this.episodes.splice(index, 1);
    await this.saveEpisodes();
    return true;
  }

  // ========== 草稿本 ==========

  /**
   * 获取草稿本
   */
  getScratchpad(): Scratchpad | null {
    return this.scratchpad;
  }

  /**
   * 更新草稿本
   */
  async updateScratchpad(updates: Partial<Scratchpad>): Promise<Scratchpad> {
    const now = new Date().toISOString();
    this.scratchpad = {
      ...this.scratchpad,
      id: this.scratchpad?.id || `scratch-${Date.now()}`,
      content: updates.content ?? this.scratchpad?.content ?? '',
      activeProjects: updates.activeProjects ?? this.scratchpad?.activeProjects ?? [],
      currentFocus: updates.currentFocus ?? this.scratchpad?.currentFocus ?? '',
      openQuestions: updates.openQuestions ?? this.scratchpad?.openQuestions ?? [],
      nextSteps: updates.nextSteps ?? this.scratchpad?.nextSteps ?? [],
      updatedAt: now,
    };

    await localStore.setItem(SCRATCHPAD_KEY, this.scratchpad);
    return this.scratchpad;
  }

  // ========== 统计 ==========

  /**
   * 获取记忆统计
   */
  getStats(): MemoryStats {
    const byType: Record<MemoryType, number> = {
      fact: 0,
      preference: 0,
      skill: 0,
      context: 0,
      rule: 0,
      error: 0,
      experience: 0,
      persona: 0,
      org: 0,
      session_meta: 0,
    };

    const byPriority: Record<MemoryPriority, number> = {
      transient: 0,
      short_term: 0,
      long_term: 0,
      permanent: 0,
    };

    for (const memory of this.memories) {
      byType[memory.type]++;
      byPriority[memory.priority]++;
    }

    return {
      totalMemories: this.memories.length,
      totalEpisodes: this.episodes.length,
      byType,
      byPriority,
    };
  }

  /**
   * 清空所有记忆
   */
  async clearAll(): Promise<void> {
    this.memories = [];
    this.episodes = [];
    this.scratchpad = null;

    await localStore.setItem(MEMORIES_KEY, []);
    await localStore.setItem(EPISODES_KEY, []);
    await localStore.setItem(SCRATCHPAD_KEY, null);
  }
}

// 单例
export const memoryStore = new MemoryStore();
