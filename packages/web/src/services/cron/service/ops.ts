/**
 * Internal operations for the CronService runtime (U3).
 *
 * v1.0.10 — added support for `llm-trigger` and `adaptive` schedules:
 *  - processDueJob now dispatches by `schedule.kind`:
 *    - 'at' / 'every' / 'cron' → fixed schedule path (unchanged)
 *    - 'llm-trigger'            → evaluate via LlmTriggerEvaluator; respect threshold
 *    - 'adaptive'                → compute next interval from EMA of past durations
 *  - state.currentIntervalMs / state.averageDurationMs / state.lastScore /
 *    state.lastReasoning are persisted for adaptive and llm-trigger jobs.
 */

import type { CronServiceDeps } from './state';
import type { CronJob } from '../types';
import { computeNextRunAtMs, clamp } from '../schedule';
import { deterministicStagger } from '../stagger';
import { store } from '../../../store';
import { addCeoMessage } from '../../../store/slices/ceoChat.slice';
import {
  HeuristicLlmTriggerEvaluator,
  type LlmTriggerEvaluator,
} from '../llmTriggerEvaluator';

// ── Constants ───────────────────────────────────────────────────────────────

/**
 * Default stagger window applied to every due job to spread load
 * across the tick boundary.  Each job's actual delay is
 * `deterministicStagger(DEFAULT_STAGGER_MS, job.id)` so jobs with the
 * same ID always get the same offset.
 */
const DEFAULT_STAGGER_MS = 2_000;

// ── Helpers ─────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Send a human-readable message to the CEO Chat via the Redux store.
 * Swallows errors to avoid crashing the tick when the store is not yet
 * initialised (e.g. during early boot or in test environments).
 */
function report(msg: string): void {
  try {
    store.dispatch(addCeoMessage(msg));
  } catch {
    /* store not ready — silently drop */
  }
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Process a single due cron job end-to-end.
 *
 *  1. Apply a deterministic stagger delay (spread load across the tick).
 *  2. For llm-trigger / adaptive jobs, consult the runtime helpers
 *     (LlmTriggerEvaluator / EMA) and *maybe* skip the run.
 *  3. Execute `job.payload` via the employee dispatcher.
 *  4. Compute the next scheduled run time.
 *  5. If execution failed: increment consecutive-errors counter.
 *     When `consecutiveErrors > 3` the job is auto-disabled and the
 *     CEO is notified.
 *  6. Persist the updated `CronJob` through the store.
 *  7. Report the outcome (success / failure / disable) to CEO Chat.
 *
 * Errors during persistence or reporting are logged but never re-thrown
 * so that a single flaky job does not take down the entire tick.
 */
export async function processDueJob(
  deps: CronServiceDeps,
  job: CronJob,
  evaluator: LlmTriggerEvaluator = new HeuristicLlmTriggerEvaluator(),
): Promise<void> {
  // 1. Stagger — deterministic offset per job-id prevents thundering herd
  const delay = deterministicStagger(DEFAULT_STAGGER_MS, job.id);
  if (delay > 0) {
    await sleep(delay);
  }

  const startedAt = Date.now();

  // 2. For llm-trigger: ask the evaluator *before* running
  if (job.schedule.kind === 'llm-trigger') {
    const decision = await evaluator.evaluate({
      lastResult: '',
      lastError: job.state.lastError,
      promptTemplate: job.schedule.promptTemplate,
      threshold: job.schedule.threshold,
      jobName: job.name,
      consecutiveErrors: job.state.consecutiveErrors ?? 0,
      runCount: job.state.runCount ?? 0,
    });
    if (decision.score >= job.schedule.threshold) {
      // Skip the run; reschedule after maxIntervalMs
      const nextRunAtMs = startedAt + job.schedule.maxIntervalMs;
      await deps.store.update({
        ...job,
        state: {
          ...job.state,
          lastRunAtMs: startedAt,
          lastRunStatus: 'skipped',
          lastScore: decision.score,
          lastReasoning: decision.reasoning,
          runCount: (job.state.runCount ?? 0) + 1,
          nextRunAtMs,
          runningAtMs: undefined,
        },
      });
      report(`⏭️  **${job.name}** skipped (score ${decision.score.toFixed(2)} ≥ ${job.schedule.threshold})`);
      return;
    }
    // Otherwise proceed to run
  }

  // 3. Execute via the employee dispatcher
  let result;
  try {
    // v1.0.25-pi — pass a fresh AbortSignal. The cron service has no
    // UI-side cancel button, so the controller never aborts in practice;
    // the dispatcher contract just requires the parameter to be present.
    const cronAbort = new AbortController();
    result = await deps.dispatcher.dispatch(job.assigneeId, job.payload, cronAbort.signal);
  } catch (err) {
    // Dispatcher threw (network error, adapter not found, ...)
    const errMsg = err instanceof Error ? err.message : String(err);
    await persistAndReport(deps, job, startedAt, true, errMsg, evaluator);
    return;
  }

  await persistAndReport(
    deps,
    job,
    startedAt,
    result.errored,
    result.reply || undefined,
    evaluator,
  );
}

// ── Internal ────────────────────────────────────────────────────────────────

/**
 * Persist the updated job state and report the outcome to CEO Chat.
 *
 * Extracted from `processDueJob` so the error and success paths share
 * the same bookkeeping logic.
 */
async function persistAndReport(
  deps: CronServiceDeps,
  job: CronJob,
  startedAt: number,
  errored: boolean,
  resultMessage: string | undefined,
  evaluator: LlmTriggerEvaluator,
): Promise<void> {
  const completedAt = Date.now();
  const durationMs = completedAt - startedAt;

  // Update adaptive / llm-trigger state and compute the *real* next run
  const { nextRunAtMs, statePatch } = computeNextRun(job, completedAt, durationMs, evaluator);

  // 4. Build updated state
  let consecutiveErrors = job.state.consecutiveErrors ?? 0;

  if (errored) {
    consecutiveErrors += 1;
    const shouldDisable = consecutiveErrors > 3;

    const updatedJob: CronJob = {
      ...job,
      state: {
        ...job.state,
        ...statePatch,
        lastRunAtMs: completedAt,
        lastRunStatus: 'error',
        lastError: resultMessage ?? 'Unknown error',
        consecutiveErrors,
        runCount: (job.state.runCount ?? 0) + 1,
        nextRunAtMs,
        runningAtMs: undefined,
        enabled: shouldDisable ? false : (job.state.enabled ?? true),
      },
    };

    // 5. Persist
    try {
      await deps.store.update(updatedJob);
    } catch (err) {
      console.error('[CronService] Failed to persist job after error:', err);
    }

    // 6. Report failure
    report(
      `❌ **${job.name}** failed after ${durationMs}ms ` +
        `(${consecutiveErrors} consecutive error(s)).\n` +
        `> ${resultMessage ?? 'No error detail'}`,
    );

    if (shouldDisable) {
      report(
        `⚠️ **${job.name}** auto-disabled due to ${consecutiveErrors} consecutive failures.`,
      );
    }
  } else {
    // Success
    const updatedJob: CronJob = {
      ...job,
      state: {
        ...job.state,
        ...statePatch,
        lastRunAtMs: completedAt,
        lastRunStatus: 'ok',
        lastError: undefined,
        consecutiveErrors: 0,
        runCount: (job.state.runCount ?? 0) + 1,
        nextRunAtMs,
        runningAtMs: undefined,
      },
    };

    // 5. Persist
    try {
      await deps.store.update(updatedJob);
    } catch (err) {
      console.error('[CronService] Failed to persist job after success:', err);
    }

    // 6. Report success
    const summary = (resultMessage || job.payload).slice(0, 120);
    report(
      `✅ **${job.name}** completed in ${durationMs}ms.\n` + `> ${summary}`,
    );
  }
}

/**
 * Compute the next run time + state patch for the given schedule kind.
 */
function computeNextRun(
  job: CronJob,
  completedAt: number,
  durationMs: number,
  evaluator: LlmTriggerEvaluator,
): { nextRunAtMs?: number; statePatch: Partial<CronJob['state']> } {
  switch (job.schedule.kind) {
    case 'at':
    case 'every':
    case 'cron': {
      return { nextRunAtMs: computeNextRunAtMs(job.schedule, completedAt), statePatch: {} };
    }
    case 'adaptive': {
      const { minIntervalMs, maxIntervalMs, smoothing = 0.3, loadMultiplier = 2.0 } = job.schedule;
      const prevAvg = job.state.averageDurationMs ?? 0;
      const prevInterval = job.state.currentIntervalMs ?? job.schedule.baseIntervalMs;
      const newAvg = prevAvg === 0 ? durationMs : (smoothing * durationMs + (1 - smoothing) * prevAvg);
      // If the previous run was slow (avg > prevInterval), slow down.  If
      // fast, speed up toward the base interval.
      const ratio = prevInterval > 0 ? newAvg / prevInterval : 1;
      const candidateInterval = ratio > 1
        ? prevInterval * loadMultiplier * ratio
        : prevInterval / loadMultiplier;
      const newInterval = Math.round(clamp(candidateInterval, minIntervalMs, maxIntervalMs));
      return {
        nextRunAtMs: completedAt + newInterval,
        statePatch: {
          currentIntervalMs: newInterval,
          averageDurationMs: newAvg,
        },
      };
    }
    case 'llm-trigger': {
      // Synchronous fallback: use the heuristic.  Real LLM evaluation
      // happens in processDueJob *before* the run; here we just schedule
      // the next evaluation.
      return {
        nextRunAtMs: completedAt + job.schedule.cooldownMs,
        statePatch: {},
      };
    }
  }
}
