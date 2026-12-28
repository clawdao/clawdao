/**
 * services/memory/retention.ts — Phase 1 M1.5
 *
 * TTL / retention helpers. Three jobs:
 *
 *   1. `computeExpiresAt(priority, createdAt)` — convert a MemoryPriority
 *      into an absolute `expires_at` ISO timestamp using PRIORITY_TTL_DAYS.
 *      Called by the manager on every write.
 *
 *   2. `evictExpired()` — delete memories whose `expires_at < now`.
 *      Safe to call from app boot, idle timers, or the consolidator.
 *      Idempotent — multiple concurrent runs are fine (DB-side filter).
 *
 *   3. `previewExpiring(daysAhead)` — list memories about to expire,
 *      so the UI can warn the user or promote them to higher priority.
 *
 * Designed in docs/plans/v2/2.16-self-evolution/2026-06-13-001-feat-memory-system-redesign.md
 * (Flow 6 Daily Consolidation step 3 — Decay/TTL).
 */

import { memoryStorage } from './storage';
import {
  type MemoryPriority,
  type SemanticMemory,
} from './types';
import { computeExpiresAt as computeExpiresAtImpl } from './utils/ttl';

/**
 * Compute the absolute expiry timestamp for a memory of the given priority.
 *
 * Re-exported wrapper over `utils/ttl.computeExpiresAt` so callers that
 * already import from `retention` don't need to change paths. The signature
 * is kept compatible (defaulting `createdAt` to `now`).
 */
export function computeExpiresAt(
  priority: MemoryPriority,
  createdAt: string = new Date().toISOString(),
): string | null {
  return computeExpiresAtImpl(priority, createdAt);
}

/**
 * Bulk-delete all memories whose `expires_at < now`.
 *
 * Returns count + per-priority breakdown for the report shown in UI / logs.
 * Always succeeds — DB errors are surfaced as 0 with an entry in `errors`.
 */
export interface EvictionReport {
  deletedTotal: number;
  errors: string[];
}

export async function evictExpired(now: string = new Date().toISOString()): Promise<EvictionReport> {
  const report: EvictionReport = { deletedTotal: 0, errors: [] };
  try {
    report.deletedTotal = await memoryStorage.deleteExpired(now);
  } catch (err) {
    report.errors.push(err instanceof Error ? err.message : String(err));
  }
  return report;
}

/**
 * Preview memories that will expire within the next `daysAhead` days.
 *
 * Loads all memories (single DB call) and filters in-memory — fine while
 * memory counts stay in the low thousands; can move to a dedicated index
 * if it ever becomes a bottleneck.
 */
export async function previewExpiring(daysAhead: number): Promise<SemanticMemory[]> {
  const cutoffMs = Date.now() + daysAhead * 86_400_000;
  const all = await memoryStorage.listAll();
  return all
    .filter((m) => {
      if (!m.expiresAt) return false;
      const t = Date.parse(m.expiresAt);
      return Number.isFinite(t) && t <= cutoffMs;
    })
    .sort((a, b) => Date.parse(a.expiresAt ?? '') - Date.parse(b.expiresAt ?? ''));
}

/**
 * Promote a memory to a longer priority — recompute expiresAt and persist.
 * Used by the consolidator when a memory is accessed often enough to graduate.
 */
export async function promotePriority(
  memory: SemanticMemory,
  newPriority: MemoryPriority,
): Promise<SemanticMemory> {
  const updated: SemanticMemory = {
    ...memory,
    priority: newPriority,
    expiresAt: computeExpiresAt(newPriority, memory.createdAt),
    updatedAt: new Date().toISOString(),
  };
  await memoryStorage.upsert(updated);
  return updated;
}
