/**
 * services/memory/storage/index.ts — public façade.
 *
 * Aggregates the per-facet ops into the singleton `memoryStorage` that the
 * rest of the renderer imports. The facade is intentionally identical in
 * shape to the pre-split storage.ts, so callers don't need to update import
 * paths.
 *
 * Review fix #23 split — was a 441-line monolith; now ~30 lines plus 6 focused
 * sibling files.
 */

import { memoryOps } from './memory';
import { episodeOps } from './episode';
import { scratchpadOps } from './scratchpad';
import { kbLinkOps } from './kblink';
import { extractionOps } from './extraction';
import { dreamOps } from './dreamOps';

export const memoryStorage = {
  // memories_v2
  upsert: memoryOps.upsert,
  get: memoryOps.get,
  listAll: memoryOps.listAll,
  listByScope: memoryOps.listByScope,
  findBySubjectPredicate: memoryOps.findBySubjectPredicate,
  ftsSearch: memoryOps.ftsSearch,
  incrementAccess: memoryOps.incrementAccess,
  delete: memoryOps.delete,
  deleteExpired: memoryOps.deleteExpired,
  clearAll: memoryOps.clearAll,

  // episodes_v2
  upsertEpisode: episodeOps.upsert,
  listAllEpisodes: episodeOps.listAll,
  listEpisodesBySession: episodeOps.listBySession,
  deleteEpisode: episodeOps.delete,

  // scratchpad_v2
  upsertScratchpad: scratchpadOps.upsert,
  getScratchpad: scratchpadOps.get,

  // memory_kb_links
  upsertKbLink: kbLinkOps.upsert,
  listKbLinksForMemory: kbLinkOps.listForMemory,
  listKbLinksForMemories: kbLinkOps.listForMemories,
  listKbLinksForKb: kbLinkOps.listForKb,
  deleteKbLinksForMemory: kbLinkOps.deleteForMemory,

  // extraction_queue
  enqueueExtraction: extractionOps.enqueue,
  listPendingExtractions: extractionOps.listPending,
  setExtractionStatus: extractionOps.setStatus,

  // dreaming（v1.0.28：memory_recall_events + dream_runs）
  recordRecallEvent: dreamOps.recordRecallEvent,
  recallStats: dreamOps.recallStats,
  insertDreamRun: dreamOps.insertDreamRun,
  updateDreamRun: dreamOps.updateDreamRun,
  latestDreamRun: dreamOps.latestDreamRun,
  getDreamRun: dreamOps.getDreamRun,
  latestExecutedDreamRun: dreamOps.latestExecutedDreamRun,
};

export type MemoryStorage = typeof memoryStorage;

// Re-export wire helpers + types so test scaffolding can construct fakes
// without reaching into the storage subtree manually.
export {
  parseJsonArray,
  stringifyJsonArray,
} from './wire';
export type {
  MemoryV2Record,
  EpisodeRecord,
  ScratchpadRecord,
  MemoryKbLinkRecord,
  ExtractionQueueRecord,
  RecallStatRecord,
  DreamRunRecord,
} from './wire';
export {
  fromMemoryRecord,
  toMemoryRecord,
  fromEpisodeRecord,
  toEpisodeRecord,
  fromScratchpadRecord,
  toScratchpadRecord,
  fromKbLinkRecord,
  toKbLinkRecord,
  GLOBAL_SCOPE_OWNER_SENTINEL,
} from './converters';
