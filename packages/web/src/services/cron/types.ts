/**
 * Core type definitions for the CronService layer (U2).
 *
 * v1.0.10 — added `llm-trigger` and `adaptive` schedule kinds for
 * proactive employee tasks.  Existing `at` / `every` / `cron` schedules
 * are unchanged.
 *
 * These types are the "domain model" for scheduled jobs and sit above
 * the Rust-side `scheduled_tasks` table schema.  The store adapter maps
 * between this model and the DB shape used by Tauri invoke commands.
 */

// ── Schedule kinds ────────────────────────────────────────────────────────────

export type CronScheduleKind = 'at' | 'every' | 'cron' | 'llm-trigger' | 'adaptive';

/** Fire once at an ISO-8601 timestamp. */
export interface CronScheduleAt {
  kind: 'at';
  at: string;
}

/** Fire on a fixed interval (milliseconds). */
export interface CronScheduleEvery {
  kind: 'every';
  everyMs: number;
  /** Optional epoch-ms anchor – the first run lands at the next multiple
   *  of `everyMs` after this anchor.  Defaults to `Date.now()` when the
   *  job is created. */
  anchorMs?: number;
}

/** Fire according to a cron expression (possibly in a specific timezone). */
export interface CronScheduleCron {
  kind: 'cron';
  expr: string;
  tz?: string;
  /** Randomised delay (0 – staggerMs) applied to the computed time to
   *  spread load across many cron jobs. */
  staggerMs?: number;
}

/**
 * Fire when an LLM evaluator returns a score below `threshold`.
 *
 * Used for monitoring / health-check jobs that should re-run when
 * something is "off" and skip when the system is healthy.
 */
export interface CronScheduleLlmTrigger {
  kind: 'llm-trigger';
  /** Template injected into the LLM prompt for context. */
  promptTemplate: string;
  /** Score 0~1; the job fires when the evaluator's score is below this. */
  threshold: number;
  /** Minimum gap between two triggers (ms). */
  cooldownMs: number;
  /** Maximum gap between two triggers (ms) — prevents drift. */
  maxIntervalMs: number;
  /** Initial interval used before the first evaluator call (ms). */
  initialIntervalMs: number;
}

/**
 * Fire on an interval that adapts to the previous run's measured duration
 * and the configured load factor.
 *
 * Use case: high-frequency polling that should slow down when the system
 * is loaded and speed up when it's idle.
 */
export interface CronScheduleAdaptive {
  kind: 'adaptive';
  /** Base interval (ms) — starting point for adaptation. */
  baseIntervalMs: number;
  /** Lower bound (ms) — never poll faster than this. */
  minIntervalMs: number;
  /** Upper bound (ms) — never poll slower than this. */
  maxIntervalMs: number;
  /** Multiplier 0~1 applied when load is detected (default 2.0). */
  loadMultiplier?: number;
  /** EMA smoothing factor 0~1 for the previous duration (default 0.3). */
  smoothing?: number;
}

export type CronSchedule =
  | CronScheduleAt
  | CronScheduleEvery
  | CronScheduleCron
  | CronScheduleLlmTrigger
  | CronScheduleAdaptive;

// ── Job state ─────────────────────────────────────────────────────────────────

export type CronRunStatus = 'ok' | 'error' | 'skipped';

export interface CronJobState {
  /** Epoch-ms of the **next** scheduled run (computed, not persisted). */
  nextRunAtMs?: number;
  /** Epoch-ms when the job started running (set by the runtime). */
  runningAtMs?: number;
  /** Epoch-ms of the last completed run. */
  lastRunAtMs?: number;
  /** Result of the last run. */
  lastRunStatus?: CronRunStatus;
  /** Error message from the last failed run. */
  lastError?: string;
  /** Consecutive error count (used for failure alerts). */
  consecutiveErrors?: number;
  /** Total number of completed runs. */
  runCount?: number;
  /** Whether the job is enabled. */
  enabled?: boolean;
  /** Adaptive scheduler state — current interval (ms). */
  currentIntervalMs?: number;
  /** Adaptive scheduler state — EMA of previous run durations. */
  averageDurationMs?: number;
  /** LLM trigger state — last score from the evaluator. */
  lastScore?: number;
  /** LLM trigger state — last reasoning from the evaluator. */
  lastReasoning?: string;
}

// ── Delivery / alerting ───────────────────────────────────────────────────────

export interface CronDelivery {
  mode: 'none' | 'announce' | 'webhook';
  /** Announce channel (e.g. "#general"). */
  channel?: string;
  /** Webhook URL or identifier. */
  to?: string;
}

export interface CronFailureAlert {
  /** Consecutive-failure threshold before alerting. Default 3. */
  after?: number;
  /** Override channel for alerts. */
  channel?: string;
  /** Override delivery mode for alerts. */
  mode: 'announce' | 'webhook';
}

// ── Job ───────────────────────────────────────────────────────────────────────

export interface CronJob {
  id: string;
  name: string;
  schedule: CronSchedule;
  /** The user (or agent) responsible for this job. */
  assigneeId: string;
  /** Opaque payload string (interpreted by the caller). */
  payload: string;
  /** Mutable runtime state. */
  state: CronJobState;
  /** Optional delivery configuration for job output. */
  delivery?: CronDelivery;
  /** Optional alerting policy on repeated failures. */
  failureAlert?: CronFailureAlert;
  createdAt: string;
  updatedAt: string;
}

// Vite/esbuild returns empty content when a .ts file is 100% types, breaking
// ESM imports downstream. This runtime marker keeps the file as a valid
// ES module — same workaround as services/llm/types.ts.
export const __TYPES_MODULE_MARKER = true;
