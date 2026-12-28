/**
 * managed-issues/store.ts —— ⭐ **执行侧状态表** `managed_issues` 的唯一读写口
 * （v1.0.35 / plan 122 W7 · 方案 §10.7）。
 *
 * ## 这张表**不是**托管真源
 *
 * 托管事实（`mgEnabled` / `mgMode` / `notBefore` / `assigneeId` / `instanceId` /
 * `terminalAt` …）的唯一真源是 **ddn-hub `feedback_issues.auto_manage`**（11 键冻结契约）。
 * 本表**只**回答一个问题：**「这台机器执行到哪一步了」**。
 * ⇒ 本地表丢了，最坏是「重新纳管一次」，**不会**丢用户的托管设置。
 *
 * ## 为什么状态机与远端 12 态**不合并**
 *
 * 本地执行态（6 态）↔ 远端 12 态（服务端）**不比较、不合并**（§10.8.1）。
 * 跨源统计只在**阶段层**做。`remote_status` 与 `auto_manage_json` 只是
 * **展示快照**（§10.7 允许「本地可缓存但不作判据」）⇒ 读侧容错：
 * 解析失败一律当 `null`，**绝不据此推断托管状态**。
 *
 * ## 回写幂等
 *
 * `sync_state`：`pending`（终态还没成功回传）/ `synced`（已回传）/ `failed`（重试中）。
 * 失败**不回滚本地执行**（任务已经真跑了）⇒ 列表给「待同步」由命令面展示。
 *
 * @module server/managed-issues/store
 */
import { getMainDb } from '../db';

/** 本地执行态（6 态 + `verifying` = 已申请结案、等平台审批）。 */
export type ManagedIssueState =
  | 'managed'
  | 'queued'
  | 'running'
  | 'verifying'
  | 'done'
  | 'failed'
  | 'cancelled';

/** 终态回传的同步态（幂等）。 */
export type ManagedSyncState = 'pending' | 'synced' | 'failed';

/** 排队原因（编排面板「为什么在等」的唯一数据来源）。 */
export type ManagedQueueReason = 'capacity' | 'not_before' | 'employee_busy' | 'dependency' | null;

/** 本地执行态集合（是否「还会再跑」的判据）。 */
const RUNNABLE_STATES: ManagedIssueState[] = [ 'managed', 'queued' ];
/** 终态（不会再跑）。 */
export const TERMINAL_STATES: ManagedIssueState[] = [ 'done', 'failed', 'cancelled' ];

export interface ManagedIssueRow {
  public_no: string;
  issue_type: string;
  title: string;
  priority: number;
  assignee_id: string;
  local_task_id: string | null;
  managed_at: string;
  not_before: string | null;
  queued_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  state: ManagedIssueState;
  sync_state: ManagedSyncState;
  sync_error: string | null;
  updated_at: string;
  workdir: string | null;
  queue_reason: ManagedQueueReason;
  percent: number;
  error: string | null;
  remote_status: string;
  auto_manage_json: string | null;
  dispatched_at: string | null;
  polled_at: string | null;
}

export interface ManagedIssueUpsert {
  publicNo: string;
  title?: string;
  issueType?: string;
  priority?: number;
  assigneeId?: string;
  workdir?: string | null;
  notBefore?: string | null;
  remoteStatus?: string;
  /** ⭐ 展示快照缓存（**不作判据**）；`undefined` = 不覆盖已有缓存。 */
  autoManage?: Record<string, unknown> | null;
  /** 「立即执行」等显式用户动作：把终态行重新放回队列。 */
  requeueTerminal?: boolean;
}

const nowIso = (): string => new Date().toISOString();

/** 列白名单 —— `updateManagedIssue` 只允许改这些（防止调用方拼出任意 SQL 列）。 */
const UPDATE_COLUMNS = new Set([
  'title',
  'issue_type',
  'priority',
  'assignee_id',
  'workdir',
  'not_before',
  'queued_at',
  'started_at',
  'finished_at',
  'state',
  'sync_state',
  'sync_error',
  'queue_reason',
  'percent',
  'error',
  'remote_status',
  'auto_manage_json',
  'dispatched_at',
  'polled_at',
  'updated_at',
]);

function readRow(publicNo: string): ManagedIssueRow | null {
  const row = getMainDb()
    .prepare('SELECT * FROM managed_issues WHERE public_no = ?')
    .get(publicNo) as ManagedIssueRow | undefined;
  return row ?? null;
}

export function getManagedIssue(publicNo: string): ManagedIssueRow | null {
  return readRow(publicNo);
}

export function listManagedIssues(): ManagedIssueRow[] {
  return (getMainDb()
    .prepare('SELECT * FROM managed_issues ORDER BY managed_at DESC')
    .all() as unknown as ManagedIssueRow[]).map(row => row);
}

/** ⭐ 幂等纳管 / 刷新展示快照。新行直接入队；已有终态行**不复活**（除非显式 requeue）。 */
export function upsertManagedIssue(input: ManagedIssueUpsert): ManagedIssueRow {
  const existing = readRow(input.publicNo);
  const now = nowIso();
  const autoManageJson = input.autoManage === undefined
    ? (existing?.auto_manage_json ?? null)
    : (input.autoManage === null ? null : JSON.stringify(input.autoManage));

  if (!existing) {
    getMainDb().prepare(
      `INSERT INTO managed_issues
         (public_no, issue_type, title, priority, assignee_id, managed_at,
          not_before, queued_at, state, sync_state, updated_at,
          workdir, remote_status, auto_manage_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', 'synced', ?, ?, ?, ?)`,
    ).run(
      input.publicNo,
      String(input.issueType ?? ''),
      String(input.title ?? ''),
      Number.isFinite(input.priority) ? Number(input.priority) : 2,
      String(input.assigneeId ?? ''),
      now,
      input.notBefore ?? null,
      now,
      now,
      input.workdir ?? null,
      String(input.remoteStatus ?? ''),
      autoManageJson,
    );
    return readRow(input.publicNo)!;
  }

  const shouldRequeue = Boolean(input.requeueTerminal) && TERMINAL_STATES.includes(existing.state);
  const patch: Record<string, unknown> = {
    title: input.title ?? existing.title,
    issue_type: input.issueType ?? existing.issue_type,
    priority: Number.isFinite(input.priority) ? Number(input.priority) : existing.priority,
    assignee_id: input.assigneeId ?? existing.assignee_id,
    workdir: input.workdir === undefined ? existing.workdir : input.workdir,
    not_before: input.notBefore === undefined ? existing.not_before : input.notBefore,
    remote_status: input.remoteStatus ?? existing.remote_status,
    auto_manage_json: autoManageJson,
    updated_at: now,
    ...(shouldRequeue
      ? {
        state: 'queued' as ManagedIssueState,
        queued_at: now,
        started_at: null,
        finished_at: null,
        error: null,
        percent: 0,
        queue_reason: null as ManagedQueueReason,
      }
      : {}),
  };
  updateManagedIssue(input.publicNo, patch);
  return readRow(input.publicNo)!;
}

/** 白名单列更新（`null` 是合法值 —— 表示清空）。 */
export function updateManagedIssue(publicNo: string, patch: Record<string, unknown>): boolean {
  const entries = Object.entries(patch).filter(([ key ]) => UPDATE_COLUMNS.has(key));
  if (entries.length === 0) return false;
  if (!entries.some(([ key ]) => key === 'updated_at')) {
    entries.push([ 'updated_at', nowIso() ]);
  }
  const sets = entries.map(([ key ]) => `${key} = ?`).join(', ');
  const values = entries.map(([ , value ]) => value as string | number | null);
  const result = getMainDb()
    .prepare(`UPDATE managed_issues SET ${sets} WHERE public_no = ?`)
    .run(...values, publicNo);
  return Number((result as { changes?: number }).changes ?? 0) > 0;
}

/** 是否还会再跑（`managed` / `queued`）。 */
export function isRunnable(state: ManagedIssueState): boolean {
  return RUNNABLE_STATES.includes(state);
}

/** 记「已下发本机」：由编排器接管时写，只写一次（= 最早那次）。 */
export function markDispatched(publicNo: string): void {
  getMainDb().prepare(
    'UPDATE managed_issues SET dispatched_at = COALESCE(dispatched_at, ?), updated_at = ? WHERE public_no = ?',
  ).run(nowIso(), nowIso(), publicNo);
}

/**
 * 原子地占用一条可运行单（`managed` / `queued` → `running`）。
 *
 * @returns 是否抢到（并发下只有一个调用者会成功）
 */
export function claimForRun(publicNo: string, startedAt: string = nowIso()): boolean {
  const result = getMainDb().prepare(
    `UPDATE managed_issues
        SET state = 'running',
            started_at = COALESCE(started_at, ?),
            queued_at = COALESCE(queued_at, managed_at),
            percent = 0,
            queue_reason = NULL,
            error = NULL,
            updated_at = ?
      WHERE public_no = ? AND state IN ('managed', 'queued')`,
  ).run(startedAt, startedAt, publicNo);
  return Number((result as { changes?: number }).changes ?? 0) > 0;
}

/** 记排队原因（不改状态；编排面板「为什么在等」）。 */
export function setQueueReason(publicNo: string, reason: ManagedQueueReason): void {
  updateManagedIssue(publicNo, { queue_reason: reason });
}

/** 记本机进度（**只在本机**；G14 —— 不上报服务端）。 */
export function setProgress(publicNo: string, percent: number): void {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  updateManagedIssue(publicNo, { percent: clamped });
}

/** 终态落库：本地立即收敛 + 标 `sync_state='pending'`（等终态回传）。 */
export function finishManagedIssue(input: {
  publicNo: string;
  state: Extract<ManagedIssueState, 'done' | 'failed' | 'cancelled' | 'verifying'>;
  finishedAt?: string;
  error?: string | null;
  percent?: number;
}): void {
  const finishedAt = input.finishedAt ?? nowIso();
  updateManagedIssue(input.publicNo, {
    state: input.state,
    finished_at: finishedAt,
    error: input.error == null ? null : String(input.error).slice(0, 2000),
    percent: input.percent ?? (input.state === 'done' ? 100 : 0),
    queue_reason: null,
    sync_state: 'pending',
    sync_error: null,
  });
}

/** 终态回传成功（幂等：重复调用无副作用）。 */
export function markTerminalSynced(publicNo: string): void {
  updateManagedIssue(publicNo, { sync_state: 'synced', sync_error: null });
}

/** 终态回传失败（**不回滚本地执行**；等退避重试）。 */
export function markTerminalSyncFailed(publicNo: string, error: string): void {
  updateManagedIssue(publicNo, {
    sync_state: 'failed',
    sync_error: String(error).slice(0, 2000),
  });
}

/** 待回传终态的条目（重启后继续重试 ⇒ 不丢终态）。 */
export function listPendingTerminalSync(): ManagedIssueRow[] {
  return getMainDb().prepare(
    `SELECT * FROM managed_issues
      WHERE sync_state IN ('pending', 'failed')
        AND state IN ('done', 'failed', 'cancelled', 'verifying')
      ORDER BY finished_at ASC`,
  ).all() as unknown as ManagedIssueRow[];
}

/** 池 B 计数：running / queued（`queued` 含 `managed` 待编排）。 */
export function countByState(): { running: number; queued: number } {
  const rows = getMainDb().prepare(
    `SELECT state, COUNT(*) AS n FROM managed_issues
      WHERE state IN ('running', 'managed', 'queued') GROUP BY state`,
  ).all() as Array<{ state: ManagedIssueState; n: number }>;
  let running = 0;
  let queued = 0;
  for (const row of rows) {
    if (row.state === 'running') running += Number(row.n);
    else queued += Number(row.n);
  }
  return { running, queued };
}

/**
 * 取全部「可运行」候选（SQL 只做状态 + `not_before` 过滤；**排序在编排器里按服务端
 * `mgMode` 做** —— 排期策略是服务端事实，本地不复制规则）。
 */
export function listRunnableCandidates(now: string = nowIso()): ManagedIssueRow[] {
  return getMainDb().prepare(
    `SELECT * FROM managed_issues
      WHERE state IN ('managed', 'queued')
        -- ⭐ 只执行「服务端下发过」的单（Lead 裁决 1）：polled_at 非空 = 曾命中
        --    view=auto-managed。前端 enqueue 但服务端没下发的单**不会**被执行。
        AND polled_at IS NOT NULL
        AND (not_before IS NULL OR not_before = '' OR not_before <= ?)
      ORDER BY priority ASC, queued_at ASC, managed_at ASC`,
  ).all(now) as unknown as ManagedIssueRow[];
}

/** 在「还不该跑」里数：`not_before` 未到点的条目（编排面板 waiting 原因）。 */
export function countScheduledWaiting(now: string = nowIso()): number {
  const row = getMainDb().prepare(
    `SELECT COUNT(*) AS n FROM managed_issues
      WHERE state IN ('managed', 'queued')
        AND polled_at IS NOT NULL
        AND not_before IS NOT NULL AND not_before <> '' AND not_before > ?`,
  ).get(now) as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}

/** 队列位置（1-based；`null` = 不在队列里）。 */
export function queuePositionOf(publicNo: string, now: string = nowIso()): number | null {
  const candidates = listRunnableCandidates(now);
  const index = candidates.findIndex(row => row.public_no === publicNo);
  return index < 0 ? null : index + 1;
}

/** 删除本机执行态（取消托管后清理；**不动服务端事实**）。 */
export function deleteManagedIssue(publicNo: string): boolean {
  const result = getMainDb().prepare('DELETE FROM managed_issues WHERE public_no = ?').run(publicNo);
  return Number((result as { changes?: number }).changes ?? 0) > 0;
}

/** 读 `auto_manage_json` 快照（**容错**：坏数据当 `null`，不抛）。 */
export function readAutoManageSnapshot(row: ManagedIssueRow): Record<string, unknown> | null {
  if (!row.auto_manage_json) return null;
  try {
    const parsed = JSON.parse(row.auto_manage_json) as unknown;
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/**
 * 记「服务端最近一次把这条下发给本机」的轮询时刻。
 *
 * ⭐ 对账语义：**只有 `polled_at IS NOT NULL` 的行**，才可能因为「下一次轮询里
 * 不再出现」而被判定为「服务端已撤销/已终态」⇒ 避免「前端刚 enqueue、服务端
 * 还没返回第一轮」时被误撤销。
 */
export function markPolled(publicNo: string, polledAt: string = nowIso()): void {
  updateManagedIssue(publicNo, { polled_at: polledAt });
}

/** 曾下发给本机、但这次轮询不再出现的可运行行（服务端已撤销托管 / 已终态）。 */
export function listRevokedCandidates(): ManagedIssueRow[] {
  return getMainDb().prepare(
    `SELECT * FROM managed_issues
      WHERE state IN ('managed', 'queued')
        AND polled_at IS NOT NULL
      ORDER BY updated_at ASC`,
  ).all() as unknown as ManagedIssueRow[];
}

/** 本机重启恢复：把上次进程里停在 `running` 的行收敛成失败（等待终态重试）。 */
export function recoverInterruptedRuns(reason: string): string[] {
  const rows = getMainDb().prepare(
    "SELECT public_no FROM managed_issues WHERE state = 'running'",
  ).all() as Array<{ public_no: string }>;
  const interrupted = rows.map(row => row.public_no);
  for (const publicNo of interrupted) {
    finishManagedIssue({ publicNo, state: 'failed', error: reason });
  }
  return interrupted;
}

/* ──────────────────────────────────────────────────────────────────────────
 * 执行历史（⭐ 2026-12-11 —— 对齐定时任务的 `task_executions` 模型）
 * ────────────────────────────────────────────────────────────────────────── */

/** 一次执行记录（**只追加、不覆盖**）。 */
export interface ManagedIssueExecutionRow {
  exec_id: string;
  public_no: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  employee_id: string | null;
  session_id: string | null;
  session_key: string | null;
  workdir: string | null;
  started_at: string;
  finished_at: string | null;
  duration_seconds: number | null;
  error: string | null;
  created_at: string;
}

/**
 * 记「本次执行开始」。
 *
 * ⚠️ `exec_id` 由调用方给（编排器每次执行生成一个）⇒ 同一条单的多次执行互不覆盖。
 */
export function beginManagedExecution(input: {
  execId: string;
  publicNo: string;
  employeeId?: string | null;
  sessionId?: string | null;
  sessionKey?: string | null;
  workdir?: string | null;
  startedAt?: string;
}): void {
  const startedAt = input.startedAt ?? nowIso();
  getMainDb().prepare(
    `INSERT INTO managed_issue_executions
       (exec_id, public_no, status, employee_id, session_id, session_key,
        workdir, started_at, created_at)
     VALUES (?, ?, 'running', ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.execId,
    input.publicNo,
    input.employeeId ?? null,
    input.sessionId ?? null,
    input.sessionKey ?? null,
    input.workdir ?? null,
    startedAt,
    startedAt,
  );
}

/**
 * 记「本次执行结束」（幂等：重复调用只更新终态字段）。
 *
 * `duration_seconds` 由本函数算（`started_at` → `finished_at`）；
 * 算不出就留 `NULL`，**不写 0 冒充**。
 */
export function finishManagedExecution(input: {
  execId: string;
  status: Exclude<ManagedIssueExecutionRow['status'], 'running'>;
  finishedAt?: string;
  error?: string | null;
}): void {
  const finishedAt = input.finishedAt ?? nowIso();
  const row = getMainDb()
    .prepare('SELECT started_at FROM managed_issue_executions WHERE exec_id = ?')
    .get(input.execId) as { started_at?: string } | undefined;
  const startedMs = row?.started_at ? Date.parse(row.started_at) : NaN;
  const finishedMs = Date.parse(finishedAt);
  const duration = Number.isFinite(startedMs) && Number.isFinite(finishedMs)
    ? Math.max(0, (finishedMs - startedMs) / 1000)
    : null;
  getMainDb().prepare(
    `UPDATE managed_issue_executions
        SET status = ?, finished_at = ?, duration_seconds = ?, error = ?
      WHERE exec_id = ?`,
  ).run(
    input.status,
    finishedAt,
    duration,
    input.error == null ? null : String(input.error).slice(0, 2000),
    input.execId,
  );
}

/** 某条承接单的执行历史（新的在前）。 */
export function listManagedExecutions(publicNo: string, limit = 20): ManagedIssueExecutionRow[] {
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(200, Math.floor(limit))) : 20;
  return getMainDb().prepare(
    `SELECT * FROM managed_issue_executions
      WHERE public_no = ?
      ORDER BY started_at DESC
      LIMIT ?`,
  ).all(publicNo, safeLimit) as unknown as ManagedIssueExecutionRow[];
}

/**
 * ⭐ 绑定承接单的工作目录（客户端工具 / 按项目名解析后调用）。
 *
 * 只改本机执行侧（`managed_issues.workdir`），**不动服务端托管事实**
 * —— 绑定是「这台机器上这条单在哪个仓库跑」，本来就该是本机事实。
 */
export function bindManagedIssueWorkdir(publicNo: string, workdir: string): boolean {
  const row = readRow(publicNo);
  if (!row) return false;
  return updateManagedIssue(publicNo, { workdir: workdir.trim() || null });
}
