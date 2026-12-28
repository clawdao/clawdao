/**
 * CronService — background job scheduler (U3).
 *
 * Polls SQLite via the `CronStore` for due cron jobs at a configurable
 * interval (default 5 s).  Due jobs are executed through the employee
 * dispatcher and their state is persisted after each run.
 *
 * Usage:
 * ```ts
 * const svc = new CronService({
 *   store: tauriCronStore,
 *   dispatcher: createPiEmployeeDispatcher(),
 * });
 * await svc.start();
 *
 * // Later
 * svc.stop();
 * ```
 *
 * Lifecycle:
 *   - `start()` — begins polling; performs an immediate first tick.
 *   - `stop()`  — clears the interval timer.
 *   - The class is *not* restartable after `stop()` — a new instance
 *     (or a new `start()`) is expected in practice.
 */

import type { CronJob } from './types';
import type { CronServiceDeps } from './service/state';
import { processDueJob } from './service/ops';

export class CronService {
  private deps: CronServiceDeps & { tickMs: number };
  private timerId: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(deps: CronServiceDeps) {
    this.deps = {
      store: deps.store,
      dispatcher: deps.dispatcher,
      tickMs: deps.tickMs ?? 5_000,
    };
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  /**
   * Start the background polling loop.
   *
   * Performs an immediate first tick, then polls at the configured
   * `tickMs` interval.  Safe to call multiple times — subsequent calls
   * are no-ops while the service is already running.
   */
  async start(): Promise<void> {
    if (this.timerId) return;
    this.running = true;
    console.log('[CronService] Started (tickMs=%d)', this.deps.tickMs);

    // Immediate first tick
    await this.tick().catch((err) =>
      console.error('[CronService] Initial tick failed:', err),
    );

    // Periodic ticks
    this.timerId = setInterval(() => {
      this.tick().catch((err) =>
        console.error('[CronService] Tick failed:', err),
      );
    }, this.deps.tickMs);
  }

  /**
   * Stop the background polling loop.
   *
   * Safe to call when the service is not running.
   */
  stop(): void {
    this.running = false;
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    console.log('[CronService] Stopped');
  }

  // ── Query / mutate jobs ────────────────────────────────────────────────────

  /** Return all cron jobs in the store. */
  async list(): Promise<CronJob[]> {
    return this.deps.store.list();
  }

  /**
   * Create a new cron job.
   *
   * The store assigns `id`, `createdAt`, `updatedAt`, and initial
   * `state` values.
   */
  async add(
    job: Omit<CronJob, 'id' | 'createdAt' | 'updatedAt' | 'state'>,
  ): Promise<CronJob> {
    return this.deps.store.create(job);
  }

  /**
   * Update an existing cron job with a partial patch.
   *
   * Performs a shallow merge at the top level and a nested merge on
   * the `state` sub-object.  Throws if `id` does not exist.
   */
  async update(id: string, patch: Partial<CronJob>): Promise<void> {
    const existing = await this.deps.store.get(id);
    if (!existing) throw new Error(`CronJob not found: ${id}`);
    const merged: CronJob = {
      ...existing,
      ...patch,
      state: { ...existing.state, ...patch.state },
    };
    await this.deps.store.update(merged);
  }

  /** Remove a cron job by id. */
  async remove(id: string): Promise<void> {
    await this.deps.store.remove(id);
  }

  // ── Private ────────────────────────────────────────────────────────────────

  /**
   * Single tick: query due jobs and process each one concurrently.
   *
   * Individual job errors are caught and logged so that a single
   * misbehaving job does not prevent other due jobs from executing.
   */
  private async tick(): Promise<void> {
    if (!this.running) return;

    const now = Date.now();
    let dueJobs: CronJob[];

    try {
      dueJobs = await this.deps.store.listDue(now);
    } catch (err) {
      console.error('[CronService] Failed to query due jobs:', err);
      return;
    }

    if (dueJobs.length === 0) return;

    console.log('[CronService] Tick: %d due job(s)', dueJobs.length);

    await Promise.all(
      dueJobs.map((job) =>
        processDueJob(this.deps, job).catch((err) =>
          console.error('[CronService] Job "%s" errored:', job.name, err),
        ),
      ),
    );
  }
}
