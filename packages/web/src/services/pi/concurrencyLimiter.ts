/**
 * ConcurrencyLimiter — Plan 053 §3.4
 *
 * Per-employee in-flight task counter. Gates the CEO's
 * `dispatch_to_employee` and the orchestrator's parallel sub-strategies
 * on `EmployeeProfile.maxConcurrentTasks`. When the cap is reached:
 *
 *   - if the target's `canRequestScaling` is true → queue (FIFO,
 *     resolved in arrival order when a slot frees up)
 *   - if false → throw `ConcurrencyLimitError` immediately so the
 *     caller can surface a clear "员工忙" message
 *
 * ## Why a class (vs. a global counter in the orchestrator)
 *
 * The CEO's dispatch path and the orchestrator's parallel mode both
 * need to share the per-employee counter, otherwise the CEO could
 * dispatch two tasks while the orchestrator is also running two,
 * blowing past the cap silently. The limiter is a process-wide
 * singleton (default wiring) so the two paths can't drift.
 *
 * ## YAGNI ceiling
 *
 * Single-thread, FIFO, no priorities. No AbortSignal on acquire — if
 * you need to abort a queued waiter, race the acquire against a
 * cancellable promise at the call site.
 */
export interface ConcurrencyLimiterOptions {
  /** Return the employee's `maxConcurrentTasks` cap. Undefined/0 = unlimited. */
  getMaxConcurrent: (employeeId: string) => number | undefined;
  /** Whether the employee accepts queueing when the cap is reached. */
  getCanRequestScaling: (employeeId: string) => boolean | undefined;
  /** Max time a waiter will block before erroring. Default 30s. */
  maxWaitMs?: number;
  /** setTimeout for tests (default: global setTimeout). */
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
}

export class ConcurrencyLimitError extends Error {
  readonly code = 'CONCURRENCY_LIMIT_REACHED';
  constructor(public employeeId: string, public max: number, public inFlight: number) {
    super(
      `员工「${employeeId}」并发任务数已达上限（${inFlight}/${max}），且未开启 canRequestScaling`,
    );
  }
}

interface Waiter {
  employeeId: string;
  resolve: () => void;
  reject: (err: Error) => void;
}

export class ConcurrencyLimiter {
  private readonly inFlight = new Map<string, number>();
  /** Per-employee FIFO queue so release() can pop only the matching waiter. */
  private readonly queues = new Map<string, Waiter[]>();
  private readonly getMaxConcurrent: ConcurrencyLimiterOptions['getMaxConcurrent'];
  private readonly getCanRequestScaling: ConcurrencyLimiterOptions['getCanRequestScaling'];
  private readonly maxWaitMs: number;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => unknown;

  constructor(opts: ConcurrencyLimiterOptions) {
    this.getMaxConcurrent = opts.getMaxConcurrent;
    this.getCanRequestScaling = opts.getCanRequestScaling;
    this.maxWaitMs = opts.maxWaitMs ?? 30_000;
    this.setTimeoutFn = opts.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  }

  /**
   * Acquire a slot for `employeeId`. Resolves when a slot is
   * available. Throws `ConcurrencyLimitError` if the cap is reached
   * and the employee does not accept queueing, or after `maxWaitMs`
   * if still queued.
   *
   * `getMaxConcurrent` returning `undefined` means unlimited
   * (legacy behavior). `0` is a valid "feature-flagged off" cap
   * — nothing runs, and any acquire throws.
   *
   * Callers MUST pair this with `release()` (typically in a
   * `try/finally`) so the slot doesn't leak.
   */
  async acquire(employeeId: string): Promise<void> {
    const max = this.getMaxConcurrent(employeeId);
    if (max === undefined) return; // unlimited
    const current = this.inFlight.get(employeeId) ?? 0;
    if (current < max) {
      this.inFlight.set(employeeId, current + 1);
      return;
    }
    if (!this.getCanRequestScaling(employeeId)) {
      throw new ConcurrencyLimitError(employeeId, max, current);
    }
    const acquired = await this.enqueue(employeeId);
    if (!acquired) {
      throw new ConcurrencyLimitError(employeeId, max, this.inFlight.get(employeeId) ?? 0);
    }
  }

  /**
   * Release a slot. If a waiter is queued for the same employee,
   * the slot is transferred to them (counter stays the same).
   * Otherwise the counter decrements. Safe to call when no slot is
   * held (idempotent no-op for an employee at zero).
   */
  release(employeeId: string): void {
    const queue = this.queues.get(employeeId);
    if (queue && queue.length > 0) {
      // Hand the slot to the next waiter — counter unchanged.
      const next = queue.shift()!;
      if (queue.length === 0) this.queues.delete(employeeId);
      next.resolve();
      return;
    }
    const current = this.inFlight.get(employeeId) ?? 0;
    if (current <= 1) {
      this.inFlight.delete(employeeId);
      return;
    }
    this.inFlight.set(employeeId, current - 1);
  }

  /** How many tasks are currently in-flight for this employee. */
  getInFlightCount(employeeId: string): number {
    return this.inFlight.get(employeeId) ?? 0;
  }

  /** How many waiters are queued for this employee. */
  getWaiterCount(employeeId: string): number {
    return this.queues.get(employeeId)?.length ?? 0;
  }

  /** Test seam: clear all state without firing waiters. */
  _resetForTest(): void {
    for (const queue of this.queues.values()) {
      for (const w of queue) {
        w.reject(new ConcurrencyLimitError(w.employeeId, 0, 0));
      }
    }
    this.queues.clear();
    this.inFlight.clear();
  }

  // ── internals ────────────────────────────────────────────────────

  private enqueue(employeeId: string): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      let resolved = false;
      const waiter: Waiter = {
        employeeId,
        resolve: () => {
          if (resolved) return;
          resolved = true;
          // Slot was transferred by release(); counter already at max.
          resolve(true);
        },
        reject: (err) => {
          if (resolved) return;
          resolved = true;
          reject(err);
        },
      };
      const queue = this.queues.get(employeeId) ?? [];
      queue.push(waiter);
      this.queues.set(employeeId, queue);
      this.setTimeoutFn(() => {
        if (resolved) return;
        resolved = true;
        // Remove from queue.
        const q = this.queues.get(employeeId);
        if (q) {
          const idx = q.indexOf(waiter);
          if (idx !== -1) q.splice(idx, 1);
          if (q.length === 0) this.queues.delete(employeeId);
        }
        resolve(false);
      }, this.maxWaitMs);
    });
  }
}

// ── Default singleton ──────────────────────────────────────────────
//
// The default limiter reads from the Redux store. The store import
// is eager — runtime.ts already pulls it in, and making the wiring
// synchronous lets the orchestrator + ceoTools constructors receive
// a limiter without awaiting a Promise.

import { store } from '../../store';

let _default: ConcurrencyLimiter | null = null;

/**
 * Get the default singleton. Idempotent. The first call wires the
 * limiter to the production Redux store; subsequent calls return the
 * same instance. Throws if the store is unavailable (e.g. in a
 * worker / test without `_setDefaultLimiterForTest`).
 */
export function getConcurrencyLimiter(): ConcurrencyLimiter {
  if (_default) return _default;
  _default = new ConcurrencyLimiter({
    getMaxConcurrent: (id) => {
      const e = store.getState().employee.items.find((emp: { id: string }) => emp.id === id) as
        | { maxConcurrentTasks?: number }
        | undefined;
      return e?.maxConcurrentTasks;
    },
    getCanRequestScaling: (id) => {
      const e = store.getState().employee.items.find((emp: { id: string }) => emp.id === id) as
        | { canRequestScaling?: boolean }
        | undefined;
      return e?.canRequestScaling === true;
    },
  });
  return _default;
}

/** Test seam: install a custom limiter as the default singleton. */
export function _setDefaultLimiterForTest(limiter: ConcurrencyLimiter | null): void {
  _default = limiter;
}