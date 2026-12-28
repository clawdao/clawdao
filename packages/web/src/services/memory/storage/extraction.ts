/**
 * services/memory/storage/extraction.ts — extraction_queue CRUD.
 *
 * Tiny queue surface used by sessionHooks.onSessionEnd to record that a
 * session is ready for LLM extraction. The actual consumer is currently
 * the daily consolidator (P0 #1 sweep handler emits via the bus when ready);
 * direct queue draining is planned for the promotion-queue work (P1 #10).
 */

import { invoke } from '../../tauri';
import type { ExtractionQueueRecord } from './wire';

export const extractionOps = {
  async enqueue(sessionId: string, turnCount: number, now: string = new Date().toISOString()): Promise<void> {
    await invoke('extraction_enqueue', { sessionId, turnCount, now });
  },

  async listPending(limit: number = 10): Promise<ExtractionQueueRecord[]> {
    return invoke<ExtractionQueueRecord[]>('extraction_list_pending', { limit });
  },

  async setStatus(id: number, status: 'pending' | 'processing' | 'done' | 'failed'): Promise<void> {
    await invoke('extraction_set_status', { id, status });
  },
};

export type { ExtractionQueueRecord } from './wire';
