/**
 * services/memory/consolidator/types.ts — shared report shapes.
 *
 * Extracted so consolidate / promotion / workspace-refresh can all reference
 * the same types without cyclic imports.
 */

export interface ConsolidationReport {
  ranAt: string;
  totalMemories: number;
  deletions: number;
  merges: number;
  promotionsFound: number;
  expiredEvicted: number;
  notes?: string;
  errors: string[];
}

export interface PromotionProposal {
  memoryId: string;
  kbTitle: string;
  kbSummary: string;
}

export interface PromotionReport {
  total: number;
  succeeded: number;
  failed: number;
  errors: string[];
  /** Where promoted docs land. Defaults to 'promoted-memories'. */
  targetKbId: string;
}
