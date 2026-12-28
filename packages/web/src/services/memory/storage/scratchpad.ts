/**
 * services/memory/storage/scratchpad.ts — scratchpad_v2 CRUD.
 *
 * Note the GLOBAL sentinel handling in `get` (review fix #18) — the storage
 * layer always sends a non-NULL scope_owner for global rows so the SQLite
 * UNIQUE(scope, scope_owner) constraint actually dedupes.
 */

import { invoke } from '../../tauri';
import type { Scratchpad, MemoryScope } from '../types';
import {
  fromScratchpadRecord,
  toScratchpadRecord,
  GLOBAL_SCOPE_OWNER_SENTINEL,
} from './converters';
import type { ScratchpadRecord } from './wire';

export const scratchpadOps = {
  async upsert(scratchpad: Scratchpad): Promise<void> {
    await invoke('scratchpad_upsert', { scratchpad: toScratchpadRecord(scratchpad) });
  },

  async get(scope: MemoryScope, scopeOwner: string | null): Promise<Scratchpad | null> {
    // Review fix #18: serialize the global-sentinel on the way down so a
    // round-trip read sees the same row that was written. See the comment
    // on `GLOBAL_SCOPE_OWNER_SENTINEL`.
    const ownerForQuery = scope === 'global' ? GLOBAL_SCOPE_OWNER_SENTINEL : scopeOwner;
    const record = await invoke<ScratchpadRecord | null>('scratchpad_get', {
      scope,
      scopeOwner: ownerForQuery,
    });
    return record ? fromScratchpadRecord(record) : null;
  },
};
