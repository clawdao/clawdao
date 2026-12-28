/**
 * `dream_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/dream.rs` + `database/dream_repo.rs`
 *
 * 两张表：
 * - `memory_recall_events` —— recall 埋点事件流（检索侧 fire-and-forget 写入）
 * - `dream_runs` —— 一次梦境运行的全量记录（阶段检查点 + 信号 + preimage）
 *
 * ⭐ **`dream_run_latest` 与 `dream_run_latest_executed` 的区别**：
 *   前者**含** `status='skipped'` 的 gate 记录（UI「上次检查」用它）；
 *   后者**排除** skipped（orchestrator 的 shouldRun 门拿它的 `started_at` 当 lastRunAt）。
 *   ⇒ 这两条**不能**合并成一条。
 *
 * ⭐ `FromRow` 的兜底：`phase` ⇒ `"light"`、`status` ⇒ `"running"`、
 *   `signals_json` ⇒ `"{}"`（列读不出来时）。
 */

import { getMainDb } from '../db';

/** Rust `RecallStatRecord`（snake_case）。 */
export interface RecallStatRecord {
  memory_id: string;
  recall_count: number;
  unique_query_count: number;
  last_recalled_at: string | null;
  im_recall_count: number;
}

/** Rust `DreamRunRecord`（snake_case）。 */
export interface DreamRunRecord {
  id: string;
  started_at: string;
  finished_at: string | null;
  phase: string;
  status: string;
  signals_json: string;
  preimage_json: string | null;
  error: string | null;
}

function opt(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

function str(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

function num(value: unknown, fallback = 0): number {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toRecallStat(r: Record<string, unknown>): RecallStatRecord {
  return {
    memory_id: str(r.memory_id),
    recall_count: num(r.recall_count),
    unique_query_count: num(r.unique_query_count),
    last_recalled_at: opt(r.last_recalled_at),
    im_recall_count: num(r.im_recall_count),
  };
}

function toDreamRun(r: Record<string, unknown>): DreamRunRecord {
  return {
    id: str(r.id),
    started_at: str(r.started_at),
    finished_at: opt(r.finished_at),
    phase: str(r.phase, 'light'),
    status: str(r.status, 'running'),
    signals_json: str(r.signals_json, '{}'),
    preimage_json: opt(r.preimage_json),
    error: opt(r.error),
  };
}

/** `dream_insert_recall_event` —— 追加一条 recall 事件，返回自增 id。 */
export function dreamInsertRecallEvent(args: Record<string, unknown>): number {
  const r = getMainDb()
    .prepare(
      `INSERT INTO memory_recall_events (memory_id, query_hash, query_text, score, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      str(args.memoryId),
      str(args.queryHash),
      str(args.queryText),
      num(args.score),
      str(args.source),
      str(args.now),
    );
  return Number(r.lastInsertRowid ?? 0);
}

/**
 * `dream_recall_stats` —— 按记忆聚合 recall 统计。
 *
 * ⭐ `since`（ISO，**严格大于**）限定窗口；不给 ⇒ 全量。
 */
export function dreamRecallStats(args: Record<string, unknown>): RecallStatRecord[] {
  const since = opt(args.since);
  const sql = since
    ? `SELECT memory_id, COUNT(*) AS recall_count,
              COUNT(DISTINCT query_hash) AS unique_query_count,
              MAX(created_at) AS last_recalled_at,
              SUM(CASE WHEN source = 'im' THEN 1 ELSE 0 END) AS im_recall_count
       FROM memory_recall_events WHERE created_at > ?
       GROUP BY memory_id`
    : `SELECT memory_id, COUNT(*) AS recall_count,
              COUNT(DISTINCT query_hash) AS unique_query_count,
              MAX(created_at) AS last_recalled_at,
              SUM(CASE WHEN source = 'im' THEN 1 ELSE 0 END) AS im_recall_count
       FROM memory_recall_events GROUP BY memory_id`;
  const rows = (since
    ? getMainDb().prepare(sql).all(since)
    : getMainDb().prepare(sql).all()) as Array<Record<string, unknown>>;
  return rows.map(toRecallStat);
}

/** `dream_run_insert` —— 记一次梦境运行。 */
export function dreamRunInsert(args: Record<string, unknown>): void {
  const r = (args.run ?? {}) as Partial<DreamRunRecord>;
  getMainDb()
    .prepare(
      `INSERT INTO dream_runs (id, started_at, finished_at, phase, status, signals_json, preimage_json, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      str(r.id),
      str(r.started_at),
      opt(r.finished_at),
      str(r.phase, 'light'),
      str(r.status, 'running'),
      str(r.signals_json, '{}'),
      opt(r.preimage_json),
      opt(r.error),
    );
}

/** `dream_run_update` —— 按 id 全字段更新（阶段推进 / 完成 / 失败都走这里）。 */
export function dreamRunUpdate(args: Record<string, unknown>): void {
  const r = (args.run ?? {}) as Partial<DreamRunRecord>;
  getMainDb()
    .prepare(
      `UPDATE dream_runs SET finished_at = ?, phase = ?, status = ?,
              signals_json = ?, preimage_json = ?, error = ?
       WHERE id = ?`,
    )
    .run(
      opt(r.finished_at),
      str(r.phase, 'light'),
      str(r.status, 'running'),
      str(r.signals_json, '{}'),
      opt(r.preimage_json),
      opt(r.error),
      str(r.id),
    );
}

/** `dream_run_get` —— 按 id 取一次运行。 */
export function dreamRunGet(args: Record<string, unknown>): DreamRunRecord | null {
  const row = getMainDb()
    .prepare('SELECT * FROM dream_runs WHERE id = ?')
    .get(str(args.id)) as Record<string, unknown> | undefined;
  return row ? toDreamRun(row) : null;
}

/** `dream_run_latest` —— 最近一次（**含** skipped 的 gate 记录）。 */
export function dreamRunLatest(): DreamRunRecord | null {
  const row = getMainDb()
    .prepare('SELECT * FROM dream_runs ORDER BY started_at DESC LIMIT 1')
    .get() as Record<string, unknown> | undefined;
  return row ? toDreamRun(row) : null;
}

/**
 * `dream_run_latest_executed` —— 最近一次**真正执行过**的运行
 * （**排除** `status='skipped'`）。
 */
export function dreamRunLatestExecuted(): DreamRunRecord | null {
  const row = getMainDb()
    .prepare("SELECT * FROM dream_runs WHERE status != 'skipped' ORDER BY started_at DESC LIMIT 1")
    .get() as Record<string, unknown> | undefined;
  return row ? toDreamRun(row) : null;
}
