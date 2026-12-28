/**
 * src/cron-service.ts — Cron job scheduler for the Pi Gateway.
 *
 * Manages in-memory cron schedules for scheduled tasks registered by the
 * frontend. When a task is due, emits an SSE event through the ws-bus so
 * the frontend can pick it up and execute it via processNextTask.
 *
 * ## Design
 *
 * - Each scheduled task is registered via POST /api/cron/register
 * - The service maintains a Map<taskId, CronJob> with the parsed schedule
 * - A 30-second polling loop checks for due tasks
 * - Due tasks are emitted as bus events (ws-bus) and also logged
 * - Tasks are automatically removed when deleted or completed (once type)
 *
 * ## Cross-platform
 *
 * - Desktop mode: frontend receives due events via Tauri event (from Rust)
 *   and ALSO via SSE (from Pi Gateway). The frontend deduplicates by taskId.
 * - Web mode: Pi Gateway runs standalone, SSE is the only due-event channel.
 *
 * ## Convention
 *
 * This service follows the "优先使用后台Bun服务" principle — business logic
 * that needs cross-platform availability lives in the Bun sidecar, not in
 * Rust/Tauri. See AGENTS.md §后台Bun服务优先.
 */
import { busPublish } from './ws-bus';
import { getMainDb } from './db';
import { calculateNextRun, type TriggerConfig } from './commands/scheduled-task-trigger';
import {
  sanitizeRuntimePrefs,
  type RuntimePrefs,
} from './commands/scheduled-task';

// ── Types ──────────────────────────────────────────────────────────────

export interface CronRegistration {
  /** The scheduled task's unique ID (matches Rust DB record). */
  taskId: string;
  /** Human-readable name for logging. */
  name: string;
  /** The task content/instruction to execute. */
  content: string;
  /** Trigger type: 'once' | 'interval' | 'cron'. */
  triggerType: 'once' | 'interval' | 'cron';
  /** Trigger configuration (parsed from frontend). */
  triggerConfig: {
    intervalSeconds?: number;
    onceAt?: string;
    cronExpression?: string;
  };
  /** Optional employee ID to assign execution to. */
  assigneeId?: string | null;
  /**
   * ⭐ v1.0.35 / plan 133 —— **执行参数**（授权 / 能力 / 思考 / 浏览器）。
   *
   * 为什么它必须跟着任务走：定时任务是**无人值守**的 ⇒ 审批门按「交互回合」
   * 处理就是错的（等一个没人能点的弹窗 ⇒ 60s 超时 ⇒ 3 次熔断 ⇒ 任务失败）。
   * 真机取证 2026-11-19：`task_executions.result` 原文「连续两次授权超时（各 60 秒）」。
   *
   * ⚠️ 缺省 = `{}` = 旧行为（不授权 / 不限能力）⇒ 存量任务不会被悄悄放大权限。
   */
  runtimePrefs?: RuntimePrefs;
  /** ISO timestamp of when this registration was created. */
  registeredAt: string;
}

interface CronJobEntry {
  registration: CronRegistration;
  /** Next run timestamp (ms since epoch). */
  nextRunAt: number;
  /** Whether the job has been triggered for the current due window. */
  triggered: boolean;
}

// ── State ──────────────────────────────────────────────────────────────

const jobs = new Map<string, CronJobEntry>();
let pollTimer: ReturnType<typeof setInterval> | null = null;
let running = false;

/**
 * Bounded ring buffer of recent due events. The frontend's
 * `listenForCronDueEvents` polls /api/cron/pending?since=<cursor>
 * instead of holding a long-lived SSE connection, because Tauri on
 * macOS (WKWebView) logs every long-lived fetch's eventual teardown
 * as a red "Failed to load resource" entry in the dev console.
 * Capped at 200 events so a stuck client cannot OOM the gateway.
 */
interface PendingDueEvent {
  taskId: string;
  name: string;
  content: string;
  assigneeId?: string | null;
  triggerType: string;
  triggerConfig: CronRegistration['triggerConfig'];
  /** ⭐ v1.0.35 / plan 133 —— 执行参数（授权 / 能力 / 思考 / 浏览器）随事件下发。 */
  runtimePrefs?: RuntimePrefs;
  dueAt: string;
}
const pendingQueue: PendingDueEvent[] = [];
let pendingSeq = 0;
const PENDING_MAX = 200;

// ── Config ─────────────────────────────────────────────────────────────

const POLL_INTERVAL_MS = 30_000; // Check every 30 seconds

// ── Public API ────────────────────────────────────────────────────────

/**
 * ⭐⭐ 从 DB 恢复定时任务（plan 076 W4：**cron 持久化**）。
 *
 * ## 为什么必须有这一步
 *
 * 之前 `jobs` 是**纯进程内存 Map** ⇒ gateway 一重启，
 * **所有定时任务静默消失**（用户以为任务还在，其实永远不会触发）
 * ⇒ **浏览器形态比桌面形态更差**（桌面形态 Rust 侧有 `scheduled_tasks` 表兜底）。
 *
 * ## 恢复规则
 *
 * - `enabled = 1`
 * - `status IN ('pending','active')`
 *   （`completed` / `failed` / `cancelled` 的**不该**再触发）
 * - ⭐ `once` 型且 `onceAt` **已过期** ⇒ 不恢复
 *   （`calculateNextRun` 对过期的 once 返回 null ⇒ 注册会被拒）
 *
 * @returns 实际恢复的任务数。
 */
export function rehydrateCronJobsFromDb(): number {
  interface Row {
    id: string;
    name: string;
    content: string;
    trigger_type: string;
    trigger_config: string;
    assignee_id: string | null;
    runtime_prefs: string | null;
    created_at: string;
    /** ⭐ v1.0.36 / plan 138 —— DB 里的「下次触发时刻」（真源）。 */
    next_run: string | null;
  }

  let rows: Row[] = [];
  try {
    const db = getMainDb();
    rows = db
      .prepare(
        `SELECT id, name, content, trigger_type, trigger_config, assignee_id, runtime_prefs, created_at, next_run
           FROM scheduled_tasks
          WHERE enabled = 1 AND status IN ('pending', 'active')
          ORDER BY created_at ASC`,
      )
      .all() as unknown as Row[];
  } catch (err) {
    // ⭐ 表还没建好（首次启动 / 老库）⇒ 不该把 gateway 拖挂
    console.warn('[CronService] 从 DB 恢复定时任务失败（表还没建好？）:', err);
    return 0;
  }

  let restored = 0;
  for (const row of rows) {
    let triggerConfig: TriggerConfig = {};
    try {
      triggerConfig = JSON.parse(row.trigger_config || '{}') as TriggerConfig;
    } catch {
      triggerConfig = {};
    }
    const registration: CronRegistration = {
      taskId: row.id,
      name: row.name,
      content: row.content || row.name,
      triggerType: row.trigger_type as CronRegistration['triggerType'],
      triggerConfig: triggerConfig as CronRegistration['triggerConfig'],
      assigneeId: row.assignee_id ?? null,
      // ⭐ v1.0.35 / plan 133 —— 执行参数也一起恢复
      //   （否则 gateway 重启后恢复的任务会退回「无授权」⇒ 又开始审批超时）。
      runtimePrefs: sanitizeRuntimePrefs(row.runtime_prefs),
      registeredAt: row.created_at,
    };
    if (registerCronJob(registration, { initialNextRunAt: parseIsoMs(row.next_run) })) {
      restored += 1;
    }
  }
  if (restored > 0) {
    console.log(`[CronService] 从 DB 恢复了 ${restored} 个定时任务`);
  }
  return restored;
}

/** ISO → epoch 毫秒；非法 / 缺失 ⇒ `null`（不抛）。 */
function parseIsoMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * ⭐ v1.0.36 / plan 138 —— 读 DB 里那条任务的 `next_run`（**排期的真源**）。
 *
 * 为什么 DB 是真源：
 *
 * - 「立即执行」按钮只改 DB 的 `next_run`（`scheduled_task_trigger`）⇒
 *   调度器若只读内存 Map ⇒ **点了没反应**（真机缺陷）。
 * - sidecar 重启 ⇒ 内存全丢 ⇒ 若重算排期，会把「已排好但没到点」的时刻
 *   改写成下一个自然周期 ⇒ **吞掉一整个排期窗口**。
 *
 * ⇒ 内存 `nextRunAt` 降级为**缓存**，每轮从 DB 同步。
 */
function readNextRunFromDb(taskId: string): number | null {
  try {
    const row = getMainDb()
      .prepare('SELECT next_run FROM scheduled_tasks WHERE id = ?')
      .get(taskId) as { next_run: string | null } | undefined;
    return parseIsoMs(row?.next_run);
  } catch {
    // 表还没建好 / DB 暂时不可用 ⇒ 回落重算（不拖挂调度器）。
    return null;
  }
}

/**
 * ⭐ v1.0.36 / plan 138 —— **触发即推进** DB 的 `next_run`。
 *
 * 为什么不是「跑完再推进」（旧行为）：
 *
 * - 旧行为下，运行期间 DB 的 `next_run` 还是**上一轮遗留的过期值**
 *   ⇒ 任务中心把它显示成「下次 11/21 06:00」⇒
 *   用户读成「06:00 就开跑了」（真机事故 2026-11-21）。
 * - 触发即推进 ⇒ 运行期间 `next_run` 就是**真正的下一次**（如 11/22 06:00）。
 *
 * ⭐ 与 `scheduledTaskRecordExecution` 不冲突：那边只在 `next_run` **已过期**时
 *   才推进（自愈），所以两边幂等。
 */
function advanceNextRunInDb(taskId: string): number | null {
  try {
    const db = getMainDb();
    const row = db
      .prepare('SELECT trigger_type, trigger_config FROM scheduled_tasks WHERE id = ?')
      .get(taskId) as { trigger_type: string; trigger_config: string } | undefined;
    if (!row) return null;
    let triggerConfig: TriggerConfig = {};
    try {
      triggerConfig = JSON.parse(row.trigger_config || '{}') as TriggerConfig;
    } catch {
      triggerConfig = {};
    }
    const nextIso = calculateNextRun(row.trigger_type, triggerConfig);
    if (!nextIso) return null;
    const nextMs = parseIsoMs(nextIso);
    if (nextMs === null) return null;
    db.prepare('UPDATE scheduled_tasks SET next_run = ?, updated_at = ? WHERE id = ?').run(
      nextIso,
      new Date().toISOString(),
      taskId,
    );
    return nextMs;
  } catch {
    return null;
  }
}

/**
 * Start the cron polling loop.
 */
export function startCronService(): void {
  if (running) return;
  running = true;
  pollTimer = setInterval(pollDueJobs, POLL_INTERVAL_MS);
  console.log(`[CronService] Started (poll interval: ${POLL_INTERVAL_MS}ms)`);
  // ⭐⭐ 先把 DB 里的定时任务恢复回来（否则重启后任务全丢）
  rehydrateCronJobsFromDb();
  // Immediate first tick
  pollDueJobs().catch((err) => console.error('[CronService] Initial poll failed:', err));
}

/**
 * Stop the cron polling loop.
 */
export function stopCronService(): void {
  running = false;
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  console.log('[CronService] Stopped');
}

/** 测试用：清空内存里的任务表（DB 不动）。 */
export function __resetCronServiceForTests(): void {
  jobs.clear();
  pendingQueue.length = 0;
  pendingSeq = 0;
}

/**
 * 测试用：**跑一轮**到期检查（等价于 30s 轮询定时器打一下）。
 *
 * ⭐ 为什么需要它：「触发即推进 next_run」「DB 改了排期就会被捡起」这两条
 *   都发生在**轮询内部** ⇒ 不暴露这个入口就没法测
 *   （以前只能靠「等 30 秒」⇒ 测不了，也证明不了）。
 */
export async function __pollDueJobsForTests(): Promise<void> {
  // `pollDueJobs` 开头有 `if (!running) return`（正常只在 startCronService 之后跑）
  // ⇒ 测试里临时把 running 置 true，结束后还原。
  const wasRunning = running;
  running = true;
  try {
    await pollDueJobs();
  } finally {
    running = wasRunning;
  }
}

/**
 * Register a new cron job.
 * Returns the computed next run time.
 *
 * ⭐ v1.0.36 / plan 138 —— `opts.initialNextRunAt`：**沿用已有排期**而不是重算。
 *
 * 为什么：重算会把「已经排好、但还没到点」的时刻改写成下一个自然周期
 * ⇒ **重启一次就可能吞掉一整个排期窗口**
 * （真机事故 2026-11-21：打包版重启后 06:00 那一次被整段跳过）。
 * ⇒ `scheduled_tasks.next_run` 是**真源**（单一机制），内存里的 `nextRunAt` 只是缓存。
 */
export function registerCronJob(
  registration: CronRegistration,
  opts?: { initialNextRunAt?: number | null },
): { nextRunAt: number } | null {
  const nextRunAt =
    opts?.initialNextRunAt ??
    readNextRunFromDb(registration.taskId) ??
    computeNextRun(registration);
  if (nextRunAt === null || !Number.isFinite(nextRunAt)) {
    console.warn(`[CronService] Cannot register job "${registration.name}": cannot compute next run`);
    return null;
  }

  jobs.set(registration.taskId, {
    registration,
    nextRunAt,
    triggered: false,
  });

  console.log(`[CronService] Registered: "${registration.name}" (${registration.triggerType}), next run at ${new Date(nextRunAt).toISOString()}`);
  return { nextRunAt };
}

/**
 * Unregister a cron job by task ID.
 */
export function unregisterCronJob(taskId: string): boolean {
  const existed = jobs.delete(taskId);
  if (existed) {
    console.log(`[CronService] Unregistered task: ${taskId}`);
  }
  return existed;
}

/**
 * Update an existing cron job's registration.
 */
export function updateCronJob(registration: CronRegistration): { nextRunAt: number } | null {
  unregisterCronJob(registration.taskId);
  return registerCronJob(registration);
}

/**
 * List all registered cron jobs (for status endpoint).
 */
export function listCronJobs(): Array<CronRegistration & { nextRunAt: string; isDue: boolean }> {
  const now = Date.now();
  return Array.from(jobs.entries()).map(([taskId, entry]) => ({
    ...entry.registration,
    nextRunAt: new Date(entry.nextRunAt).toISOString(),
    isDue: entry.nextRunAt <= now && !entry.triggered,
  }));
}

/**
 * Get a single cron job by task ID.
 */
export function getCronJob(taskId: string): (CronRegistration & { nextRunAt: string; isDue: boolean }) | null {
  const entry = jobs.get(taskId);
  if (!entry) return null;
  return {
    ...entry.registration,
    nextRunAt: new Date(entry.nextRunAt).toISOString(),
    isDue: entry.nextRunAt <= Date.now() && !entry.triggered,
  };
}

/**
 * Drain all currently-pending due events and return them along with a
 * monotonically-increasing sequence number. The frontend short-polls
 * this endpoint with the sequence number it last saw, so it can
 * acknowledge and skip events it has already processed.
 */
export function consumePending(): { events: PendingDueEvent[]; nextSince: string } {
  const events = pendingQueue.splice(0, pendingQueue.length);
  return {
    events,
    // String sequence so it round-trips through URL params cleanly.
    nextSince: String(pendingSeq),
  };
}

/**
 * Peek at the current sequence number without draining the queue.
 * Used by the frontend to bootstrap its cursor on first poll.
 */
export function currentPendingSeq(): number {
  return pendingSeq;
}

// ── Internal ──────────────────────────────────────────────────────────

/**
 * Poll for due jobs and emit events.
 */
async function pollDueJobs(): Promise<void> {
  if (!running) return;

  const now = Date.now();
  const dueJobs: CronJobEntry[] = [];

  for (const [taskId, entry] of jobs.entries()) {
    // Skip already-triggered jobs (wait for next poll cycle)
    if (entry.triggered) continue;

    // ⭐⭐ v1.0.36 / plan 138 —— **每轮从 DB 同步排期**（真源）。
    //
    // 内存 `nextRunAt` 只是缓存；DB 的 `scheduled_tasks.next_run` 才是真源。
    // 这样三件事同时成立：
    // ① 「立即执行」按钮（只改 DB 的 next_run）**立刻生效**（以前点了没反应）；
    // ② 改了 cron 表达式 ⇒ 不用等重启就按新排期走；
    // ③ sidecar 重启后不会把「已排好但没到点」的时刻重算掉。
    const dbNext = readNextRunFromDb(taskId);
    if (dbNext !== null) entry.nextRunAt = dbNext;

    if (entry.nextRunAt <= now) {
      dueJobs.push(entry);
    }
  }

  if (dueJobs.length === 0) return;

  console.log(`[CronService] Poll: ${dueJobs.length} due job(s)`);

  for (const entry of dueJobs) {
    entry.triggered = true;
    const { registration } = entry;

    const dueAt = new Date().toISOString();

    // ⭐⭐ v1.0.36 / plan 138 —— **触发即推进**（DB + 内存用同一个值）。
    //
    // 旧行为只在内存里推进、DB 的 `next_run` 等「跑完」才推进 ⇒
    // 运行期间 DB 里躺着一个**过期值**（上一轮遗留）⇒ 任务中心把它显示成
    // 「下次 11/21 06:00」⇒ 用户读成「06:00 就开跑了」（真机事故 2026-11-21）。
    //
    // ⚠️ 顺序很重要：**先推进 DB**，再推事件 ⇒ 万一前端立刻读 DB，
    //    拿到的已经是「真正的下一次」。
    if (registration.triggerType !== 'once') {
      const dbNext = advanceNextRunInDb(registration.taskId);
      const nextRunAt = dbNext ?? computeNextRun(registration);
      if (nextRunAt !== null) {
        entry.nextRunAt = nextRunAt;
        entry.triggered = false; // Reset for next cycle
      }
    }

    // Emit due event via ws-bus (kept for SSE subscribers / other consumers)
    busPublish('cron:task:due', {
      type: 'cron:task:due',
      timestamp: dueAt,
      payload: {
        taskId: registration.taskId,
        name: registration.name,
        content: registration.content,
        assigneeId: registration.assigneeId,
        triggerType: registration.triggerType,
        triggerConfig: registration.triggerConfig,
        // ⭐ v1.0.35 / plan 133 —— 执行参数随事件一起走
        //   （前端据此决定「这条无人值守任务要不要审批 / 带哪些技能」）。
        runtimePrefs: registration.runtimePrefs ?? {},
        dueAt,
      },
    } as any);

    // Also enqueue for short-poll consumers (the Tauri desktop frontend)
    pendingQueue.push({
      taskId: registration.taskId,
      name: registration.name,
      content: registration.content,
      assigneeId: registration.assigneeId,
      triggerType: registration.triggerType,
      triggerConfig: registration.triggerConfig,
      runtimePrefs: registration.runtimePrefs ?? {},
      dueAt,
    });
    if (pendingQueue.length > PENDING_MAX) {
      pendingQueue.splice(0, pendingQueue.length - PENDING_MAX);
    }
    pendingSeq += 1;

    console.log(`[CronService] Due: "${registration.name}" — event emitted`);

    // 'once' tasks stay triggered and will be cleaned up by the frontend
  }
}

/**
 * 计算下次执行时间（**epoch 毫秒**）。
 *
 * ⭐⭐ 2026-10-22 / plan 076 W4：**收敛成一套**。
 *
 *   之前这里有**自己的**一份（用 `croner`），而
 *   `commands/scheduled-task-trigger.ts` 里还有**另一份**
 *   （Rust `calculate_next_run` 的逐字镜像，已用跨实现差分验证过）。
 *   ⇒ 两套实现的语义**不一样**：
 *
 *   | | 这里的旧实现 | Rust 对齐的那套 |
 *   |---|---|---|
 *   | `once` 且时间已过 | **照排**（⇒ 立刻误触发） | **不排**（返回 null） |
 *   | `cron` 时区 | **进程时区**（容器里 = UTC） | **本地时区**（= 生产语义） |
 *   | `interval` | 纯 UTC 加法 | 本地时区口径 |
 *
 *   ⇒ 在**容器**里跑时，"每天 9 点"会按 UTC 排 ⇒ 北京时间 17 点才触发。
 *
 *   ⇒ 现在**只用** `calculateNextRun`（Rust 逐字镜像 + 差分验证过）。
 */
function computeNextRun(registration: CronRegistration): number | null {
  const iso = calculateNextRun(
    registration.triggerType,
    registration.triggerConfig,
  );
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : null;
}
