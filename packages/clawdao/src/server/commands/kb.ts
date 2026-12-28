/**
 * `kb_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/knowledge_base.rs`
 *
 * | 命令 | 说明 |
 * |---|---|
 * | `kb_create` | 建知识库（**时间戳是毫秒 epoch 字符串**，不是 RFC3339！） |
 * | `kb_list` / `kb_get` / `kb_delete` | 列表 / 单取 / 删除（**连带删 chunk meta 与文档**） |
 * | `kb_update` | 改 name + description |
 * | `kb_update_status` | 改状态（**只更新传了的字段**） |
 * | `kb_add_document` / `kb_list_documents` / `kb_delete_document` | 文档 CRUD |
 * | `kb_add_chunk_meta` / `kb_list_chunk_metas` | 分块元信息 |
 * | `kb_insert_chunks` / `kb_get_chunk_count` / `kb_delete_chunks_by_kb` | 向量块 |
 * | `kb_delete_chunks_by_document` / `kb_delete_chunks_by_path` | 按文档 / 按文件路径删向量（plan 166 W0-2） |
 * | `kb_search_similar` | 余弦相似度检索（返回 `kb_id` / `document_id` / `file_path`） |
 *
 * ⭐ 字段命名：**record 是 snake_case**（这几个 record 没有 `rename_all`），
 *   而**命令参数是 camelCase**（Tauri v2 的规则）⇒ 别混。
 */

import { createHash } from 'node:crypto';

import { getMainDb } from '../db';

/* ------------------------------------------------------------------ 类型 */

/** Rust `KnowledgeBaseRecord`（snake_case）。 */
export interface KnowledgeBaseRecord {
  id: string;
  name: string;
  description: string;
  source_type: string;
  source_url: string | null;
  status: string;
  document_count: number;
  chunk_count: number;
  embedding_model: string;
  created_at: string;
  updated_at: string;
}

/** Rust `KnowledgeDocumentRecord`（snake_case）。 */
export interface KnowledgeDocumentRecord {
  id: string;
  knowledge_base_id: string;
  file_name: string;
  file_path: string | null;
  file_type: string;
  content: string | null;
  metadata_json: string;
  chunk_count: number;
  created_at: string;
}

/** Rust `KnowledgeChunkMetaRecord`（snake_case）。 */
export interface KnowledgeChunkMetaRecord {
  id: string;
  knowledge_base_id: string;
  document_id: string;
  content: string;
  chunk_index: number;
  start_position: number;
  end_position: number;
  created_at: string;
}

/** Rust `KnowledgeChunkRecord`（snake_case）。 */
export interface KnowledgeChunkRecord {
  id: string;
  knowledge_base_id: string;
  content: string;
  embedding_json: string | null;
  metadata_json: string;
  /* ⭐ plan 166 W0-1 —— 让向量块归属到文件（migration 171 的 4 列）。 */
  /** 归属文档；无文档行的写入路径（kb_add / 记忆晋升）留空。 */
  document_id?: string | null;
  /** 文件身份（空间里 = 相对空间根的路径）；**传了它，id 就由它派生**。 */
  file_path?: string | null;
  /** 文件内容哈希（W1-2 增量索引用；W0 只建列，暂不填）。 */
  content_hash?: string | null;
  /** 产生这条向量的 embedding 模型（W1-4 向量层开关用）。 */
  embedding_model?: string | null;
  /** ⭐ `file_path` 存在时**必填**（见 `kbInsertChunks`）。 */
  chunk_index?: number;
}

/** Rust `ChunkSearchResult`（snake_case）。 */
export interface ChunkSearchResult {
  id: string;
  /** ⭐ plan 166 W0-3 —— 这条块属于哪个知识库（**不再让调用方猜 `kbIds[0]`**）。 */
  kb_id: string;
  document_id: string | null;
  file_path: string | null;
  content: string;
  score: number;
  metadata_json: string;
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

function toKb(r: Record<string, unknown>): KnowledgeBaseRecord {
  return {
    id: str(r.id),
    name: str(r.name),
    description: str(r.description),
    source_type: str(r.source_type),
    source_url: opt(r.source_url),
    status: str(r.status),
    document_count: num(r.document_count),
    chunk_count: num(r.chunk_count),
    embedding_model: str(r.embedding_model),
    created_at: str(r.created_at),
    updated_at: str(r.updated_at),
  };
}

function toDoc(r: Record<string, unknown>): KnowledgeDocumentRecord {
  return {
    id: str(r.id),
    knowledge_base_id: str(r.knowledge_base_id),
    file_name: str(r.file_name),
    file_path: opt(r.file_path),
    file_type: str(r.file_type),
    content: opt(r.content),
    metadata_json: str(r.metadata_json),
    chunk_count: num(r.chunk_count),
    created_at: str(r.created_at),
  };
}

function toChunkMeta(r: Record<string, unknown>): KnowledgeChunkMetaRecord {
  return {
    id: str(r.id),
    knowledge_base_id: str(r.knowledge_base_id),
    document_id: str(r.document_id),
    content: str(r.content),
    chunk_index: num(r.chunk_index),
    start_position: num(r.start_position),
    end_position: num(r.end_position),
    created_at: str(r.created_at),
  };
}

/**
 * ⭐ `kb_create` 的时间戳是**毫秒 epoch 字符串**（Rust 侧
 *   `SystemTime::now().as_millis().to_string()`）⇒ **不是** RFC3339。
 *   照搬，否则与 Rust 侧写进去的行**排序/比较**会不一致。
 */
function nowMillis(): string {
  return String(Date.now());
}

/**
 * ⭐ **chunk 主键的唯一实现**（plan 166 W0-1 / H3）。
 *
 * 旧口径是 `chunk-${sourceDoc}-${index}`，而 `sourceDoc` 是**文件名** ⇒
 * 两个目录下的同名文件（`a/README.md` 与 `b/README.md`）算出同一个 id，
 * 再经 `INSERT OR REPLACE` **静默互相覆盖**。
 *
 * 现在 id = `hash(kb_id + file_path) + index`：
 * - **只由 sidecar 派生**（渲染进程不参与）⇒ 单一机制；W1-2 索引下沉后不用改；
 * - ⚠️ **必须带 `kbId`**：`id` 是整张表的全局主键，只按 `file_path` 派生时，
 *   两个知识库里的同一个相对路径会算出同一个 id ⇒ 后写的把先写的**整行覆盖掉**
 *   （实测：kb1 的块被 kb2 覆盖后，`kb_delete_chunks_by_path(kb1, …)` 删不到任何行）。
 *   这就是 H3 的同类缺陷上移一层，所以 kb 必须进哈希；
 * - 路径不直接进 id（可能很长 / 含分隔符 / 大小写差异）⇒ 取 sha256 前 16 位十六进制（64 bit，
 *   万级文件下碰撞概率可忽略）；
 * - **同一个 kb 里同一个文件的第 N 块永远同一个 id** ⇒ 重建索引是幂等覆盖，不会堆重复行。
 */
export function makeChunkId(kbId: string, filePath: string, index: number): string {
  const digest = createHash('sha256')
    .update(`${kbId}\u0000${filePath}`)
    .digest('hex')
    .slice(0, 16);
  return `c-${digest}-${index}`;
}

/* ------------------------------------------------------- 知识库本体 */

export function kbCreate(args: Record<string, unknown>): void {
  const now = nowMillis();
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO knowledge_bases
         (id, name, description, source_type, source_url, status, document_count,
          chunk_count, embedding_model, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      str(args.kbId),
      str(args.name),
      str(args.description),
      str(args.sourceType),
      opt(args.sourceUrl),
      'indexing',
      0,
      0,
      'nomic-embed-text',
      now,
      now,
    );
}

export function kbList(): KnowledgeBaseRecord[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM knowledge_bases ORDER BY created_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(toKb);
}

export function kbGet(args: Record<string, unknown>): KnowledgeBaseRecord | null {
  const row = getMainDb()
    .prepare('SELECT * FROM knowledge_bases WHERE id = ?')
    .get(str(args.id)) as Record<string, unknown> | undefined;
  return row ? toKb(row) : null;
}

/**
 * `kb_update_status` —— 改状态（**只更新传了的字段**）。
 *
 * ⭐ Rust 侧是**动态拼 SET 子句**，顺序固定：
 *   `status` → `name` → `description` → `document_count` → `chunk_count`
 *   → `updated_at = CURRENT_TIMESTAMP`。
 *   ⇒ 这里保持同样的顺序（可空字段没传就不进 SET）。
 * ⭐ 找不到行 ⇒ Rust 返 `RowNotFound` ⇒ 这里抛错（前端同样收到失败）。
 */
export function kbUpdateStatus(args: Record<string, unknown>): void {
  const sets: string[] = ['status = ?'];
  const params: unknown[] = [str(args.status)];
  if (args.name !== undefined && args.name !== null) {
    sets.push('name = ?');
    params.push(str(args.name));
  }
  if (args.description !== undefined && args.description !== null) {
    sets.push('description = ?');
    params.push(str(args.description));
  }
  if (args.documentCount !== undefined && args.documentCount !== null) {
    sets.push('document_count = ?');
    params.push(num(args.documentCount));
  }
  if (args.chunkCount !== undefined && args.chunkCount !== null) {
    sets.push('chunk_count = ?');
    params.push(num(args.chunkCount));
  }
  sets.push('updated_at = CURRENT_TIMESTAMP');
  params.push(str(args.id));

  const r = getMainDb()
    .prepare(`UPDATE knowledge_bases SET ${sets.join(', ')} WHERE id = ?`)
    .run(...(params as never[]));
  if (Number(r.changes ?? 0) === 0) {
    throw new Error('Knowledge base not found');
  }
}

/** `kb_update` —— 改 name + description。 */
export function kbUpdate(args: Record<string, unknown>): void {
  const r = getMainDb()
    .prepare(
      `UPDATE knowledge_bases
       SET name = ?, description = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
    )
    .run(str(args.name), opt(args.description), str(args.id));
  if (Number(r.changes ?? 0) === 0) {
    throw new Error('Knowledge base not found');
  }
}

/**
 * `kb_delete` —— 删知识库。
 *
 * ⭐ **连带删** chunk meta、文档**与向量块**（Rust 侧同一顺序）⇒ 不留悬挂行。
 *
 * ⚠️ plan 166 W0-2 顺手修的同族缺陷：以前**不删 `knowledge_chunks`**，
 * 而 UI 的确认框写的是「所有文档和索引将被清除」⇒ 删库后向量全部留在表里
 * （`kb_search_similar` 只按 `kbIds` 过滤，删库后不再被查到，但**重新建一个
 * 同 id 的库**就会把旧向量一起召回）。`kb_delete_chunks_by_kb` 保留给「重建索引」。
 */
export function kbDelete(args: Record<string, unknown>): void {
  const db = getMainDb();
  const id = str(args.id);
  db.prepare('DELETE FROM knowledge_chunks_meta WHERE knowledge_base_id = ?').run(id);
  db.prepare('DELETE FROM knowledge_documents WHERE knowledge_base_id = ?').run(id);
  db.prepare('DELETE FROM knowledge_chunks WHERE knowledge_base_id = ?').run(id);
  db.prepare('DELETE FROM knowledge_bases WHERE id = ?').run(id);
}

/* ------------------------------------------------------------- 文档 */

export function kbAddDocument(args: Record<string, unknown>): void {
  const d = (args.doc ?? {}) as Partial<KnowledgeDocumentRecord>;
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO knowledge_documents
         (id, knowledge_base_id, file_name, file_path, file_type, content, metadata_json,
          chunk_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      str(d.id),
      str(d.knowledge_base_id),
      str(d.file_name),
      opt(d.file_path),
      str(d.file_type),
      opt(d.content),
      str(d.metadata_json),
      num(d.chunk_count),
      str(d.created_at),
    );
}

export function kbListDocuments(args: Record<string, unknown>): KnowledgeDocumentRecord[] {
  const rows = getMainDb()
    .prepare(
      'SELECT * FROM knowledge_documents WHERE knowledge_base_id = ? ORDER BY created_at DESC',
    )
    .all(str(args.kbId)) as Array<Record<string, unknown>>;
  return rows.map(toDoc);
}

/**
 * `kb_delete_document` —— 删文档（**连带删它的 chunk meta 与向量**）。
 *
 * ⭐ plan 166 W0-2 / H2：以前只删 meta + documents ⇒ **向量变孤儿且永远删不掉**
 * ⇒ 空间里删掉文件后，检索仍然能召回它的内容。
 *
 * ## 老数据兜底（`document_id` 为 NULL 的既有行）
 *
 * 171 之前写入的块没有 `document_id`，只有 `metadata_json.sourceDoc`
 * （= 当时的 `file_path` 或 `file_name`）。这些行按「同一个 kb + sourceDoc 命中」
 * 兜底删除，并且：
 * - 只在 **`document_id IS NULL`** 时生效 ⇒ 绝不会误删已经归属到别的文档的块；
 * - 先过 `json_valid()` ⇒ metadata_json 是脏 JSON 时不抛错（老数据里确实有）；
 * - 限定在**同一个 kb** 内 ⇒ 别的知识库里同名文件不受影响。
 */
export function kbDeleteDocument(args: Record<string, unknown>): void {
  const db = getMainDb();
  const id = str(args.id);
  const doc = db
    .prepare('SELECT knowledge_base_id, file_name, file_path FROM knowledge_documents WHERE id = ?')
    .get(id) as { knowledge_base_id: string; file_name: string; file_path: string | null } | undefined;

  db.prepare('DELETE FROM knowledge_chunks_meta WHERE document_id = ?').run(id);
  db.prepare('DELETE FROM knowledge_chunks WHERE document_id = ?').run(id);

  if (doc) {
    const identities = [doc.file_path, doc.file_name].filter(
      (v): v is string => typeof v === 'string' && v.length > 0,
    );
    for (const identity of identities) {
      db.prepare(
        `DELETE FROM knowledge_chunks
          WHERE knowledge_base_id = ?
            AND document_id IS NULL
            AND json_valid(metadata_json)
            AND json_extract(metadata_json, '$.sourceDoc') = ?`,
      ).run(doc.knowledge_base_id, identity);
    }
  }

  db.prepare('DELETE FROM knowledge_documents WHERE id = ?').run(id);
}

/* -------------------------------------------------------- chunk meta */

export function kbAddChunkMeta(args: Record<string, unknown>): void {
  const c = (args.chunk ?? {}) as Partial<KnowledgeChunkMetaRecord>;
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO knowledge_chunks_meta
         (id, knowledge_base_id, document_id, content, chunk_index, start_position,
          end_position, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      str(c.id),
      str(c.knowledge_base_id),
      str(c.document_id),
      str(c.content),
      num(c.chunk_index),
      num(c.start_position),
      num(c.end_position),
      str(c.created_at),
    );
}

export function kbListChunkMetas(args: Record<string, unknown>): KnowledgeChunkMetaRecord[] {
  const rows = getMainDb()
    .prepare(
      'SELECT * FROM knowledge_chunks_meta WHERE knowledge_base_id = ? ORDER BY chunk_index ASC',
    )
    .all(str(args.kbId)) as Array<Record<string, unknown>>;
  return rows.map(toChunkMeta);
}

/* ----------------------------------------------------------- 向量块 */

/**
 * `kb_insert_chunks` —— 写入向量块。
 *
 * ⭐ plan 166 W0-1：
 * - **传了 `file_path` ⇒ id 由 `(file_path, chunk_index)` 派生**（`makeChunkId`），
 *   传入的 `id` 被忽略；此时 `chunk_index` **必须是有限数字** —— 缺了就抛错，
 *   因为「同一个文件的所有块都塌成 index 0」会静默丢数据（宁可炸也不悄悄覆盖）。
 * - 没传 `file_path`（老调用路径 / 没有文件身份的写入）⇒ 沿用传入的 `id`。
 * - 4 个新列（`document_id` / `file_path` / `content_hash` / `embedding_model`）
 *   **必须显式列进 INSERT**：`INSERT OR REPLACE` 是「删了再插」，
 *   漏列会把这些列重置成 NULL。
 *
 * @returns 实际落库的 id（调用方要用它写链接，**不要**再用自己手里的 id）。
 */
export function kbInsertChunks(args: Record<string, unknown>): string[] {
  const chunks = Array.isArray(args.chunks) ? (args.chunks as KnowledgeChunkRecord[]) : [];
  const db = getMainDb();
  const ids: string[] = [];
  for (const c of chunks) {
    const filePath = opt(c.file_path);
    let id: string;
    if (filePath) {
      const index = c.chunk_index;
      if (typeof index !== 'number' || !Number.isFinite(index)) {
        throw new Error(
          'kb_insert_chunks: 传了 file_path 就必须传数字 chunk_index（否则同一个文件的块会全部塌成同一行）',
        );
      }
      id = makeChunkId(str(c.knowledge_base_id), filePath, index);
    } else {
      id = str(c.id);
    }

    db.prepare(
      `INSERT OR REPLACE INTO knowledge_chunks
         (id, knowledge_base_id, content, embedding_json, metadata_json,
          document_id, file_path, content_hash, embedding_model)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      str(c.knowledge_base_id),
      str(c.content),
      opt(c.embedding_json),
      str(c.metadata_json),
      opt(c.document_id),
      filePath,
      opt(c.content_hash),
      opt(c.embedding_model),
    );
    ids.push(id);
  }
  return ids;
}

export function kbGetChunkCount(args: Record<string, unknown>): number {
  const row = getMainDb()
    .prepare('SELECT COUNT(*) AS n FROM knowledge_chunks WHERE knowledge_base_id = ?')
    .get(str(args.kbId)) as { n: number };
  return Number(row?.n ?? 0);
}

export function kbDeleteChunksByKb(args: Record<string, unknown>): number {
  const r = getMainDb()
    .prepare('DELETE FROM knowledge_chunks WHERE knowledge_base_id = ?')
    .run(str(args.kbId));
  return Number(r.changes ?? 0);
}

/**
 * `kb_delete_chunks_by_document` —— 删某个文档的向量（plan 166 W0-2 / H2）。
 *
 * ⭐ 按 **`document_id` 列**删，不是按 id 删：两个文档可能共享同一批 id
 * （同一个 `file_path` 被重复导入），按 id 删会把**另一个还活着的文档**的向量一起删掉。
 *
 * @returns 实际删掉的行数。
 */
export function kbDeleteChunksByDocument(args: Record<string, unknown>): number {
  const r = getMainDb()
    .prepare('DELETE FROM knowledge_chunks WHERE document_id = ?')
    .run(str(args.documentId));
  return Number(r.changes ?? 0);
}

/**
 * `kb_delete_chunks_by_path` —— 删某个文件路径的向量（plan 166 W0-2）。
 *
 * 用途：**文件改名 / 被删** ⇒ 旧路径的向量必须消失（否则检索还能召回已删内容）。
 * W1-2 的空间索引器按「空间里的文件」索引，没有 `knowledge_documents` 行，
 * 只能按 `(kb, file_path)` 删。
 *
 * ⚠️ `kbId` 必填 —— 不带 kb 就成了跨库删除。
 */
export function kbDeleteChunksByPath(args: Record<string, unknown>): number {
  const r = getMainDb()
    .prepare('DELETE FROM knowledge_chunks WHERE knowledge_base_id = ? AND file_path = ?')
    .run(str(args.kbId), str(args.filePath));
  return Number(r.changes ?? 0);
}

/**
 * ⭐ Rust `cosine_similarity` 的逐字镜像。
 *
 * - 长度不等 ⇒ 直接 0.0（**不是**截断比较）；
 * - 分母为 0 ⇒ 0.0。
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0.0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA * magB);
  return denom === 0.0 ? 0.0 : dot / denom;
}

/**
 * `kb_search_similar` —— 余弦相似度检索。
 *
 * ⭐ 语义（照搬 Rust）：
 *   1. 按 `kbIds` 取出全部 chunk；
 *   2. `embedding_json` 缺失 / 解析失败 / 为空 ⇒ **跳过**；
 *   3. 分数 `>= threshold` 才保留；
 *   4. 按分数**降序**排序，取前 `topK`。
 */
export function kbSearchSimilar(args: Record<string, unknown>): ChunkSearchResult[] {
  const kbIds = Array.isArray(args.kbIds) ? (args.kbIds as string[]) : [];
  const queryEmbedding = Array.isArray(args.queryEmbedding)
    ? (args.queryEmbedding as number[])
    : [];
  const topK = args.topK === undefined || args.topK === null ? 5 : num(args.topK);
  const threshold = args.threshold === undefined || args.threshold === null ? 0.5 : num(args.threshold);

  if (kbIds.length === 0) return [];

  const placeholders = kbIds.map(() => '?').join(',');
  const rows = getMainDb()
    .prepare(
      `SELECT id, knowledge_base_id, document_id, file_path, content, embedding_json, metadata_json
         FROM knowledge_chunks WHERE knowledge_base_id IN (${placeholders})`,
    )
    .all(...(kbIds as never[])) as Array<Record<string, unknown>>;

  const results: ChunkSearchResult[] = [];
  for (const row of rows) {
    const embeddingJson = opt(row.embedding_json);
    if (!embeddingJson) continue;
    let embedding: number[];
    try {
      const parsed = JSON.parse(embeddingJson);
      if (!Array.isArray(parsed)) continue;
      embedding = parsed as number[];
    } catch {
      continue; // Rust：`unwrap_or_default()` ⇒ 空 vec ⇒ 跳过
    }
    if (embedding.length === 0) continue;
    const score = cosineSimilarity(queryEmbedding, embedding);
    if (score >= threshold) {
      results.push({
        id: str(row.id),
        // ⭐ plan 166 W0-3 —— 如实回报这条块属于哪个 kb / 哪个文档 / 哪个文件，
        //   调用方不再需要「猜 kbIds[0]」（kbBridge 以前就是这么猜错的）。
        kb_id: str(row.knowledge_base_id),
        document_id: opt(row.document_id),
        file_path: opt(row.file_path),
        content: str(row.content),
        score,
        metadata_json: str(row.metadata_json),
      });
    }
  }
  // ⭐ 降序（Rust：`sort_by(|a, b| b.score.partial_cmp(&a.score))`）
  results.sort((x, y) => y.score - x.score);
  return results.slice(0, Math.max(0, topK));
}
