/**
 * services/memory/consolidator/queue.ts — shared promotion proposal queue.
 *
 * The daily consolidator (`consolidate.ts`) stages promotion candidates here
 * after each run; the promotion runner (`promotion.ts`) drains them when the
 * user clicks "promote all". Kept in its own module so both depend on a
 * single source of truth.
 *
 * Note: still in-memory (review #10 lives here — persistence is a future
 * follow-up). The split makes that future persistence change one-file local.
 */

import type { PromotionProposal } from './types';

let pendingPromotions: PromotionProposal[] = [];

export function getPendingPromotions(): PromotionProposal[] {
  return [...pendingPromotions];
}

export function clearPendingPromotions(): void {
  pendingPromotions = [];
}

/** Replace the entire queue. Used by the consolidator after each run. */
export function replacePendingPromotions(next: PromotionProposal[]): void {
  pendingPromotions = next;
}

/** Snapshot the queue and atomically clear it. Used by promotePending. */
export function drainPendingPromotions(): PromotionProposal[] {
  const snapshot = [...pendingPromotions];
  pendingPromotions = [];
  return snapshot;
}

export function pendingPromotionCount(): number {
  return pendingPromotions.length;
}
