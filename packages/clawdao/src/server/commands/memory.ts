/**
 * `memv2_*` / `episode_*` / `scratchpad_*` / `mklink_*` / `extraction_*`
 * 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/memory.rs` + `database/memory_v2_repo.rs`
 *
 * ⭐⭐ **字段名是 snake_case**（与 org/scene 族的 camelCase **不同**）——
 *   因为 Rust 侧这几个 record **没有** `#[serde(rename_all = "camelCase")]`。
 *   （前端 `services/memory/storage/memory.ts` 传的也是 `{ id, mem_type }`。）
 *   ⇒ 这里**逐字照搬**，不做「统一风格」的改造 —— 改了前端就崩。
 *
 * ⭐⭐ **`FromRow` 的默认值必须照搬**：Rust 侧读行时对每个字段都有兜底
 *   （`unwrap_or_default()` / `unwrap_or(0.5)` / `.ok()` ⇒ `None`）。
 *   例如 `outcome` 读不出来 ⇒ `"unknown"`；`tags_json` ⇒ `"[]"`。
 *   ⇒ 这里用同一套兜底，否则同一行数据在两端会读出**不同的值**。
 *
 * ⭐ **`LIVE_FILTER`**：`(superseded_by IS NULL OR superseded_by = '')`
 *   —— 老版本写的是空串而不是 NULL ⇒ 两者都算「活着的行」。
 *   漏了它 ⇒ 列表/检索会**看不见**那些老行 ⇒ 每次写入都插一条重复。
 */

import { getMainDb } from '../db';

/* ------------------------------------------------------------------ 类型 */

/** Rust `MemoryV2Record` 的逐字镜像（snake_case）。 */
export interface MemoryV2Record {
  id: string;
  mem_type: string;
  priority: string;
  scope: string;
  scope_owner: string | null;
  content: string;
  subject: string | null;
  predicate: string | null;
  tags_json: string;
  source: string;
  kb_source_ids_json: string;
  kb_source_summaries_json: string;
  importance_score: number;
  confidence: number;
  access_count: number;
  last_accessed_at: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
  superseded_by: string | null;
  promoted_at: string | null;
}

/** Rust `EpisodeRecord` 的逐字镜像（snake_case）。 */
export interface EpisodeRecord {
  id: string;
  session_id: string;
  summary: string;
  goal: string;
  outcome: string;
  action_nodes_json: string;
  entities_json: string;
  tools_used_json: string;
  linked_memory_ids_json: string;
  linked_kb_ids_json: string;
  tags_json: string;
  importance_score: number;
  access_count: number;
  started_at: string;
  ended_at: string;
}

/** Rust `ScratchpadRecord` 的逐字镜像（snake_case）。 */
export interface ScratchpadRecord {
  id: string;
  scope: string;
  scope_owner: string | null;
  content: string;
  active_projects_json: string;
  current_focus: string;
  open_questions_json: string;
  next_steps_json: string;
  updated_at: string;
}

/** Rust `MemoryKbLinkRecord` 的逐字镜像（snake_case）。 */
export interface MemoryKbLinkRecord {
  memory_id: string;
  kb_id: string;
  doc_id: string;
  chunk_ids_json: string;
  relationship: string;
  summary: string;
  last_verified_at: string;
}

/** Rust `ExtractionQueueRecord` 的逐字镜像（snake_case）。 */
export interface ExtractionQueueRecord {
  id: number;
  session_id: string;
  turn_count: number;
  status: string;
  created_at: string;
}

/* ------------------------------------------------------------- 内部工具 */

/** Rust 的 `Option<String>` ⇒ `null`；`undefined` 也归一成 `null`。 */
function opt(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

/** Rust 的 `String`（不可空）⇒ 空串兜底。 */
function str(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

/** Rust 的 `f64` ⇒ `number`（`unwrap_or(0.5)` 那种默认值由调用点给）。 */
function num(value: unknown, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** ⭐ 「活着的行」过滤（照搬 Rust 的 `LIVE_FILTER`）。 */
const LIVE_FILTER = '(superseded_by IS NULL OR superseded_by = \'\')';

/** ⭐ Rust 的 `FromRow for MemoryV2Record` 的逐字镜像（含全部兜底默认值）。 */
function toMemory(row: Record<string, unknown>): MemoryV2Record {
  return {
    id: str(row.id),
    mem_type: str(row.mem_type),
    priority: str(row.priority),
    scope: str(row.scope),
    scope_owner: opt(row.scope_owner),
    content: str(row.content),
    subject: opt(row.subject),
    predicate: opt(row.predicate),
    tags_json: str(row.tags_json, '[]'),
    source: str(row.source, 'extraction'),
    kb_source_ids_json: str(row.kb_source_ids_json, '[]'),
    kb_source_summaries_json: str(row.kb_source_summaries_json, '[]'),
    importance_score: num(row.importance_score, 0.5),
    confidence: num(row.confidence, 0.7),
    access_count: num(row.access_count, 0),
    last_accessed_at: opt(row.last_accessed_at),
    created_at: str(row.created_at),
    updated_at: str(row.updated_at),
    expires_at: opt(row.expires_at),
    superseded_by: opt(row.superseded_by),
    // v1.0.28：列是幂等 ALTER 加的 ⇒ 迁移没跑过时可能**没有这一列**。
    promoted_at: opt(row.promoted_at),
  };
}

function toEpisode(row: Record<string, unknown>): EpisodeRecord {
  return {
    id: str(row.id),
    session_id: str(row.session_id),
    summary: str(row.summary),
    goal: str(row.goal),
    outcome: str(row.outcome, 'unknown'),
    action_nodes_json: str(row.action_nodes_json, '[]'),
    entities_json: str(row.entities_json, '[]'),
    tools_used_json: str(row.tools_used_json, '[]'),
    linked_memory_ids_json: str(row.linked_memory_ids_json, '[]'),
    linked_kb_ids_json: str(row.linked_kb_ids_json, '[]'),
    tags_json: str(row.tags_json, '[]'),
    importance_score: num(row.importance_score, 0.5),
    access_count: num(row.access_count, 0),
    started_at: str(row.started_at),
    ended_at: str(row.ended_at),
  };
}

function toScratchpad(row: Record<string, unknown>): ScratchpadRecord {
  return {
    id: str(row.id),
    scope: str(row.scope),
    scope_owner: opt(row.scope_owner),
    content: str(row.content),
    active_projects_json: str(row.active_projects_json, '[]'),
    current_focus: str(row.current_focus),
    open_questions_json: str(row.open_questions_json, '[]'),
    next_steps_json: str(row.next_steps_json, '[]'),
    updated_at: str(row.updated_at),
  };
}

function toKbLink(row: Record<string, unknown>): MemoryKbLinkRecord {
  return {
    memory_id: str(row.memory_id),
    kb_id: str(row.kb_id),
    doc_id: str(row.doc_id),
    chunk_ids_json: str(row.chunk_ids_json, '[]'),
    relationship: str(row.relationship),
    summary: str(row.summary),
    last_verified_at: str(row.last_verified_at),
  };
}

function toQueueItem(row: Record<string, unknown>): ExtractionQueueRecord {
  return {
    id: num(row.id, 0),
    session_id: str(row.session_id),
    turn_count: num(row.turn_count, 0),
    status: str(row.status),
    created_at: str(row.created_at),
  };
}

/* --------------------------------------------------- FTS 分词（逐字移植） */

/** Rust `is_cjk` 的逐字镜像。 */
function isCjk(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Extension A
    (cp >= 0x3040 && cp <= 0x309f) || // Hiragana
    (cp >= 0x30a0 && cp <= 0x30ff) || // Katakana
    (cp >= 0xac00 && cp <= 0xd7af) // Hangul Syllables
  );
}

/**
 * ⭐ Rust `push_latin_token` 的逐字镜像。
 *
 * ⚠️⚠️ **Rust 的 `String::len()` 是**字节数**，不是字符数！
 *   `"é"` = 2 字节 ⇒ Rust 判定「≥2 ⇒ 保留」；
 *   而 JS 的 `.length` 是 UTF-16 长度（`"é"` = 1）⇒ 会判成「丢弃」。
 *   ⇒ 这里必须用 `Buffer.byteLength` 才与 Rust 一致。
 */
function pushLatinToken(tokens: string[], buf: { value: string }): void {
  const t = buf.value.toLowerCase();
  // ⚠️ 必须**原地**清空：Rust 那边是 `&mut String`（原地改），
  //   而 JS 传参是**值传递** ⇒ 直接 `buf = ''` 只改了局部副本
  //   ⇒ 调用方的缓冲区没清 ⇒ 同一个词会被重复 push（实测「clawdao」出现 4 次）。
  buf.value = '';
  if (Buffer.byteLength(t, 'utf8') >= 2) tokens.push(t);
}

/**
 * Rust `tokenize_for_fts` 的逐字镜像。
 *
 * - CJK ⇒ **二元组**（相邻两个 CJK 字合成一个 token；末尾的单个 CJK 字单独成 token）
 * - 拉丁/数字 ⇒ 连续一段合成一个 token（≥2 字节才保留）
 * - 其它字符 ⇒ 分隔符
 */
export function tokenizeForFts(text: string): string[] {
  const tokens: string[] = [];
  const buf = { value: '' };
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (isCjk(c)) {
      if (buf.value.length > 0) pushLatinToken(tokens, buf);
      const next = chars[i + 1];
      if (next !== undefined && isCjk(next)) {
        tokens.push(c + next);
        i++; // 吃掉下一个（Rust 里是 iter.next()）
      } else {
        tokens.push(c);
      }
    } else if (/[\p{L}\p{N}]/u.test(c)) {
      buf.value += c;
    } else {
      if (buf.value.length > 0) pushLatinToken(tokens, buf);
    }
  }
  if (buf.value.length > 0) pushLatinToken(tokens, buf);
  return tokens;
}

/* ------------------------------------------------------- memories_v2 */

/** `memv2_upsert` —— 插入/覆盖一条语义记忆。 */
export function memv2Upsert(args: Record<string, unknown>): void {
  const m = (args.memory ?? {}) as Partial<MemoryV2Record>;
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO memories_v2 (
          id, mem_type, priority, scope, scope_owner,
          content, subject, predicate, tags_json, source,
          kb_source_ids_json, kb_source_summaries_json,
          importance_score, confidence,
          access_count, last_accessed_at,
          created_at, updated_at, expires_at, superseded_by,
          promoted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      str(m.id),
      str(m.mem_type),
      str(m.priority),
      str(m.scope),
      opt(m.scope_owner),
      str(m.content),
      opt(m.subject),
      opt(m.predicate),
      str(m.tags_json, '[]'),
      str(m.source, 'extraction'),
      str(m.kb_source_ids_json, '[]'),
      str(m.kb_source_summaries_json, '[]'),
      num(m.importance_score, 0.5),
      num(m.confidence, 0.7),
      num(m.access_count, 0),
      opt(m.last_accessed_at),
      str(m.created_at),
      str(m.updated_at),
      opt(m.expires_at),
      opt(m.superseded_by),
      opt(m.promoted_at),
    );
}

/** `memv2_get` —— 按 id 取一条（没有 ⇒ `null`）。 */
export function memv2Get(args: Record<string, unknown>): MemoryV2Record | null {
  const row = getMainDb()
    .prepare('SELECT * FROM memories_v2 WHERE id = ?')
    .get(str(args.id)) as Record<string, unknown> | undefined;
  return row ? toMemory(row) : null;
}

/** `memv2_list_all` —— 全部活着的记忆（`updated_at DESC`）。 */
export function memv2ListAll(): MemoryV2Record[] {
  const rows = getMainDb()
    .prepare(`SELECT * FROM memories_v2 WHERE ${LIVE_FILTER} ORDER BY updated_at DESC`)
    .all() as Array<Record<string, unknown>>;
  return rows.map(toMemory);
}

/** `memv2_list_by_scope` —— 按 scope 取（`scope_owner` 只在非 global 时参与匹配）。 */
export function memv2ListByScope(args: Record<string, unknown>): MemoryV2Record[] {
  const scope = str(args.scope);
  const scopeOwner = opt(args.scopeOwner) ?? '';
  const db = getMainDb();
  const rows =
    scope === 'global'
      ? (db
          .prepare(
            `SELECT * FROM memories_v2 WHERE scope = ? AND ${LIVE_FILTER}
             ORDER BY importance_score DESC, updated_at DESC`,
          )
          .all(scope) as Array<Record<string, unknown>>)
      : (db
          .prepare(
            `SELECT * FROM memories_v2 WHERE scope = ? AND scope_owner = ? AND ${LIVE_FILTER}
             ORDER BY importance_score DESC, updated_at DESC`,
          )
          .all(scope, scopeOwner) as Array<Record<string, unknown>>);
  return rows.map(toMemory);
}

/** `memv2_find_by_subject_predicate` —— 写入前的**查重**（subject+predicate 精确匹配）。 */
export function memv2FindBySubjectPredicate(
  args: Record<string, unknown>,
): MemoryV2Record[] {
  const subject = str(args.subject);
  const predicate = str(args.predicate);
  const scope = str(args.scope);
  const scopeOwner = opt(args.scopeOwner) ?? '';
  const db = getMainDb();
  const rows =
    scope === 'global'
      ? (db
          .prepare(
            `SELECT * FROM memories_v2
             WHERE subject = ? AND predicate = ? AND scope = ? AND ${LIVE_FILTER}`,
          )
          .all(subject, predicate, scope) as Array<Record<string, unknown>>)
      : (db
          .prepare(
            `SELECT * FROM memories_v2
             WHERE subject = ? AND predicate = ? AND scope = ? AND scope_owner = ? AND ${LIVE_FILTER}`,
          )
          .all(subject, predicate, scope, scopeOwner) as Array<Record<string, unknown>>);
  return rows.map(toMemory);
}

/**
 * `memv2_fts_search` —— 全文检索（**三段式，逐字对齐 Rust**）：
 *
 * 1. 清洗：去控制字符、转小写、`"` → 空格；
 * 2. 分词：CJK 二元组 + 拉丁词；
 * 3. FTS5 `MATCH`；**命中为空** ⇒ `LIKE` 兜底（同样用分词，OR 起来）。
 */
export function memv2FtsSearch(args: Record<string, unknown>): MemoryV2Record[] {
  const query = str(args.query);
  const limit = num(args.limit, 0);
  const db = getMainDb();

  const lowered = Array.from(query)
    .filter((c) => {
      const cp = c.codePointAt(0)!;
      return !(cp < 0x20 || cp === 0x7f); // 控制字符
    })
    .join('')
    .toLowerCase()
    .replace(/"/g, ' ');

  if (lowered.trim().length === 0) return [];

  const tokens = tokenizeForFts(lowered);
  if (tokens.length === 0) return [];

  const ftsQuery = tokens.map((t) => `"${t}"`).join(' OR ');
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = db
      .prepare(
        `SELECT m.* FROM memories_v2 m
         JOIN memories_v2_fts fts ON fts.rowid = m.rowid
         WHERE memories_v2_fts MATCH ?
           AND (m.superseded_by IS NULL OR m.superseded_by = '')
         ORDER BY m.importance_score DESC, m.access_count DESC
         LIMIT ?`,
      )
      .all(ftsQuery, limit) as Array<Record<string, unknown>>;
  } catch {
    // FTS 索引不存在/损坏 ⇒ 落到 LIKE 兜底（Rust 侧也是「FTS 失败就 LIKE」）。
    rows = [];
  }
  if (rows.length > 0) return rows.map(toMemory);

  // ── LIKE 兜底 ──
  const conds = tokens
    .map(() => "(content LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\')")
    .join(' OR ');
  const sql = `SELECT * FROM memories_v2
               WHERE (superseded_by IS NULL OR superseded_by = '')
                 AND (${conds})
               ORDER BY importance_score DESC, access_count DESC
               LIMIT ?`;
  const params: unknown[] = [];
  for (const t of tokens) {
    const escaped = t.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
    const pat = `%${escaped}%`;
    params.push(pat, pat);
  }
  params.push(limit);
  const fallback = db.prepare(sql).all(...(params as never[])) as Array<Record<string, unknown>>;
  return fallback.map(toMemory);
}

/** `memv2_increment_access` —— 访问计数 +1 并记时间。 */
export function memv2IncrementAccess(args: Record<string, unknown>): void {
  getMainDb()
    .prepare(
      'UPDATE memories_v2 SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ?',
    )
    .run(str(args.now), str(args.id));
}

/** `memv2_delete` —— 删一条。 */
export function memv2Delete(args: Record<string, unknown>): void {
  getMainDb().prepare('DELETE FROM memories_v2 WHERE id = ?').run(str(args.id));
}

/** `memv2_delete_expired` —— 删掉过期记忆，返回**删了几条**。 */
export function memv2DeleteExpired(args: Record<string, unknown>): number {
  const r = getMainDb()
    .prepare('DELETE FROM memories_v2 WHERE expires_at IS NOT NULL AND expires_at < ?')
    .run(str(args.now));
  return Number(r.changes ?? 0);
}

/** `memv2_clear_all` —— 清空**整个** Memory v2（5 张表，先清引用表再清主表）。 */
export function memv2ClearAll(): void {
  const db = getMainDb();
  db.exec('DELETE FROM extraction_queue');
  db.exec('DELETE FROM memory_kb_links');
  db.exec('DELETE FROM scratchpad_v2');
  db.exec('DELETE FROM episodes_v2');
  db.exec('DELETE FROM memories_v2');
}

/* ---------------------------------------------------------- episodes_v2 */

/** `episode_upsert` —— 插入/覆盖一段情节记忆。 */
export function episodeUpsert(args: Record<string, unknown>): void {
  const e = (args.episode ?? {}) as Partial<EpisodeRecord>;
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO episodes_v2 (
          id, session_id, summary, goal, outcome,
          action_nodes_json, entities_json, tools_used_json,
          linked_memory_ids_json, linked_kb_ids_json, tags_json,
          importance_score, access_count, started_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      str(e.id),
      str(e.session_id),
      str(e.summary),
      str(e.goal),
      str(e.outcome, 'unknown'),
      str(e.action_nodes_json, '[]'),
      str(e.entities_json, '[]'),
      str(e.tools_used_json, '[]'),
      str(e.linked_memory_ids_json, '[]'),
      str(e.linked_kb_ids_json, '[]'),
      str(e.tags_json, '[]'),
      num(e.importance_score, 0.5),
      num(e.access_count, 0),
      str(e.started_at),
      str(e.ended_at),
    );
}

/** `episode_list_all` —— 全部情节记忆（`ended_at DESC`）。 */
export function episodeListAll(): EpisodeRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM episodes_v2 ORDER BY ended_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(toEpisode);
}

/** `episode_list_by_session` —— 按会话取。 */
export function episodeListBySession(args: Record<string, unknown>): EpisodeRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM episodes_v2 WHERE session_id = ? ORDER BY ended_at DESC')
    .all(str(args.sessionId)) as Array<Record<string, unknown>>;
  return rows.map(toEpisode);
}

/** `episode_delete` —— 删一段。 */
export function episodeDelete(args: Record<string, unknown>): void {
  getMainDb().prepare('DELETE FROM episodes_v2 WHERE id = ?').run(str(args.id));
}

/* -------------------------------------------------------- scratchpad_v2 */

/**
 * `scratchpad_upsert` —— 按 (scope, scope_owner) upsert。
 *
 * ⭐ `ON CONFLICT(scope, scope_owner) DO UPDATE` ⇒ 同 scope 只留一行。
 */
export function scratchpadUpsert(args: Record<string, unknown>): void {
  const s = (args.scratchpad ?? {}) as Partial<ScratchpadRecord>;
  getMainDb()
    .prepare(
      `INSERT INTO scratchpad_v2 (
          id, scope, scope_owner, content,
          active_projects_json, current_focus,
          open_questions_json, next_steps_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope, scope_owner) DO UPDATE SET
          content = excluded.content,
          active_projects_json = excluded.active_projects_json,
          current_focus = excluded.current_focus,
          open_questions_json = excluded.open_questions_json,
          next_steps_json = excluded.next_steps_json,
          updated_at = excluded.updated_at`,
    )
    .run(
      str(s.id),
      str(s.scope),
      opt(s.scope_owner),
      str(s.content),
      str(s.active_projects_json, '[]'),
      str(s.current_focus),
      str(s.open_questions_json, '[]'),
      str(s.next_steps_json, '[]'),
      str(s.updated_at),
    );
}

/**
 * `scratchpad_get` —— 取一份 scratchpad。
 *
 * ⭐ Rust 侧注释：调用方**没给** `scope_owner` ⇒ 「匹配不到任何行」，
 *   **不是**「匹配 global 那行」⇒ `scope_owner` 缺省 ⇒ `''`。
 */
export function scratchpadGet(args: Record<string, unknown>): ScratchpadRecord | null {
  const scopeOwner = opt(args.scopeOwner) ?? '';
  const row = getMainDb()
    .prepare('SELECT * FROM scratchpad_v2 WHERE scope = ? AND scope_owner = ?')
    .get(str(args.scope), scopeOwner) as Record<string, unknown> | undefined;
  return row ? toScratchpad(row) : null;
}

/* ----------------------------------------------------- memory_kb_links */

/** `mklink_upsert` —— 记忆 ↔ 知识库文档的关联。 */
export function mklinkUpsert(args: Record<string, unknown>): void {
  const l = (args.link ?? {}) as Partial<MemoryKbLinkRecord>;
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO memory_kb_links (
          memory_id, kb_id, doc_id, chunk_ids_json,
          relationship, summary, last_verified_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      str(l.memory_id),
      str(l.kb_id),
      str(l.doc_id),
      str(l.chunk_ids_json, '[]'),
      str(l.relationship),
      str(l.summary),
      str(l.last_verified_at),
    );
}

/** `mklink_list_for_memory` —— 某条记忆的关联。 */
export function mklinkListForMemory(args: Record<string, unknown>): MemoryKbLinkRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM memory_kb_links WHERE memory_id = ?')
    .all(str(args.memoryId)) as Array<Record<string, unknown>>;
  return rows.map(toKbLink);
}

/**
 * `mklink_list_for_memories` —— 批量（**一次查询**替掉 N+1 次 IPC）。
 *
 * ⭐ SQLite 的 `SQLITE_MAX_VARIABLE_NUMBER` 默认 999 ⇒ 分块 500。
 */
export function mklinkListForMemories(args: Record<string, unknown>): MemoryKbLinkRecord[] {
  const ids = Array.isArray(args.memoryIds) ? (args.memoryIds as string[]) : [];
  if (ids.length === 0) return [];
  const db = getMainDb();
  const all: MemoryKbLinkRecord[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db
      .prepare(`SELECT * FROM memory_kb_links WHERE memory_id IN (${placeholders})`)
      .all(...(chunk as never[])) as Array<Record<string, unknown>>;
    all.push(...rows.map(toKbLink));
  }
  return all;
}

/** `mklink_list_for_kb` —— 某个知识库的关联。 */
export function mklinkListForKb(args: Record<string, unknown>): MemoryKbLinkRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM memory_kb_links WHERE kb_id = ?')
    .all(str(args.kbId)) as Array<Record<string, unknown>>;
  return rows.map(toKbLink);
}

/** `mklink_delete_for_memory` —— 清掉某条记忆的关联。 */
export function mklinkDeleteForMemory(args: Record<string, unknown>): void {
  getMainDb().prepare('DELETE FROM memory_kb_links WHERE memory_id = ?').run(str(args.memoryId));
}

/* ---------------------------------------------------- extraction_queue */

/** `extraction_enqueue` —— 入队一条待抽取任务。 */
export function extractionEnqueue(args: Record<string, unknown>): void {
  getMainDb()
    .prepare(
      "INSERT INTO extraction_queue (session_id, turn_count, status, created_at) VALUES (?, ?, 'pending', ?)",
    )
    .run(str(args.sessionId), num(args.turnCount, 0), str(args.now));
}

/** `extraction_list_pending` —— 待处理队列（`created_at ASC`）。 */
export function extractionListPending(args: Record<string, unknown>): ExtractionQueueRecord[] {
  const rows = getMainDb()
    .prepare(
      "SELECT * FROM extraction_queue WHERE status = 'pending' ORDER BY created_at ASC LIMIT ?",
    )
    .all(num(args.limit, 0)) as Array<Record<string, unknown>>;
  return rows.map(toQueueItem);
}

/** `extraction_set_status` —— 改队列项状态。 */
export function extractionSetStatus(args: Record<string, unknown>): void {
  getMainDb()
    .prepare('UPDATE extraction_queue SET status = ? WHERE id = ?')
    .run(str(args.status), num(args.id, 0));
}
