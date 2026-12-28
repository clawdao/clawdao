/**
 * CronServiceState and dependency interface for the CronService runtime (U3).
 *
 * Internal state tracking for the background timer and the typed dependency
 * bag injected into the CronService constructor.
 */

import type { CronStore } from '../store';
import type { EmployeeDispatcherLike } from '../../piRuntimeManager';

// ── Dependency injection ────────────────────────────────────────────────────

export interface CronServiceDeps {
  /** Persistence store for CronJobs (backed by SQLite via Tauri invoke). */
  store: CronStore;

  /**
   * Employee dispatcher used to execute cron job payloads.
   * In production this is backed by `createPiEmployeeDispatcher()`
   * which routes tasks through the Pi adapter.
   */
  dispatcher: EmployeeDispatcherLike;

  /**
   * Polling interval in milliseconds.  Defaults to 5 000 (5 s).
   * The first tick fires immediately on `start()`; subsequent ticks
   * are spaced by this interval.
   */
  tickMs?: number;
}

// ── Timer state ─────────────────────────────────────────────────────────────

export interface CronServiceState {
  timerId: ReturnType<typeof setInterval> | null;
  running: boolean;
}

// Vite/esbuild returns empty content when a .ts file is 100% types, breaking
// ESM imports downstream. This runtime marker keeps the file as a valid
// ES module — same workaround as services/llm/types.ts.
export const __TYPES_MODULE_MARKER = true;
