/**
 * services/memory/consolidator — public façade.
 *
 * Re-exports the three Phase 5 jobs (M5.1 consolidate, M5.2 promote,
 * M5.3 workspace-refresh) plus the shared promotion queue helpers. The
 * façade preserves the prior single-file `./consolidator` import path —
 * callers don't need to update import statements.
 *
 * Review fix #23 split — was a 411-line monolith.
 */

export { runDailyConsolidation } from './consolidate';
export { promoteMemory, promotePending } from './promotion';
export { refreshWorkspaceMemoryMd } from './workspace-refresh';
export {
  getPendingPromotions,
  clearPendingPromotions,
} from './queue';
export type {
  ConsolidationReport,
  PromotionProposal,
  PromotionReport,
} from './types';
