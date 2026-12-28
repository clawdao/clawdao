/**
 * services/memory/utils/ttl.ts — priority-to-expiry conversion.
 *
 * Single source for how priorities map to absolute expiry timestamps. Used
 * by manager.add (write path) and retention.promotePriority (priority change).
 * Lives in utils/ instead of manager.ts so retention.ts can call it without
 * importing manager — avoids a cycle when retention is loaded during
 * consolidation.
 */

import { PRIORITY_TTL_DAYS, type MemoryPriority } from '../types';

export function computeExpiresAt(priority: MemoryPriority, nowIso: string): string | null {
  const days = PRIORITY_TTL_DAYS[priority];
  if (days == null) return null;
  const now = new Date(nowIso).getTime();
  if (!Number.isFinite(now)) return null;
  return new Date(now + days * 86_400_000).toISOString();
}
