/**
 * `task_*` 族命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 覆盖 6 条命令：
 * `task_submit` · `task_cancel` · `task_get` ·
 * `task_list` · `task_delete` · `task_run_real_avatar_synthesis`
 *
 * ## 契约逐字对齐 Rust `task/`（mod.rs / runner.rs / schema.rs）
 *
 * ⭐ `LocalAiTask` 带 `#[serde(rename_all = "camelCase")]` ⇒
 *   字段是 **camelCase**（`bizType` / `modelKey` / `statusMsg` /
 *   `startTime` / `endTime`）。
 * ⭐ `TaskFilter` 同样 camelCase（`modelKey` / `status`）。
 * ⭐ 命令参数也是 camelCase：`task` / `id` / `filter` / `param`。
 *
 * ## 存储
 *
 * `local_ai_tasks` 表**已经在共享 schema 里** ⇒ 直接读写主库，
 * 桌面端与浏览器端看到**同一批任务**。
 *
 * ## ⭐ 与 Rust 版的差异（**已登记 plan 076 §3.6**）
 *
 * Rust 的 `TaskRunner` 还负责**驱动**任务（`start_task` /
 * `update_progress` / `complete_task`），实际执行由 `task/poller.rs`
 * 打模型服务（`http://127.0.0.1:<model_port>…`）完成。
 *
 * sidecar 这一侧实现的是**同一套状态机 + 同一张表**，
 * 但**驱动**那一环留给 aigc 族（模型服务）与调度器：
 * ⇒ 提交的任务会停在 `pending`，直到有东西把它推进到 `running`。
 * ⭐ 这是**如实**的行为，不是「假装在跑」。
 */

import { randomUUID } from 'crypto';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';

/* ------------------------------------------------------------------ 类型 */

/** 前端 `TaskBizType`。 */
export type TaskBizType =
  | 'realAvatarTrain'
  | 'realAvatarSynthesis'
  | 'soundTts'
  | 'soundClone'
  | 'videoGen'
  | 'asr'
  | 'autoEdit'
  | 'publish';

/** 前端 `TaskStatus`（= Rust `TaskStatus::as_str()`）。 */
export type TaskStatus = 'pending' | 'running' | 'success' | 'fail' | 'cancelled';

/** Rust `LocalAiTask`（camelCase）。 */
export interface LocalAiTask {
  id: string;
  bizType: TaskBizType;
  modelKey: string;
  status: TaskStatus;
  param: Record<string, unknown>;
  result?: Record<string, unknown>;
  progress: number;
  statusMsg?: string;
  startTime?: string;
  endTime?: string;
}

/** Rust `TaskFilter`（camelCase）。 */
export interface TaskFilter {
  modelKey?: string;
  status?: TaskStatus;
}

/** 数据库行（snake_case）。 */
interface TaskRow {
  id: string;
  biz_type: string;
  model_key: string;
  status: string;
  param_json: string;
  result_json: string | null;
  progress: number;
  status_msg: string | null;
  start_time: string | null;
  end_time: string | null;
}

function parseJson(raw: string | null): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
    return undefined;
  } catch {
    return undefined;
  }
}

function toTask(row: TaskRow): LocalAiTask {
  return {
    id: row.id,
    bizType: row.biz_type as TaskBizType,
    modelKey: row.model_key,
    status: row.status as TaskStatus,
    param: parseJson(row.param_json) ?? {},
    result: parseJson(row.result_json),
    progress: row.progress,
    statusMsg: row.status_msg ?? undefined,
    startTime: row.start_time ?? undefined,
    endTime: row.end_time ?? undefined,
  };
}

/** 合法的任务状态（Rust `TaskStatus` 的 5 个取值）。 */
const VALID_STATUSES: TaskStatus[] = ['pending', 'running', 'success', 'fail', 'cancelled'];

/* ------------------------------------------------------------ 命令实现 */

/**
 * `task_submit` —— 提交一个任务。
 *
 * ⭐ 与 Rust 一致：**强制** `status = 'pending'`、`progress = 0`
 *   （调用方传什么都不作数）⇒ 不会出现「一提交就是 success」。
 */
export function taskSubmit(args: Record<string, unknown>): string {
  const task = (args.task ?? {}) as Partial<LocalAiTask>;
  const id = String(task.id ?? '').trim() || `task-${randomUUID()}`;
  const bizType = String(task.bizType ?? '').trim();
  if (bizType.length === 0) {
    throw new Error('bizType 不能为空');
  }
  const modelKey = String(task.modelKey ?? '').trim();
  if (modelKey.length === 0) {
    throw new Error('modelKey 不能为空');
  }
  const ts = nowRfc3339();
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO local_ai_tasks
         (id, biz_type, model_key, status, param_json, result_json, progress,
          status_msg, start_time, end_time, created_at)
       VALUES (?, ?, ?, 'pending', ?, NULL, 0, ?, NULL, NULL, ?)`,
    )
    .run(
      id,
      bizType,
      modelKey,
      JSON.stringify(task.param ?? {}),
      task.statusMsg ?? null,
      ts,
    );
  return id;
}

/**
 * `task_cancel` —— 取消一个任务。
 *
 * ⭐ 语义（照搬 Rust `runner.cancel`）：已**结束**的任务（success / fail）
 *   **不能改**；只在 `pending` / `running` 时置 `cancelled`。
 */
export function taskCancel(args: Record<string, unknown>): void {
  const id = String(args.id ?? '');
  const db = getMainDb();
  const row = db
    .prepare('SELECT status FROM local_ai_tasks WHERE id = ?')
    .get(id) as unknown as { status: string } | undefined;
  if (!row) {
    // 取消不存在的任务 ⇒ 幂等成功（Rust 侧 `cancel` 找不到时也是安静返回）
    return;
  }
  if (row.status === 'success' || row.status === 'fail' || row.status === 'cancelled') {
    return;
  }
  db.prepare(
    `UPDATE local_ai_tasks
        SET status = 'cancelled', status_msg = ?, end_time = ?
      WHERE id = ?`,
  ).run('已取消', nowRfc3339(), id);
}

/** `task_get` —— 按 id 取一个任务（没有 ⇒ null）。 */
export function taskGet(args: Record<string, unknown>): LocalAiTask | null {
  const id = String(args.id ?? '');
  const row = getMainDb()
    .prepare('SELECT * FROM local_ai_tasks WHERE id = ?')
    .get(id) as unknown as TaskRow | undefined;
  return row ? toTask(row) : null;
}

/**
 * `task_list` —— 列出任务（可按 modelKey / status 过滤，`created_at DESC`）。
 *
 * ⭐ 排序照搬 Rust `database/mod.rs::list_tasks`：`ORDER BY created_at DESC`。
 */
export function taskList(args: Record<string, unknown>): LocalAiTask[] {
  const filter = (args.filter ?? {}) as TaskFilter;
  const clauses: string[] = [];
  const params: unknown[] = [];
  // ⚠️ 前端可能传空串当「不过滤」（`filter: { status: '' }`）⇒ 一律当缺省。
  const modelKey = filter.modelKey ? String(filter.modelKey) : '';
  const status = filter.status ? String(filter.status) : '';
  if (modelKey.length > 0) {
    clauses.push('model_key = ?');
    params.push(modelKey);
  }
  if (status.length > 0) {
    clauses.push('status = ?');
    params.push(status);
  }
  const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
  const rows = getMainDb()
    .prepare(`SELECT * FROM local_ai_tasks${where} ORDER BY created_at DESC`)
    .all(...(params as never[])) as unknown as TaskRow[];
  return rows.map(toTask);
}

/** `task_delete` —— 删一个任务（幂等）。 */
export function taskDelete(args: Record<string, unknown>): void {
  const id = String(args.id ?? '');
  getMainDb().prepare('DELETE FROM local_ai_tasks WHERE id = ?').run(id);
}

/**
 * `task_run_real_avatar_synthesis` —— 提交一个「真实形象合成」任务。
 *
 * ⭐ 逐字照搬 Rust `task/mod.rs`：
 *   - id 形如 `task-<uuid>`
 *   - `bizType = 'realAvatarSynthesis'`
 *   - `modelKey = 'duix-avatar'`
 *   - `status = 'pending'`
 *   - `statusMsg = 'Waiting to start...'`
 */
export function taskRunRealAvatarSynthesis(args: Record<string, unknown>): string {
  const param = args.param ?? {};
  const id = `task-${randomUUID()}`;
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO local_ai_tasks
         (id, biz_type, model_key, status, param_json, result_json, progress,
          status_msg, start_time, end_time, created_at)
       VALUES (?, 'realAvatarSynthesis', 'duix-avatar', 'pending', ?, NULL, 0,
               'Waiting to start...', NULL, NULL, ?)`,
    )
    .run(id, JSON.stringify(param), nowRfc3339());
  return id;
}

/** 供调度器使用：把任务推进到某个状态（**不是**前端命令）。 */
export function updateTaskStatus(
  id: string,
  status: TaskStatus,
  progress: number,
  statusMsg?: string,
  result?: Record<string, unknown>,
): boolean {
  if (!VALID_STATUSES.includes(status)) {
    throw new Error(`未知任务状态：${status}`);
  }
  const db = getMainDb();
  const ts = nowRfc3339();
  const isEnd = status === 'success' || status === 'fail' || status === 'cancelled';
  const r = db
    .prepare(
      `UPDATE local_ai_tasks
          SET status = ?,
              progress = ?,
              status_msg = COALESCE(?, status_msg),
              result_json = COALESCE(?, result_json),
              start_time = COALESCE(start_time, CASE WHEN ? = 'running' THEN ? END),
              end_time   = CASE WHEN ? THEN ? ELSE end_time END
        WHERE id = ?`,
    )
    .run(
      status,
      Math.max(0, Math.min(100, progress)),
      statusMsg ?? null,
      result === undefined ? null : JSON.stringify(result),
      status,
      ts,
      isEnd ? 1 : 0,
      ts,
      id,
    );
  return r.changes > 0;
}
