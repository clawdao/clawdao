/**
 * Schedule computation for CronService (U2).
 *
 * v1.0.10 — added support for `llm-trigger` and `adaptive` schedules.
 * Existing `at` / `every` / `cron` semantics are unchanged.
 *
 * For the new kinds, the result is the *candidate* time at which the
 * runtime *should evaluate* the schedule; the actual fire time may be
 * sooner or later depending on the LLM evaluator's output (for
 * llm-trigger) or the adaptive duration EMA (for adaptive).
 */

import { Cron } from 'croner';
import type { CronSchedule } from './types';

// ── Cache ────────────────────────────────────────────────────────────────────

const MAX_CACHE_SIZE = 512;

interface CacheEntry {
  pattern: string;
  cron: Cron;
  tz?: string;
}

const cronCache = new Map<string, CacheEntry>();

function getCachedCron(expr: string, tz?: string): Cron {
  const key = tz ? `${expr}::${tz}` : expr;
  const hit = cronCache.get(key);
  if (hit) return hit.cron;

  const cron = new Cron(expr, { ...(tz ? { timezone: tz } : {}) });
  if (cronCache.size >= MAX_CACHE_SIZE) {
    // Evict the oldest entry (Map insertion order)
    const oldestKey = cronCache.keys().next().value;
    if (oldestKey !== undefined) cronCache.delete(oldestKey);
  }
  cronCache.set(key, { pattern: expr, cron, tz });
  return cron;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function parseTimestampMs(s: string): number {
  const ms = Date.parse(s);
  if (isNaN(ms)) throw new Error(`Invalid timestamp string: "${s}"`);
  return ms;
}

/**
 * Compute the next multiple of `periodMs` >= `nowMs`, optionally anchored
 * at `anchorMs` (defaults to `0`, i.e. Jan 1 1970 UTC which gives clean
 * multiples of wall-clock time).
 */
function nextMultiple(periodMs: number, nowMs: number, anchorMs: number = 0): number {
  if (periodMs <= 0) throw new Error(`periodMs must be positive, got ${periodMs}`);
  const elapsed = nowMs - anchorMs;
  const periods = Math.floor(elapsed / periodMs);
  const candidate = anchorMs + (periods + 1) * periodMs;
  return candidate;
}

/**
 * Compute the previous multiple of `periodMs` < `nowMs`, optionally anchored.
 */
function prevMultiple(periodMs: number, nowMs: number, anchorMs: number = 0): number {
  if (periodMs <= 0) throw new Error(`periodMs must be positive, got ${periodMs}`);
  const elapsed = nowMs - anchorMs;
  if (elapsed <= 0) return anchorMs;
  const periods = Math.ceil(elapsed / periodMs);
  const candidate = anchorMs + (periods - 1) * periodMs;
  return candidate < nowMs ? candidate : anchorMs;
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Compute the epoch-ms of the next scheduled run for `schedule`.
 *
 * Returns `undefined` when the schedule cannot produce a next time (e.g. an
 * "at" schedule in the past with no recurrence).
 *
 * For `llm-trigger` and `adaptive` schedules, this is the candidate
 * evaluation time — the runtime may resolve it earlier or later.
 */
export function computeNextRunAtMs(schedule: CronSchedule, nowMs: number): number | undefined {
  switch (schedule.kind) {
    case 'at': {
      const candidate = parseTimestampMs(schedule.at);
      return candidate >= nowMs ? candidate : undefined;
    }

    case 'every': {
      const anchor = schedule.anchorMs ?? 0;
      return nextMultiple(schedule.everyMs, nowMs, anchor);
    }

    case 'cron': {
      const cron = getCachedCron(schedule.expr, schedule.tz);
      const nextRaw = cron.nextRun();
      if (!nextRaw) return undefined;

      let nextMs = nextRaw.getTime();

      // Edge case: croner can return a time <= now when the year rolls over
      // (e.g. croner internally constructs a Date and the computed time
      // lands "now" because of how it handles the next-interval boundary).
      // Workaround: retry from "now + 1s".
      if (nextMs <= nowMs) {
        const fallback = cron.nextRun(new Date(nowMs + 1000));
        if (!fallback) return undefined;
        nextMs = fallback.getTime();
      }

      return nextMs;
    }

    case 'llm-trigger': {
      // The next evaluation candidate is `cooldownMs` from now (if there's
      // a last run) or `initialIntervalMs` from now (first run).  Without
      // job state, the conservative default is `initialIntervalMs`.
      return nowMs + schedule.initialIntervalMs;
    }

    case 'adaptive': {
      // Use the configured base interval as the candidate; the actual
      // interval is computed at runtime using the EMA of past durations.
      return nowMs + schedule.baseIntervalMs;
    }
  }
}

/**
 * Compute the epoch-ms of the *previous* scheduled run for `schedule`.
 *
 * This is useful for catch-up logic (e.g. "did I miss a run while offline?").
 * Returns `undefined` when no prior run can be determined.
 */
export function computePreviousRunAtMs(schedule: CronSchedule, nowMs: number): number | undefined {
  switch (schedule.kind) {
    case 'at': {
      const candidate = parseTimestampMs(schedule.at);
      return candidate < nowMs ? candidate : undefined;
    }

    case 'every': {
      const anchor = schedule.anchorMs ?? 0;
      return prevMultiple(schedule.everyMs, nowMs, anchor);
    }

    case 'cron': {
      const cron = getCachedCron(schedule.expr, schedule.tz);
      // croner does not expose a "previous" method, so we compute the
      // previous occurrence by finding the next from ~2 periods ago.
      const twoPeriodsAgo = new Date(nowMs - 365 * 24 * 60 * 60 * 1000); // ~1 year
      let prev: Date | null = null;
      let cur = cron.nextRun(twoPeriodsAgo);
      while (cur && cur.getTime() < nowMs) {
        prev = cur;
        cur = cron.nextRun(new Date(cur.getTime() + 1000));
      }
      return prev ? prev.getTime() : undefined;
    }

    case 'llm-trigger':
    case 'adaptive': {
      // These schedules are evaluated continuously; no meaningful
      // "previous" time without job state.  Return undefined.
      return undefined;
    }
  }
}

/**
 * Clamp a value into [lo, hi].
 */
export function clamp(value: number, lo: number, hi: number): number {
  if (value < lo) return lo;
  if (value > hi) return hi;
  return value;
}
