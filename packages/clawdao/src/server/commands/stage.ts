/**
 * `stage_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/stage.rs`
 *
 * | 命令 | 说明 |
 * |---|---|
 * | `stage_get` | 取当前舞台（**没有就自动建一个**） |
 * | `stage_update` | 改舞台（没传的字段保留旧值） |
 * | `stage_set_mode` | 切舞台模式（并广播 `stage:mode-changed` 事件） |
 *
 * ⭐ 字段名是 **camelCase**（`StageResponse` 带 `rename_all = "camelCase"`）。
 * ⭐ `employee_ids` / `employee_positions` 在**接口上是 JSON 值**、
 *   在**库里是 JSON 字符串**（Rust：写 `v.to_string()`、读 `serde_json::from_str`）。
 * ⭐ **默认舞台的自动创建**（`get_or_create_default_stage`）：没有舞台时
 *   **连带建一个默认场景**（「默认场景」/ lighting=`default`）⇒ 这条不能省，
 *   否则前端在空库上会拿不到舞台。
 */

import { randomUUID } from 'crypto';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';

type Row = Record<string, string | number | null>;

/** Rust `StageResponse`（camelCase）。 */
export interface StageResponse {
  id: string;
  stageMode: string | null;
  activeSceneId: string | null;
  employeeIds: unknown;
  employeePositions: unknown;
  createdAt: string;
  updatedAt: string;
}

function opt(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

function str(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

/** JSON 值 → 库里的字符串（`null` / `undefined` ⇒ NULL）。 */
function jsonToDb(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

/** 库里的字符串 → JSON 值（Rust 的 `serde_json::from_str` ⇒ 解析失败 ⇒ None）。 */
function jsonFromDb(raw: unknown): unknown {
  if (raw === undefined || raw === null) return null;
  const s = String(raw);
  if (s.length === 0) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function toResponse(r: Row): StageResponse {
  return {
    id: str(r.id),
    stageMode: opt(r.stage_mode),
    activeSceneId: opt(r.active_scene_id),
    employeeIds: jsonFromDb(r.employee_ids),
    employeePositions: jsonFromDb(r.employee_positions),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

const STAGE_COLUMNS = [
  'id',
  'stage_mode',
  'active_scene_id',
  'employee_ids',
  'employee_positions',
  'created_at',
  'updated_at',
];

function upsertStage(row: Row): void {
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO stages (${STAGE_COLUMNS.join(', ')}) ` +
        `VALUES (${STAGE_COLUMNS.map(() => '?').join(', ')})`,
    )
    .run(...(STAGE_COLUMNS.map((c) => row[c] ?? null) as never[]));
}

/**
 * ⭐ 取当前舞台；**没有就自动建一个**（连带建默认场景）。
 *
 * 照搬 Rust 的 `get_or_create_default_stage`：
 * - 列表里第一条就是它（`ORDER BY created_at ASC`）
 * - 没有 ⇒ 建一个默认场景（「默认场景」/ lighting=`default`）+ 一个舞台
 */
function getOrCreateDefaultStage(): Row {
  const db = getMainDb();
  const stages = db
    .prepare('SELECT * FROM stages ORDER BY created_at ASC')
    .all() as Row[];
  if (stages.length > 0) return stages[0];

  const now = nowRfc3339();
  const sceneId = randomUUID();
  const stageId = randomUUID();

  db.prepare(
    `INSERT OR REPLACE INTO scenes
       (id, name, background, lighting, scene_gallery, active_scene_item_id,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(sceneId, '默认场景', null, 'default', null, null, now, now);

  const stage: Row = {
    id: stageId,
    stage_mode: 'chat', // ⭐ Rust 侧默认舞台用的是 "chat"（不是 "single"）
    active_scene_id: sceneId,
    employee_ids: '[]',
    employee_positions: '{}',
    created_at: now,
    updated_at: now,
  };
  upsertStage(stage);
  return stage;
}

/** `stage_get` —— 取当前舞台（没有就建一个）。 */
export function stageGet(): StageResponse {
  return toResponse(getOrCreateDefaultStage());
}

/**
 * `stage_update` —— 改舞台。
 *
 * ⭐ 没传的字段**保留旧值**；`employee_ids` / `employee_positions`
 *   是 JSON 值 ⇒ 存成 JSON 字符串。
 */
export function stageUpdate(args: Record<string, unknown>): StageResponse {
  const existing = getOrCreateDefaultStage();
  const now = nowRfc3339();

  const stageMode =
    args.stageMode === undefined || args.stageMode === null
      ? opt(existing.stage_mode)
      : String(args.stageMode);
  const activeSceneId =
    args.activeSceneId === undefined || args.activeSceneId === null
      ? opt(existing.active_scene_id)
      : String(args.activeSceneId);
  const employeeIds =
    jsonToDb(args.employeeIds) ?? opt(existing.employee_ids);
  const employeePositions =
    jsonToDb(args.employeePositions) ?? opt(existing.employee_positions);

  const row: Row = {
    id: str(existing.id),
    stage_mode: stageMode,
    active_scene_id: activeSceneId,
    employee_ids: employeeIds,
    employee_positions: employeePositions,
    created_at: str(existing.created_at),
    updated_at: now,
  };
  upsertStage(row);
  return toResponse(row);
}

/**
 * `stage_set_mode` —— 切模式（并广播 `stage:mode-changed`）。
 *
 * ⭐ Rust 侧用 `app.emit(...)` 广播事件；sidecar 没有 Tauri 的事件系统 ⇒
 *   ⭐ 这里**不广播**（渲染层改用轮询/命令返回值）—— 记在 plan 的差异清单里。
 */
export function stageSetMode(args: Record<string, unknown>): StageResponse {
  const existing = getOrCreateDefaultStage();
  const now = nowRfc3339();
  const mode = str(args.mode);
  const newSceneId =
    args.activeSceneId === undefined || args.activeSceneId === null
      ? opt(existing.active_scene_id)
      : String(args.activeSceneId);

  const row: Row = {
    id: str(existing.id),
    stage_mode: mode,
    active_scene_id: newSceneId,
    employee_ids: opt(existing.employee_ids),
    employee_positions: opt(existing.employee_positions),
    created_at: str(existing.created_at),
    updated_at: now,
  };
  upsertStage(row);
  return toResponse(row);
}
