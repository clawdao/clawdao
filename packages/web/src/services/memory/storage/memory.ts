/**
 * services/memory/storage/memory.ts — memories_v2 CRUD.
 *
 * Thin Tauri-invoke wrappers around the `memv2_*` commands. Speaks domain
 * SemanticMemory in/out; record conversion lives in converters.ts.
 */

import { invoke } from '../../tauri';
import type { SemanticMemory, MemoryScope } from '../types';
import { fromMemoryRecord, toMemoryRecord } from './converters';
import type { MemoryV2Record } from './wire';

export const memoryOps = {
  async upsert(memory: SemanticMemory): Promise<void> {
    await invoke('memv2_upsert', { memory: toMemoryRecord(memory) });
  },

  async get(id: string): Promise<SemanticMemory | null> {
    const record = await invoke<MemoryV2Record | null>('memv2_get', { id });
    return record ? fromMemoryRecord(record) : null;
  },

  async listAll(): Promise<SemanticMemory[]> {
    const records = await invoke<MemoryV2Record[]>('memv2_list_all');
    return records.map(fromMemoryRecord);
  },

  /**
   * List memories matching the given scope.
   *   - `scope='global'` ignores `scopeOwner`.
   *   - Otherwise `scopeOwner` is required and matched exactly.
   * Filters out superseded entries automatically.
   */
  async listByScope(scope: MemoryScope, scopeOwner: string | null): Promise<SemanticMemory[]> {
    const records = await invoke<MemoryV2Record[]>('memv2_list_by_scope', {
      scope,
      scopeOwner,
    });
    return records.map(fromMemoryRecord);
  },

  /**
   * Exact subject+predicate match, used by write-time dedup.
   * Returns 0..N matching memories within the same scope.
   */
  async findBySubjectPredicate(
    subject: string,
    predicate: string,
    scope: MemoryScope,
    scopeOwner: string | null,
  ): Promise<SemanticMemory[]> {
    const records = await invoke<MemoryV2Record[]>('memv2_find_by_subject_predicate', {
      subject,
      predicate,
      scope,
      scopeOwner,
    });
    return records.map(fromMemoryRecord);
  },

  /**
   * Full-text search across content/subject/tags. FTS5 with LIKE fallback
   * (FTS5 in SQLite unicode61 splits Latin words well but is weaker on CJK,
   *  so the Rust side automatically falls back when FTS returns 0 hits).
   */
  async ftsSearch(query: string, limit: number = 20): Promise<SemanticMemory[]> {
    if (!query.trim()) return [];
    const records = await invoke<MemoryV2Record[]>('memv2_fts_search', {
      query: query.trim(),
      limit,
    });
    return records.map(fromMemoryRecord);
  },

  /** Atomically increment access_count + bump last_accessed_at. */
  async incrementAccess(id: string, now: string = new Date().toISOString()): Promise<void> {
    await invoke('memv2_increment_access', { id, now });
  },

  async delete(id: string): Promise<void> {
    await invoke('memv2_delete', { id });
  },

  /** Delete all memories whose `expires_at < now`. Returns count deleted. */
  async deleteExpired(now: string = new Date().toISOString()): Promise<number> {
    return invoke<number>('memv2_delete_expired', { now });
  },

  async clearAll(): Promise<void> {
    await invoke('memv2_clear_all');
  },
};
