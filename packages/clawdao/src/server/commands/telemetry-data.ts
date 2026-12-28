/**
 * **遥测 + 数据导出/导入** 的 sidecar 原生实现 —— plan 076 W3。
 *
 * 迁自 Rust `apps/desktop/src-tauri/src/commands/system.rs` 的 5 条：
 *
 * | 命令 | Rust 行号 | 说明 |
 * |---|---|---|
 * | `record_telemetry` | 299 | 写一条遥测 |
 * | `get_telemetry` | 308 | 读遥测（可按 `event_type` 过滤） |
 * | `get_telemetry_stats` | 320 | 遥测统计（时间窗口内） |
 * | `export_data` | 364 | 导出**纯 DB 表**快照（`version = "1.1"`） |
 * | `import_data` | 395 | 把快照**导回** DB |
 *
 * ## ⭐⭐ 字段名**以 Rust 的 serde 配置为准**
 *
 * Tauri v2 只把**命令参数名**改成 camelCase；**结构体字段**仍按该结构体自己的
 * `#[serde(rename_all = ...)]` 走 ⇒ 两套规则并存：
 *
 * | 结构体 | Rust 位置 | `rename_all` | 线上的 JSON 名 |
 * |---|---|---|---|
 * | `TelemetryRecord` | `database/schema.rs:53` | **无** | **snake_case** |
 * | `ClawDaoDataExport` | `commands/system.rs:336` | **无** | **snake_case** |
 *
 * ⇒ 与 `db.ts` / `memory.ts` 的既有实现同款（那两个族也是 snake_case）。
 * ⇒ 顶层命令参数仍是 camelCase（Tauri v2 的规则）：
 *   `event_type` ⇒ `eventType`、`window_hours` ⇒ `windowHours`。
 *
 * ## ⭐ 导入的严格性**照搬 serde**
 *
 * serde 是**先整体反序列化、再执行命令体** ⇒ 任何必填字段缺失 ⇒ **一行都不写**。
 * ⇒ 这里先整体校验（`readSnapshot`）再逐表写入，语义一致：
 *
 * - 必填字段缺失 ⇒ `missing field \`x\``；
 * - `Option<T>` 字段缺失 ⇒ `None`（serde 对 `Option` 的隐式默认）；
 * - `#[serde(default)]` 的 4 个 v2 集合缺失 ⇒ **空数组**（Rust 的 `ClawDaoDataExport`）。
 *
 * ## ⭐ 落库的 SQL 与 Rust 的 `Database::*` 逐条一致
 *
 * 复用 `db.ts` / `memory.ts` 里**已经逐字对齐过 Rust** 的同款实现
 * （`dbSaveAgent` / `dbSaveInstance` / `dbAddLog` / `dbAddMemory` /
 *  `memv2Upsert` / `episodeUpsert` / `scratchpadUpsert` / `mklinkUpsert`），
 * 避免同一段 SQL 出现第二份拷贝。遥测表的写入 Rust 用的是**普通 INSERT**
 * （不是 `OR REPLACE`）⇒ id 重复会撞 UNIQUE 约束 ⇒ 这里同样照搬。
 */

import { getMainDb } from '../db';
import {
  dbAddLog,
  dbAddMemory,
  dbListAgents,
  dbListAllLogs,
  dbListAllMemories,
  dbListAllTelemetry,
  dbListInstances,
  dbSaveAgent,
  dbSaveInstance,
} from './db';
import {
  episodeListAll,
  episodeUpsert,
  memv2ListAll,
  memv2Upsert,
  mklinkUpsert,
  scratchpadUpsert,
} from './memory';
import type {
  AgentRecord,
  InstanceRecord,
  LogRecord,
  MemoryRecord,
  TelemetryRecord,
} from './db';
import type {
  EpisodeRecord,
  MemoryKbLinkRecord,
  MemoryV2Record,
  ScratchpadRecord,
} from './memory';

/* ------------------------------------------------------------------ 类型 */

/**
 * Rust `ClawDaoDataExport`（`commands/system.rs:336`）的逐字镜像 —— **snake_case**。
 *
 * ⭐ 字段名与 Rust **完全一致**（该 struct 没有 `rename_all`）⇒
 *   `response 形状守卫`（`command-arg-contract.test.ts`）会拿它与 Rust 结构体逐字段对账。
 */
export interface ClawDaoDataExport {
  version: string;
  exported_at: string;
  agents: AgentRecord[];
  instances: InstanceRecord[];
  logs: LogRecord[];
  memories: MemoryRecord[];
  telemetry: TelemetryRecord[];
  memories_v2: MemoryV2Record[];
  episodes_v2: EpisodeRecord[];
  scratchpad_v2: ScratchpadRecord[];
  memory_kb_links: MemoryKbLinkRecord[];
}

/** 导入时**校验后**的快照（字段名同 Rust）。 */
interface ImportSnapshot {
  version: string;
  exported_at: string;
  agents: AgentRecord[];
  instances: InstanceRecord[];
  logs: LogRecord[];
  memories: MemoryRecord[];
  telemetry: TelemetryRecord[];
  memories_v2: MemoryV2Record[];
  episodes_v2: EpisodeRecord[];
  scratchpad_v2: ScratchpadRecord[];
  memory_kb_links: MemoryKbLinkRecord[];
}

/** 字段校验的上下文（错误文案要像 Tauri v2 的 `invalid args`）。 */
interface FieldCtx {
  cmd: string;
  arg: string;
  struct: string;
}

/* ------------------------------------------------------------- 内部工具 */

/** Rust `String`（不可空）⇒ 缺失即错。 */
/**
 * 取字符串（**缺失 / null ⇒ fallback**）。
 *
 * ⭐ v1.0.35 —— 补上 `fallback` 参数：本文件原先是 `str(value)` 的**漂移副本**
 * （`commands/memory.ts:111` 才是带 fallback 的那份真值）⇒ 4 处
 * `str(row.x, '[]')` 的第二参被**运行时静默忽略** ⇒ JSON 字段在 NULL 时变成
 * `''` 而不是 `'[]'`（真 bug，不只是类型错）。
 */
function str(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

/** Rust `Option<String>` ⇒ 缺失 / null ⇒ `null`。 */
function optStr(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return String(value);
}

/** Rust `Option<i64>` ⇒ 缺失 / null ⇒ `null`。 */
function optNum(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Tauri v2 的参数校验错误文案：`invalid args \`x\` for command \`y\`: <细节>`。 */
function argError(ctx: FieldCtx, detail: string): Error {
  return new Error(`invalid args \`${ctx.arg}\` for command \`${ctx.cmd}\`: ${detail}`);
}

/** serde 的 `invalid type: ...` 描述。 */
function describeType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'sequence';
  switch (typeof value) {
    case 'string':
      return `string "${value}"`;
    case 'boolean':
      return `boolean \`${value}\``;
    case 'number':
      return Number.isInteger(value)
        ? `integer \`${value}\``
        : `floating point \`${value}\``;
    case 'object':
      return 'map';
    default:
      return 'unknown';
  }
}

/** 必填结构体字段：缺失 ⇒ `missing field`；类型不符 ⇒ `invalid type`。 */
function reqStr(o: Record<string, unknown>, field: string, ctx: FieldCtx): string {
  const v = o[field];
  if (v === undefined || v === null) {
    throw argError(ctx, `missing field \`${field}\``);
  }
  if (typeof v !== 'string') {
    throw argError(ctx, `invalid type: ${describeType(v)}, expected a string`);
  }
  return v;
}

/** `Option<String>` 字段：缺失 ⇒ `null`；类型不符 ⇒ `invalid type`。 */
function optFieldStr(
  o: Record<string, unknown>,
  field: string,
  ctx: FieldCtx,
): string | null {
  const v = o[field];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') {
    throw argError(ctx, `invalid type: ${describeType(v)}, expected a string`);
  }
  return v;
}

/** `Option<i64>` 字段：缺失 ⇒ `null`；类型不符 ⇒ `invalid type`。 */
function optFieldNum(
  o: Record<string, unknown>,
  field: string,
  ctx: FieldCtx,
): number | null {
  const v = o[field];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    throw argError(ctx, `invalid type: ${describeType(v)}, expected i64`);
  }
  return v;
}

/** 必填 `i64` 字段。 */
function reqNum(o: Record<string, unknown>, field: string, ctx: FieldCtx): number {
  const v = o[field];
  if (v === undefined || v === null) {
    throw argError(ctx, `missing field \`${field}\``);
  }
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    throw argError(ctx, `invalid type: ${describeType(v)}, expected i64`);
  }
  return v;
}

/**
 * 必填 `f64` 字段。
 *
 * ⭐ Rust 的 `MemoryV2Record.importance_score` / `.confidence` 与
 *   `EpisodeRecord.importance_score` 是 **f64**（不是 i64）
 *   ⇒ 线上会出现 `0.5` 这种小数 ⇒ 用 i64 的校验会误杀合法快照。
 *   （serde_json 允许整数喂给 f64 ⇒ 这里接受任意有限数字。）
 */
function reqF64(o: Record<string, unknown>, field: string, ctx: FieldCtx): number {
  const v = o[field];
  if (v === undefined || v === null) {
    throw argError(ctx, `missing field \`${field}\``);
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw argError(ctx, `invalid type: ${describeType(v)}, expected f64`);
  }
  return v;
}

/** 必填 `bool` 字段（`TelemetryRecord.success`）。 */
function reqBool(o: Record<string, unknown>, field: string, ctx: FieldCtx): boolean {
  const v = o[field];
  if (v === undefined || v === null) {
    throw argError(ctx, `missing field \`${field}\``);
  }
  if (typeof v !== 'boolean') {
    throw argError(ctx, `invalid type: ${describeType(v)}, expected a boolean`);
  }
  return v;
}

/** 必填结构体（serde 的 `expected struct X`）。 */
function reqObj(
  value: unknown,
  ctx: FieldCtx,
  structName: string,
): Record<string, unknown> {
  if (value === undefined || value === null) {
    throw argError(ctx, `invalid type: ${describeType(value)}, expected struct ${structName}`);
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw argError(ctx, `invalid type: ${describeType(value)}, expected struct ${structName}`);
  }
  return value as Record<string, unknown>;
}

/** 必填 `Vec<T>`。 */
function reqVec(o: Record<string, unknown>, field: string, ctx: FieldCtx): unknown[] {
  const v = o[field];
  if (v === undefined || v === null) {
    throw argError(ctx, `missing field \`${field}\``);
  }
  if (!Array.isArray(v)) {
    throw argError(ctx, `invalid type: ${describeType(v)}, expected a sequence`);
  }
  return v;
}

/** `#[serde(default)]` 的 `Vec<T>` ⇒ 缺失 ⇒ 空数组。 */
function optVec(o: Record<string, unknown>, field: string, ctx: FieldCtx): unknown[] {
  const v = o[field];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) {
    throw argError(ctx, `invalid type: ${describeType(v)}, expected a sequence`);
  }
  return v;
}

/* ------------------------------------------------- 逐条记录的字段校验 */

function readAgent(value: unknown, ctx: FieldCtx): AgentRecord {
  const o = reqObj(value, ctx, 'AgentRecord');
  return {
    id: reqStr(o, 'id', ctx),
    agent_type: reqStr(o, 'agent_type', ctx),
    name: reqStr(o, 'name', ctx),
    display_name: reqStr(o, 'display_name', ctx),
    description: reqStr(o, 'description', ctx),
    version: reqStr(o, 'version', ctx),
    author: reqStr(o, 'author', ctx),
    tags: reqStr(o, 'tags', ctx),
    installed_at: reqStr(o, 'installed_at', ctx),
  };
}

function readInstance(value: unknown, ctx: FieldCtx): InstanceRecord {
  const o = reqObj(value, ctx, 'InstanceRecord');
  return {
    id: reqStr(o, 'id', ctx),
    agent_id: reqStr(o, 'agent_id', ctx),
    status: reqStr(o, 'status', ctx),
    pid: optFieldNum(o, 'pid', ctx),
    port: optFieldNum(o, 'port', ctx),
    started_at: optFieldStr(o, 'started_at', ctx),
    stopped_at: optFieldStr(o, 'stopped_at', ctx),
    config_json: reqStr(o, 'config_json', ctx),
  };
}

function readLog(value: unknown, ctx: FieldCtx): LogRecord {
  const o = reqObj(value, ctx, 'LogRecord');
  return {
    id: reqStr(o, 'id', ctx),
    instance_id: reqStr(o, 'instance_id', ctx),
    log_type: reqStr(o, 'log_type', ctx),
    content: reqStr(o, 'content', ctx),
    created_at: reqStr(o, 'created_at', ctx),
  };
}

function readMemory(value: unknown, ctx: FieldCtx): MemoryRecord {
  const o = reqObj(value, ctx, 'MemoryRecord');
  return {
    id: reqStr(o, 'id', ctx),
    content: reqStr(o, 'content', ctx),
    embedding_json: optFieldStr(o, 'embedding_json', ctx),
    metadata_json: reqStr(o, 'metadata_json', ctx),
    created_at: reqStr(o, 'created_at', ctx),
  };
}

function readTelemetry(value: unknown, ctx: FieldCtx): TelemetryRecord {
  const o = reqObj(value, ctx, 'TelemetryRecord');
  return {
    id: reqStr(o, 'id', ctx),
    event_type: reqStr(o, 'event_type', ctx),
    entity_id: reqStr(o, 'entity_id', ctx),
    entity_type: reqStr(o, 'entity_type', ctx),
    success: reqBool(o, 'success', ctx),
    duration_ms: optFieldNum(o, 'duration_ms', ctx),
    error: optFieldStr(o, 'error', ctx),
    metadata_json: reqStr(o, 'metadata_json', ctx),
    created_at: reqStr(o, 'created_at', ctx),
  };
}

function readMemoryV2(value: unknown, ctx: FieldCtx): MemoryV2Record {
  const o = reqObj(value, ctx, 'MemoryV2Record');
  return {
    id: reqStr(o, 'id', ctx),
    mem_type: reqStr(o, 'mem_type', ctx),
    priority: reqStr(o, 'priority', ctx),
    scope: reqStr(o, 'scope', ctx),
    scope_owner: optFieldStr(o, 'scope_owner', ctx),
    content: reqStr(o, 'content', ctx),
    subject: optFieldStr(o, 'subject', ctx),
    predicate: optFieldStr(o, 'predicate', ctx),
    tags_json: reqStr(o, 'tags_json', ctx),
    source: reqStr(o, 'source', ctx),
    kb_source_ids_json: reqStr(o, 'kb_source_ids_json', ctx),
    kb_source_summaries_json: reqStr(o, 'kb_source_summaries_json', ctx),
    importance_score: reqF64(o, 'importance_score', ctx),
    confidence: reqF64(o, 'confidence', ctx),
    access_count: reqNum(o, 'access_count', ctx),
    last_accessed_at: optFieldStr(o, 'last_accessed_at', ctx),
    created_at: reqStr(o, 'created_at', ctx),
    updated_at: reqStr(o, 'updated_at', ctx),
    expires_at: optFieldStr(o, 'expires_at', ctx),
    superseded_by: optFieldStr(o, 'superseded_by', ctx),
    promoted_at: optFieldStr(o, 'promoted_at', ctx),
  };
}

function readEpisode(value: unknown, ctx: FieldCtx): EpisodeRecord {
  const o = reqObj(value, ctx, 'EpisodeRecord');
  return {
    id: reqStr(o, 'id', ctx),
    session_id: reqStr(o, 'session_id', ctx),
    summary: reqStr(o, 'summary', ctx),
    goal: reqStr(o, 'goal', ctx),
    outcome: reqStr(o, 'outcome', ctx),
    action_nodes_json: reqStr(o, 'action_nodes_json', ctx),
    entities_json: reqStr(o, 'entities_json', ctx),
    tools_used_json: reqStr(o, 'tools_used_json', ctx),
    linked_memory_ids_json: reqStr(o, 'linked_memory_ids_json', ctx),
    linked_kb_ids_json: reqStr(o, 'linked_kb_ids_json', ctx),
    tags_json: reqStr(o, 'tags_json', ctx),
    importance_score: reqF64(o, 'importance_score', ctx),
    access_count: reqNum(o, 'access_count', ctx),
    started_at: reqStr(o, 'started_at', ctx),
    ended_at: reqStr(o, 'ended_at', ctx),
  };
}

function readScratchpad(value: unknown, ctx: FieldCtx): ScratchpadRecord {
  const o = reqObj(value, ctx, 'ScratchpadRecord');
  return {
    id: reqStr(o, 'id', ctx),
    scope: reqStr(o, 'scope', ctx),
    scope_owner: optFieldStr(o, 'scope_owner', ctx),
    content: reqStr(o, 'content', ctx),
    active_projects_json: reqStr(o, 'active_projects_json', ctx),
    current_focus: reqStr(o, 'current_focus', ctx),
    open_questions_json: reqStr(o, 'open_questions_json', ctx),
    next_steps_json: reqStr(o, 'next_steps_json', ctx),
    updated_at: reqStr(o, 'updated_at', ctx),
  };
}

function readKbLink(value: unknown, ctx: FieldCtx): MemoryKbLinkRecord {
  const o = reqObj(value, ctx, 'MemoryKbLinkRecord');
  return {
    memory_id: reqStr(o, 'memory_id', ctx),
    kb_id: reqStr(o, 'kb_id', ctx),
    doc_id: reqStr(o, 'doc_id', ctx),
    chunk_ids_json: reqStr(o, 'chunk_ids_json', ctx),
    relationship: reqStr(o, 'relationship', ctx),
    summary: reqStr(o, 'summary', ctx),
    last_verified_at: reqStr(o, 'last_verified_at', ctx),
  };
}

/** 整体反序列化 `ClawDaoDataExport`（serde 的语义：整体成功才继续）。 */
function readSnapshot(value: unknown, ctx: FieldCtx): ImportSnapshot {
  const o = reqObj(value, ctx, 'ClawDaoDataExport');
  return {
    version: reqStr(o, 'version', ctx),
    exported_at: reqStr(o, 'exported_at', ctx),
    agents: reqVec(o, 'agents', ctx).map((v) => readAgent(v, ctx)),
    instances: reqVec(o, 'instances', ctx).map((v) => readInstance(v, ctx)),
    logs: reqVec(o, 'logs', ctx).map((v) => readLog(v, ctx)),
    memories: reqVec(o, 'memories', ctx).map((v) => readMemory(v, ctx)),
    telemetry: reqVec(o, 'telemetry', ctx).map((v) => readTelemetry(v, ctx)),
    // ↓ 这 4 个在 Rust 侧带 `#[serde(default)]` ⇒ 缺失按空数组处理
    memories_v2: optVec(o, 'memories_v2', ctx).map((v) => readMemoryV2(v, ctx)),
    episodes_v2: optVec(o, 'episodes_v2', ctx).map((v) => readEpisode(v, ctx)),
    scratchpad_v2: optVec(o, 'scratchpad_v2', ctx).map((v) => readScratchpad(v, ctx)),
    memory_kb_links: optVec(o, 'memory_kb_links', ctx).map((v) => readKbLink(v, ctx)),
  };
}

/* ---------------------------------------------------------------- 遥测 3 条 */

/**
 * `record_telemetry` —— 写一条遥测。
 *
 * Rust：`db.insert_telemetry(&record)` ⇒ **普通 INSERT**（id 重复 ⇒ UNIQUE 约束报错）。
 */
export function recordTelemetry(args: Record<string, unknown>): void {
  const ctx: FieldCtx = { cmd: 'record_telemetry', arg: 'record', struct: 'TelemetryRecord' };
  const rec = readTelemetry(args.record, ctx);
  getMainDb()
    .prepare(
      `INSERT INTO telemetry
         (id, event_type, entity_id, entity_type, success, duration_ms, error, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      rec.id,
      rec.event_type,
      rec.entity_id,
      rec.entity_type,
      rec.success ? 1 : 0,
      rec.duration_ms,
      rec.error,
      rec.metadata_json,
      rec.created_at,
    );
}

/**
 * `get_telemetry` —— 读遥测。
 *
 * Rust：`event_type` 是 `Option<String>`
 * ⇒ `None` ⇒ **不过滤**；`Some(et)` ⇒ `WHERE event_type = ?`。
 * 排序恒为 `created_at DESC`（新的在前），`limit` 必填。
 */
export function getTelemetry(args: Record<string, unknown>): TelemetryRecord[] {
  const eventType = args.eventType === undefined || args.eventType === null
    ? null
    : String(args.eventType);
  const limit = args.limit === undefined || args.limit === null ? 0 : Number(args.limit);
  const rows = (
    eventType === null
      ? getMainDb()
          .prepare('SELECT * FROM telemetry ORDER BY created_at DESC LIMIT ?')
          .all(limit)
      : getMainDb()
          .prepare(
            'SELECT * FROM telemetry WHERE event_type = ? ORDER BY created_at DESC LIMIT ?',
          )
          .all(eventType, limit)
  ) as Array<Record<string, unknown>>;
  return rows.map(
    (r): TelemetryRecord => ({
      id: str(r.id),
      event_type: str(r.event_type),
      entity_id: str(r.entity_id),
      entity_type: str(r.entity_type),
      success: Number(r.success ?? 0) !== 0,
      duration_ms: optNum(r.duration_ms),
      error: optStr(r.error),
      metadata_json: str(r.metadata_json),
      created_at: str(r.created_at),
    }),
  );
}

/**
 * `get_telemetry_stats` —— 遥测统计。
 *
 * Rust 返回 `(i64, i64, Option<f64>)` ⇒ serde 序列化成 **JSON 数组**
 * `[total, success_count, avg_duration]`（前端也是按数组解构的）。
 *
 * 窗口判据与 Rust 同款 SQL：`created_at >= datetime('now', ? || ' hours')`，
 * 且绑定的是 **-window_hours**（Rust 里是 `.bind(-window_hours)`）。
 *
 * ⭐ 与 Rust 的一处**刻意**差异：Rust 在窗口内**一行都没有**时，
 * `SUM` / `AVG` 是 NULL ⇒ sqlx 解码失败 ⇒ 命令报错；前端 `.catch` 兜底成 0。
 * 这里直接给出 `[0, 0, null]` ⇒ **前端看到的结果与 Rust 完全一致**。
 */
export function getTelemetryStats(args: Record<string, unknown>): [number, number, number | null] {
  const eventType = args.eventType === undefined || args.eventType === null
    ? ''
    : String(args.eventType);
  const windowHours = args.windowHours === undefined || args.windowHours === null
    ? 0
    : Number(args.windowHours);
  const row = getMainDb()
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) AS success_count,
              AVG(duration_ms) AS avg_duration
         FROM telemetry
        WHERE event_type = ? AND created_at >= datetime('now', ? || ' hours')`,
    )
    .get(eventType, -windowHours) as Record<string, unknown> | undefined;
  const total = Number(row?.total ?? 0);
  const successCount = Number(row?.success_count ?? 0);
  const avg = row?.avg_duration === undefined || row?.avg_duration === null
    ? null
    : Number(row.avg_duration);
  return [total, successCount, Number.isFinite(avg) ? avg : null];
}

/* ------------------------------------------------------------ 导出 / 导入 */

/**
 * Rust `chrono::Utc::now().to_rfc3339()` 的形状：**9 位纳秒 + `+00:00` 偏移**。
 *
 * ⚠️ chrono 的 `SecondsFormat::AutoSi` 绝大多数情况输出 9 位；
 *   JS 只有毫秒精度 ⇒ 后 6 位补 0（时刻本身仍精确到毫秒）。
 */
function nowRfc3339(): string {
  const iso = new Date().toISOString(); // 2026-10-22T02:10:00.123Z
  return `${iso.slice(0, -1)}000000+00:00`; // 2026-10-22T02:10:00.123000000+00:00
}

/** Rust `scratchpad_list_all` 的等价物：`SELECT * FROM scratchpad_v2`（**无 ORDER BY**）。 */
function scratchpadListAll(): ScratchpadRecord[] {
  const rows = getMainDb().prepare('SELECT * FROM scratchpad_v2').all() as Array<
    Record<string, unknown>
  >;
  return rows.map(
    (r): ScratchpadRecord => ({
      id: str(r.id),
      scope: str(r.scope),
      scope_owner: optStr(r.scope_owner),
      content: str(r.content),
      active_projects_json: str(r.active_projects_json, '[]'),
      current_focus: str(r.current_focus),
      open_questions_json: str(r.open_questions_json, '[]'),
      next_steps_json: str(r.next_steps_json, '[]'),
      updated_at: str(r.updated_at),
    }),
  );
}

/** Rust `mklink_list_all` 的等价物：`SELECT * FROM memory_kb_links`（**无 ORDER BY**）。 */
function mklinkListAll(): MemoryKbLinkRecord[] {
  const rows = getMainDb().prepare('SELECT * FROM memory_kb_links').all() as Array<
    Record<string, unknown>
  >;
  return rows.map(
    (r): MemoryKbLinkRecord => ({
      memory_id: str(r.memory_id),
      kb_id: str(r.kb_id),
      doc_id: str(r.doc_id),
      chunk_ids_json: str(r.chunk_ids_json, '[]'),
      relationship: str(r.relationship),
      summary: str(r.summary),
      last_verified_at: str(r.last_verified_at),
    }),
  );
}

/**
 * `export_data` —— 导出**纯 DB 表**快照（不是文件打包）。
 *
 * 读的 9 张表与 Rust 的 `export_data` 一一对应（排序也照搬）：
 *
 * | 表 | Rust | 排序 |
 * |---|---|---|
 * | `agents` | `list_agents` | `installed_at DESC` |
 * | `instances` | `list_instances` | `started_at DESC` |
 * | `logs` | `list_all_logs` | `created_at ASC` |
 * | `memories` | `list_all_memories` | `created_at ASC` |
 * | `telemetry` | `list_all_telemetry` | `created_at ASC` |
 * | `memories_v2` | `memv2_list_all` | `updated_at DESC`（且只含「活着的行」） |
 * | `episodes_v2` | `episode_list_all` | `ended_at DESC` |
 * | `scratchpad_v2` | `scratchpad_list_all` | 无 |
 * | `memory_kb_links` | `mklink_list_all` | 无 |
 */
export function exportData(): ClawDaoDataExport {
  return {
    version: '1.1',
    exported_at: nowRfc3339(),
    agents: dbListAgents(),
    instances: dbListInstances(),
    logs: dbListAllLogs(),
    memories: dbListAllMemories(),
    telemetry: dbListAllTelemetry(),
    memories_v2: memv2ListAll(),
    episodes_v2: episodeListAll(),
    scratchpad_v2: scratchpadListAll(),
    memory_kb_links: mklinkListAll(),
  };
}

/**
 * `import_data` —— 把快照**导回** DB。
 *
 * Rust 的写入顺序（也是外键需要的顺序）：
 * `agents` ⇒ `instances` ⇒ `logs` ⇒ `memories` ⇒ `telemetry`
 * ⇒ `memories_v2` ⇒ `episodes_v2` ⇒ `scratchpad_v2` ⇒ `memory_kb_links`。
 *
 * ⭐ 与 Rust 一致的两处「反直觉」行为（**照搬**，不是笔误）：
 * - `agents` 的 INSERT **不含** `installed_at` ⇒ 导入后该列取 DB 默认值（当前时间）；
 * - `logs` / `telemetry` 用**普通 INSERT** ⇒ 同 id 已在库里会撞 UNIQUE 约束。
 */
export function importData(args: Record<string, unknown>): void {
  const ctx: FieldCtx = { cmd: 'import_data', arg: 'data', struct: 'ClawDaoDataExport' };
  const snap = readSnapshot(args.data, ctx);

  for (const agent of snap.agents) dbSaveAgent({ agent });
  for (const instance of snap.instances) dbSaveInstance({ instance });
  for (const log of snap.logs) dbAddLog({ log });
  for (const memory of snap.memories) dbAddMemory({ memory });
  for (const record of snap.telemetry) insertTelemetry(record);
  for (const memory of snap.memories_v2) memv2Upsert({ memory });
  for (const episode of snap.episodes_v2) episodeUpsert({ episode });
  for (const scratchpad of snap.scratchpad_v2) scratchpadUpsert({ scratchpad });
  for (const link of snap.memory_kb_links) mklinkUpsert({ link });
}

/**
 * 遥测表的写入 —— Rust `Database::insert_telemetry` 的等价物。
 *
 * ⭐ 普通 `INSERT`（**不是** `OR REPLACE`）⇒ id 重复 ⇒ UNIQUE 约束报错（与 Rust 一致）。
 */
function insertTelemetry(record: TelemetryRecord): void {
  getMainDb()
    .prepare(
      `INSERT INTO telemetry
         (id, event_type, entity_id, entity_type, success, duration_ms, error, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.id,
      record.event_type,
      record.entity_id,
      record.entity_type,
      record.success ? 1 : 0,
      record.duration_ms,
      record.error,
      record.metadata_json,
      record.created_at,
    );
}
