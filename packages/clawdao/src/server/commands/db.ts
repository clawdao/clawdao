/**
 * `db_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 覆盖 8 张表 / 33 条命令
 *
 * | 表 | 命令 |
 * |---|---|
 * | `agents` | save / list / delete |
 * | `instances` | save / list / clear |
 * | `logs` | add / get(按实例) / list_all / clear |
 * | `memories` | add / search / list_all / clear |
 * | `telemetry` | list_all / clear |
 * | `real_avatar_models` | save / list / get / delete |
 * | `voice_entries` | save / update / get / list / delete / search / list_by_source |
 * | `tts_history` | save / update / get / list / delete / search |
 *
 * ## ⭐⭐ 这一族里**字段命名混用**（照搬 Rust，不「统一」）
 *
 * | record | 命名 |
 * |---|---|
 * | Agent / Instance / Log / Memory / Telemetry / RealAvatarModel | **snake_case** |
 * | VoiceEntry / TtsHistory | **camelCase**（Rust 侧有 `rename_all = "camelCase"`） |
 *
 * ⇒ 同一个 `db_` 族里两种风格并存 —— 改任何一边都会让前端读不到字段。
 *
 * ## ⭐ `insert_instance` 的「先保一个 agent」
 *
 * Rust 侧先 `INSERT OR IGNORE INTO agents …`（占位 agent）⇒ 因为
 * `instances.agent_id` 有外键约束 ⇒ 不先占位就插不进 instance。
 * ⇒ 这里**照搬**（否则插 instance 会报外键错误）。
 */

import { getMainDb } from '../db';

/* ------------------------------------------------------------------ 类型 */

/** Rust `AgentRecord`（snake_case）。 */
export interface AgentRecord {
  id: string;
  agent_type: string;
  name: string;
  display_name: string;
  description: string;
  version: string;
  author: string;
  tags: string;
  installed_at: string;
}

/** Rust `InstanceRecord`（snake_case）。 */
export interface InstanceRecord {
  id: string;
  agent_id: string;
  status: string;
  pid: number | null;
  port: number | null;
  started_at: string | null;
  stopped_at: string | null;
  config_json: string;
}

/** Rust `LogRecord`（snake_case）。 */
export interface LogRecord {
  id: string;
  instance_id: string;
  log_type: string;
  content: string;
  created_at: string;
}

/** Rust `MemoryRecord`（snake_case）。 */
export interface MemoryRecord {
  id: string;
  content: string;
  embedding_json: string | null;
  metadata_json: string;
  created_at: string;
}

/** Rust `TelemetryRecord`（snake_case）。 */
export interface TelemetryRecord {
  id: string;
  event_type: string;
  entity_id: string;
  entity_type: string;
  success: boolean;
  duration_ms: number | null;
  error: string | null;
  metadata_json: string;
  created_at: string;
}

/** Rust `RealAvatarModelRecord`（snake_case）。 */
export interface RealAvatarModelRecord {
  id: string;
  name: string;
  source_type: string;
  source_file_path: string;
  thumbnail_path: string;
  duix_model_id: string;
  voice_id: string | null;
  created_at: string;
  updated_at: string;
}

/** Rust `VoiceEntryRecord`（**camelCase**）。 */
export interface VoiceEntryRecord {
  id: string;
  name: string;
  source: string;
  filePath: string;
  fileSize: number;
  duration: number;
  sampleRate: number;
  format: string;
  modelName: string | null;
  seed: number | null;
  crossLingual: boolean;
  referenceText: string | null;
  associatedText: string | null;
  gender: string | null;
  language: string | null;
  style: string | null;
  tags: string | null;
  parentId: string | null;
  version: number;
  usageCount: number;
  lastUsedAt: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Rust `TtsHistoryRecord`（**camelCase**）。 */
export interface TtsHistoryRecord {
  id: string;
  text: string;
  mode: string;
  modelName: string;
  speaker: string | null;
  speed: number;
  seed: number | null;
  crossLingual: boolean;
  filePath: string | null;
  fileSize: number;
  duration: number;
  sampleRate: number;
  format: string;
  status: string;
  error: string | null;
  tags: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

/* ------------------------------------------------------------- 内部工具 */

function str(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

function opt(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

function num(value: unknown, fallback = 0): number {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function optNum(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** SQLite 的 INTEGER(0/1) ⇒ Rust 的 `bool`。 */
function bool(value: unknown): boolean {
  return num(value, 0) !== 0;
}

function toAgent(r: Record<string, unknown>): AgentRecord {
  return {
    id: str(r.id),
    agent_type: str(r.agent_type),
    name: str(r.name),
    display_name: str(r.display_name),
    description: str(r.description),
    version: str(r.version),
    author: str(r.author),
    tags: str(r.tags),
    installed_at: str(r.installed_at),
  };
}

function toInstance(r: Record<string, unknown>): InstanceRecord {
  return {
    id: str(r.id),
    agent_id: str(r.agent_id),
    status: str(r.status),
    pid: optNum(r.pid),
    port: optNum(r.port),
    started_at: opt(r.started_at),
    stopped_at: opt(r.stopped_at),
    config_json: str(r.config_json),
  };
}

function toLog(r: Record<string, unknown>): LogRecord {
  return {
    id: str(r.id),
    instance_id: str(r.instance_id),
    log_type: str(r.log_type),
    content: str(r.content),
    created_at: str(r.created_at),
  };
}

function toMemory(r: Record<string, unknown>): MemoryRecord {
  return {
    id: str(r.id),
    content: str(r.content),
    embedding_json: opt(r.embedding_json),
    metadata_json: str(r.metadata_json),
    created_at: str(r.created_at),
  };
}

function toTelemetry(r: Record<string, unknown>): TelemetryRecord {
  return {
    id: str(r.id),
    event_type: str(r.event_type),
    entity_id: str(r.entity_id),
    entity_type: str(r.entity_type),
    success: bool(r.success),
    duration_ms: optNum(r.duration_ms),
    error: opt(r.error),
    metadata_json: str(r.metadata_json),
    created_at: str(r.created_at),
  };
}

function toRealAvatar(r: Record<string, unknown>): RealAvatarModelRecord {
  return {
    id: str(r.id),
    name: str(r.name),
    source_type: str(r.source_type),
    source_file_path: str(r.source_file_path),
    thumbnail_path: str(r.thumbnail_path),
    duix_model_id: str(r.duix_model_id),
    voice_id: opt(r.voice_id),
    created_at: str(r.created_at),
    updated_at: str(r.updated_at),
  };
}

/** ⭐ VoiceEntryRecord 是 **camelCase**（Rust 侧有 rename_all）。 */
function toVoiceEntry(r: Record<string, unknown>): VoiceEntryRecord {
  return {
    id: str(r.id),
    name: str(r.name),
    source: str(r.source),
    filePath: str(r.file_path),
    fileSize: num(r.file_size),
    duration: num(r.duration),
    sampleRate: num(r.sample_rate),
    format: str(r.format),
    modelName: opt(r.model_name),
    seed: optNum(r.seed),
    crossLingual: bool(r.cross_lingual),
    referenceText: opt(r.reference_text),
    associatedText: opt(r.associated_text),
    gender: opt(r.gender),
    language: opt(r.language),
    style: opt(r.style),
    tags: opt(r.tags),
    parentId: opt(r.parent_id),
    version: num(r.version),
    usageCount: num(r.usage_count),
    lastUsedAt: opt(r.last_used_at),
    notes: opt(r.notes),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

/** ⭐ TtsHistoryRecord 是 **camelCase**。 */
function toTtsHistory(r: Record<string, unknown>): TtsHistoryRecord {
  return {
    id: str(r.id),
    text: str(r.text),
    mode: str(r.mode),
    modelName: str(r.model_name),
    speaker: opt(r.speaker),
    speed: num(r.speed),
    seed: optNum(r.seed),
    crossLingual: bool(r.cross_lingual),
    filePath: opt(r.file_path),
    fileSize: num(r.file_size),
    duration: num(r.duration),
    sampleRate: num(r.sample_rate),
    format: str(r.format),
    status: str(r.status),
    error: opt(r.error),
    tags: opt(r.tags),
    notes: opt(r.notes),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

/* ------------------------------------------------------------- agents */

export function dbSaveAgent(args: Record<string, unknown>): void {
  const a = (args.agent ?? {}) as Partial<AgentRecord>;
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO agents
         (id, agent_type, name, display_name, description, version, author, tags)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      str(a.id),
      str(a.agent_type),
      str(a.name),
      str(a.display_name),
      str(a.description),
      str(a.version),
      str(a.author),
      str(a.tags),
    );
}

export function dbListAgents(): AgentRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM agents ORDER BY installed_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(toAgent);
}

export function dbDeleteAgent(args: Record<string, unknown>): void {
  getMainDb().prepare('DELETE FROM agents WHERE id = ?').run(str(args.id));
}

/* ---------------------------------------------------------- instances */

export function dbSaveInstance(args: Record<string, unknown>): void {
  const i = (args.instance ?? {}) as Partial<InstanceRecord>;
  const db = getMainDb();
  // ⭐ 先占一个 agent（外键约束要求 agent 存在）。
  //   Rust 用的是 `?1, ?1, ?1, ?1`（**一个值复用四次**）⇒ 这里必须绑 4 次，
  //   否则「参数不足」⇒ agent 没插进去 ⇒ 紧接着的 instance 撞外键。
  const agentId = str(i.agent_id);
  db.prepare(
    `INSERT OR IGNORE INTO agents
       (id, agent_type, name, display_name, description, version, author, tags, installed_at)
     VALUES (?, ?, ?, ?, '', '', '', '[]', CURRENT_TIMESTAMP)`,
  ).run(agentId, agentId, agentId, agentId);
  db.prepare(
    `INSERT OR REPLACE INTO instances
       (id, agent_id, status, pid, port, started_at, stopped_at, config_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    str(i.id),
    str(i.agent_id),
    str(i.status),
    optNum(i.pid),
    optNum(i.port),
    opt(i.started_at),
    opt(i.stopped_at),
    str(i.config_json),
  );
}

export function dbListInstances(): InstanceRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM instances ORDER BY started_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(toInstance);
}

export function dbClearInstances(): void {
  getMainDb().exec('DELETE FROM instances');
}

/* --------------------------------------------------------------- logs */

export function dbAddLog(args: Record<string, unknown>): void {
  const l = (args.log ?? {}) as Partial<LogRecord>;
  getMainDb()
    .prepare('INSERT INTO logs (id, instance_id, log_type, content, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(str(l.id), str(l.instance_id), str(l.log_type), str(l.content), str(l.created_at));
}

export function dbGetLogs(args: Record<string, unknown>): LogRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM logs WHERE instance_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(str(args.instanceId), num(args.limit)) as Array<Record<string, unknown>>;
  return rows.map(toLog);
}

export function dbListAllLogs(): LogRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM logs ORDER BY created_at ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(toLog);
}

export function dbClearLogs(): void {
  getMainDb().exec('DELETE FROM logs');
}

/* ----------------------------------------------------------- memories */

export function dbAddMemory(args: Record<string, unknown>): void {
  const m = (args.memory ?? {}) as Partial<MemoryRecord>;
  getMainDb()
    .prepare(
      'INSERT OR REPLACE INTO memories (id, content, embedding_json, metadata_json, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(str(m.id), str(m.content), opt(m.embedding_json), str(m.metadata_json), str(m.created_at));
}

export function dbSearchMemories(args: Record<string, unknown>): MemoryRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM memories WHERE content LIKE ? ORDER BY created_at DESC LIMIT ?')
    .all(`%${str(args.query)}%`, num(args.limit)) as Array<Record<string, unknown>>;
  return rows.map(toMemory);
}

export function dbListAllMemories(): MemoryRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM memories ORDER BY created_at ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(toMemory);
}

export function dbClearMemories(): void {
  getMainDb().exec('DELETE FROM memories');
}

/* ---------------------------------------------------------- telemetry */

export function dbListAllTelemetry(): TelemetryRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM telemetry ORDER BY created_at ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(toTelemetry);
}

export function dbClearTelemetry(): void {
  getMainDb().exec('DELETE FROM telemetry');
}

/* -------------------------------------------------- real_avatar_models */

export function dbSaveRealAvatarModel(args: Record<string, unknown>): void {
  const m = (args.model ?? {}) as Partial<RealAvatarModelRecord>;
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO real_avatar_models
         (id, name, source_type, source_file_path, thumbnail_path, duix_model_id,
          voice_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      str(m.id),
      str(m.name),
      str(m.source_type),
      str(m.source_file_path),
      str(m.thumbnail_path),
      str(m.duix_model_id),
      opt(m.voice_id),
      str(m.created_at),
      str(m.updated_at),
    );
}

export function dbListRealAvatarModels(): RealAvatarModelRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM real_avatar_models ORDER BY created_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(toRealAvatar);
}

export function dbGetRealAvatarModel(args: Record<string, unknown>): RealAvatarModelRecord | null {
  const row = getMainDb()
    .prepare('SELECT * FROM real_avatar_models WHERE id = ?')
    .get(str(args.modelId)) as Record<string, unknown> | undefined;
  return row ? toRealAvatar(row) : null;
}

export function dbDeleteRealAvatarModel(args: Record<string, unknown>): void {
  getMainDb().prepare('DELETE FROM real_avatar_models WHERE id = ?').run(str(args.modelId));
}

/* -------------------------------------------------------- voice_entries */

export function dbSaveVoiceEntry(args: Record<string, unknown>): void {
  const r = (args.record ?? {}) as Record<string, unknown>;
  getMainDb()
    .prepare(
      `INSERT INTO voice_entries (
          id, name, source, file_path, file_size, duration, sample_rate,
          format, model_name, seed, cross_lingual, reference_text, associated_text,
          gender, language, style, tags, parent_id, version, usage_count,
          last_used_at, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      str(r.id),
      str(r.name),
      str(r.source),
      str(r.filePath ?? r.file_path),
      num(r.fileSize ?? r.file_size),
      num(r.duration),
      num(r.sampleRate ?? r.sample_rate),
      str(r.format),
      opt(r.modelName ?? r.model_name),
      optNum(r.seed),
      bool(r.crossLingual ?? r.cross_lingual) ? 1 : 0,
      opt(r.referenceText ?? r.reference_text),
      opt(r.associatedText ?? r.associated_text),
      opt(r.gender),
      opt(r.language),
      opt(r.style),
      opt(r.tags),
      opt(r.parentId ?? r.parent_id),
      num(r.version),
      num(r.usageCount ?? r.usage_count),
      opt(r.lastUsedAt ?? r.last_used_at),
      opt(r.notes),
      str(r.createdAt ?? r.created_at),
      str(r.updatedAt ?? r.updated_at),
    );
}

export function dbUpdateVoiceEntry(args: Record<string, unknown>): void {
  const r = (args.record ?? {}) as Record<string, unknown>;
  getMainDb()
    .prepare(
      `UPDATE voice_entries SET
          name = ?, source = ?, file_path = ?, file_size = ?, duration = ?,
          sample_rate = ?, format = ?, model_name = ?, seed = ?,
          cross_lingual = ?, reference_text = ?, associated_text = ?,
          gender = ?, language = ?, style = ?, tags = ?,
          parent_id = ?, version = ?, usage_count = ?,
          last_used_at = ?, notes = ?, updated_at = ?
        WHERE id = ?`,
    )
    .run(
      str(r.name),
      str(r.source),
      str(r.filePath ?? r.file_path),
      num(r.fileSize ?? r.file_size),
      num(r.duration),
      num(r.sampleRate ?? r.sample_rate),
      str(r.format),
      opt(r.modelName ?? r.model_name),
      optNum(r.seed),
      bool(r.crossLingual ?? r.cross_lingual) ? 1 : 0,
      opt(r.referenceText ?? r.reference_text),
      opt(r.associatedText ?? r.associated_text),
      opt(r.gender),
      opt(r.language),
      opt(r.style),
      opt(r.tags),
      opt(r.parentId ?? r.parent_id),
      num(r.version),
      num(r.usageCount ?? r.usage_count),
      opt(r.lastUsedAt ?? r.last_used_at),
      opt(r.notes),
      str(r.updatedAt ?? r.updated_at),
      str(r.id),
    );
}

export function dbGetVoiceEntry(args: Record<string, unknown>): VoiceEntryRecord | null {
  const row = getMainDb()
    .prepare('SELECT * FROM voice_entries WHERE id = ?')
    .get(str(args.id)) as Record<string, unknown> | undefined;
  return row ? toVoiceEntry(row) : null;
}

export function dbListVoiceEntries(): VoiceEntryRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM voice_entries ORDER BY updated_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(toVoiceEntry);
}

export function dbDeleteVoiceEntry(args: Record<string, unknown>): void {
  getMainDb().prepare('DELETE FROM voice_entries WHERE id = ?').run(str(args.id));
}

export function dbSearchVoiceEntries(args: Record<string, unknown>): VoiceEntryRecord[] {
  const rows = getMainDb()
    .prepare(
      `SELECT * FROM voice_entries
       WHERE name LIKE ?
          OR tags LIKE ?
          OR notes LIKE ?
          OR associated_text LIKE ?
       ORDER BY updated_at DESC`,
    )
    .all(
      `%${str(args.query)}%`,
      `%${str(args.query)}%`,
      `%${str(args.query)}%`,
      `%${str(args.query)}%`,
    ) as Array<Record<string, unknown>>;
  return rows.map(toVoiceEntry);
}

export function dbListVoiceEntriesBySource(args: Record<string, unknown>): VoiceEntryRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM voice_entries WHERE source = ? ORDER BY updated_at DESC')
    .all(str(args.source)) as Array<Record<string, unknown>>;
  return rows.map(toVoiceEntry);
}

/* --------------------------------------------------------- tts_history */

export function dbSaveTtsHistory(args: Record<string, unknown>): void {
  const r = (args.record ?? {}) as Record<string, unknown>;
  getMainDb()
    .prepare(
      `INSERT INTO tts_history (
          id, text, mode, model_name, speaker, speed, seed, cross_lingual,
          file_path, file_size, duration, sample_rate, format, status, error,
          tags, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      str(r.id),
      str(r.text),
      str(r.mode),
      str(r.modelName ?? r.model_name),
      opt(r.speaker),
      num(r.speed),
      optNum(r.seed),
      bool(r.crossLingual ?? r.cross_lingual) ? 1 : 0,
      opt(r.filePath ?? r.file_path),
      num(r.fileSize ?? r.file_size),
      num(r.duration),
      num(r.sampleRate ?? r.sample_rate),
      str(r.format),
      str(r.status),
      opt(r.error),
      opt(r.tags),
      opt(r.notes),
      str(r.createdAt ?? r.created_at),
      str(r.updatedAt ?? r.updated_at),
    );
}

export function dbUpdateTtsHistory(args: Record<string, unknown>): void {
  const r = (args.record ?? {}) as Record<string, unknown>;
  getMainDb()
    .prepare(
      `UPDATE tts_history SET
          text = ?, mode = ?, model_name = ?, speaker = ?, speed = ?,
          seed = ?, cross_lingual = ?, file_path = ?, file_size = ?,
          duration = ?, sample_rate = ?, format = ?, status = ?,
          error = ?, tags = ?, notes = ?, updated_at = ?
        WHERE id = ?`,
    )
    .run(
      str(r.text),
      str(r.mode),
      str(r.modelName ?? r.model_name),
      opt(r.speaker),
      num(r.speed),
      optNum(r.seed),
      bool(r.crossLingual ?? r.cross_lingual) ? 1 : 0,
      opt(r.filePath ?? r.file_path),
      num(r.fileSize ?? r.file_size),
      num(r.duration),
      num(r.sampleRate ?? r.sample_rate),
      str(r.format),
      str(r.status),
      opt(r.error),
      opt(r.tags),
      opt(r.notes),
      str(r.updatedAt ?? r.updated_at),
      str(r.id),
    );
}

export function dbGetTtsHistory(args: Record<string, unknown>): TtsHistoryRecord | null {
  const row = getMainDb()
    .prepare('SELECT * FROM tts_history WHERE id = ?')
    .get(str(args.id)) as Record<string, unknown> | undefined;
  return row ? toTtsHistory(row) : null;
}

export function dbListTtsHistory(args: Record<string, unknown>): TtsHistoryRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM tts_history ORDER BY created_at DESC LIMIT ? OFFSET ?')
    .all(num(args.limit), num(args.offset)) as Array<Record<string, unknown>>;
  return rows.map(toTtsHistory);
}

export function dbDeleteTtsHistory(args: Record<string, unknown>): void {
  getMainDb().prepare('DELETE FROM tts_history WHERE id = ?').run(str(args.id));
}

export function dbSearchTtsHistory(args: Record<string, unknown>): TtsHistoryRecord[] {
  const pattern = `%${str(args.query)}%`;
  const rows = getMainDb()
    .prepare(
      `SELECT * FROM tts_history
       WHERE text LIKE ?
          OR model_name LIKE ?
          OR speaker LIKE ?
          OR tags LIKE ?
          OR notes LIKE ?
       ORDER BY created_at DESC`,
    )
    .all(pattern, pattern, pattern, pattern, pattern) as Array<Record<string, unknown>>;
  return rows.map(toTtsHistory);
}
