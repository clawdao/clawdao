/**
 * services/memory/storage/kblink.ts — memory_kb_links CRUD.
 *
 * Includes the batched `listForMemories` variant (review fix #12) which
 * replaces the MemoryTab's N+1 IPC loop with a single round-trip.
 */

import { invoke } from '../../tauri';
import type { MemoryKBLink } from '../types';
import { fromKbLinkRecord, toKbLinkRecord } from './converters';
import type { MemoryKbLinkRecord } from './wire';

export const kbLinkOps = {
  async upsert(link: MemoryKBLink): Promise<void> {
    await invoke('mklink_upsert', { link: toKbLinkRecord(link) });
  },

  async listForMemory(memoryId: string): Promise<MemoryKBLink[]> {
    const records = await invoke<MemoryKbLinkRecord[]>('mklink_list_for_memory', { memoryId });
    return records.map(fromKbLinkRecord);
  },

  /**
   * Review fix #12: batched variant. Caller passes an array of memory IDs,
   * receives a `{ memoryId: links[] }` grouped map. Returns `{}` immediately
   * for empty input to avoid an IPC round-trip.
   */
  async listForMemories(memoryIds: string[]): Promise<Record<string, MemoryKBLink[]>> {
    if (memoryIds.length === 0) return {};
    const records = await invoke<MemoryKbLinkRecord[]>('mklink_list_for_memories', { memoryIds });
    const grouped: Record<string, MemoryKBLink[]> = {};
    for (const r of records) {
      const link = fromKbLinkRecord(r);
      const bucket = grouped[link.memoryId] ?? (grouped[link.memoryId] = []);
      bucket.push(link);
    }
    return grouped;
  },

  async listForKb(kbId: string): Promise<MemoryKBLink[]> {
    const records = await invoke<MemoryKbLinkRecord[]>('mklink_list_for_kb', { kbId });
    return records.map(fromKbLinkRecord);
  },

  async deleteForMemory(memoryId: string): Promise<void> {
    await invoke('mklink_delete_for_memory', { memoryId });
  },
};
