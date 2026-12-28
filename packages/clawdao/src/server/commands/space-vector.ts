/**
 * `space_vector_*` —— **空间向量层的开关 / 增量 / 检索**（plan 166 W1-4）。
 *
 * ## ⚠️ 先说清楚这一层的边界（2026-12-05 实测，W0-6 的前提被证伪）
 *
 * plan §4.2 的 W0-6 决策门写「sidecar 能读到同一份 `models.json` + `auth.json`
 * ⇒ 新增一个薄客户端即可」。**实施时取证发现这个前提不成立**：
 *
 * · sidecar 的 `~/.clawdao/models.json` 是 **pi-ai 的 provider 注册表**（`pi-runtime.ts:494`），
 *   `auth.json` 是 pi-ai 的凭证存储；
 * · 而**embedding 端点与能力绑定**（`activeModelByCapability.embedding`、`baseUrl`、apiKey）
 *   存在**渲染进程的 Tauri store**（`services/llm/storage.ts` 的 `clawdao.models.v1`）
 *   —— sidecar **读不到**；
 * · 渲染侧的 `llmClient.embed` 也是从**渲染进程**直连 `{baseUrl}/embeddings`
 *   （走 Tauri HTTP Proxy），**从不经过 sidecar**。
 *
 * ⇒ 落地形态改为 W0-6 自己写好的那条降级路径：**渲染进程算 embedding，sidecar 只存**
 * （分块用既有的 `services/knowledgeBase/chunker.ts`，embedding 用既有的
 * `services/knowledgeBase/embedding.ts` —— **不新写第二套**）。
 *
 * ## 由此产生的硬约束（必须写进用户可见文案）
 *
 * 1. **向量只能在应用开着、渲染进程活着时更新** —— cron 与 sidecar watcher
 *    驱动的自动索引**更新不了向量**（它们没有 embedding 通路）。
 * 2. **开关默认关**（用户裁决 Q8 / D11）：关着的时候**零模型调用**
 *    （`space_vector_search` / `space_vector_pending` 在关着时**不做任何事**）。
 * 3. **默认走本地端点**（D8 精确化）：用户选的是本地 OpenAI-compatible 端点
 *    （ollama / llama.cpp / vLLM）就不上传；选远程模型 = 显式上传，UI 必须明示。
 *    **没有可用端点时向量层不可用**，不许承诺开箱即用。
 *
 * ## 单一机制
 *
 * · 块的 id 由 `commands/kb.ts#makeChunkId` 派生（本模块**不**自己算）；
 * · 检索走 `commands/kb.ts#kbSearchSimilar`（本模块只把 kb_id 固定成 `'space'`）；
 * · 存 / 删走渲染侧既有的 `services/knowledgeBase/vectorStore.ts`（本模块**不**提供第二条写入通道）。
 *
 * @module server/commands/space-vector
 */

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';
import { kbSearchSimilar, type ChunkSearchResult } from './kb';
import { resolveSpaceRoot } from './space';
import { SPACE_INDEX_EXTENSIONS } from './space-index';

/**
 * 空间向量块的 `knowledge_base_id`。
 *
 * ⚠️ **常量，不把根路径编进去**。编进去的话换根后老根的向量永远删不掉
 * （没有一个命令会知道要去清哪个 id）；常量 + 换根整库清掉（靠
 * `space_vector_settings.root_path` 发现）才是能自愈的形态。
 */
export const SPACE_VECTOR_KB_ID = 'space';

/** 单次 `space_vector_pending` 最多回多少个待处理文件。 */
export const SPACE_VECTOR_PENDING_LIMIT = 200;

interface SettingsRow {
  enabled: number;
  root_path: string | null;
  updated_at: string;
}

export interface SpaceVectorSettings {
  rootPath: string;
  enabled: boolean;
  /** 这些向量是为哪个根建的（`null` = 还没建过）。 */
  indexedRootPath: string | null;
  /** 库里存的根与当前根不一致 ⇒ 现有向量属于另一个根，调用方应整库清掉重建。 */
  rootChanged: boolean;
  updatedAt: string;
}

/**
 * 确保 `knowledge_bases` 里有 id = `'space'` 的那一行。
 *
 * ⭐ 2026-12-05 实测踩到的硬约束：`knowledge_chunks.knowledge_base_id` 有
 * **外键**指向 `knowledge_bases(id)`（`migrations/002_schema.sql:16`）⇒
 * 不先建这一行，渲染进程写向量时会直接 `FOREIGN KEY constraint failed`。
 *
 * · 每次 `pending` 都调一次 ⇒ 用户在旧「知识库」界面里把这行删掉也能自愈；
 * · `INSERT OR IGNORE` ⇒ 不会覆盖用户改过的 name / status；
 * · 这一行会出现在 `kb_list` 里 —— 这是**诚实**的：空间向量层确实是一个知识库。
 *   ⚠️ 旧界面可以对它点「删除知识库」⇒ 向量被清掉；下次 `pending` 会把行补回来，
 *   代价是重新建索引（可接受，且不会留下悬挂行）。
 */
function ensureKbRow(root: string): void {
  const now = nowRfc3339();
  getMainDb()
    .prepare(
      `INSERT OR IGNORE INTO knowledge_bases
         (id, name, description, source_type, source_url, status,
          document_count, chunk_count, embedding_model, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, 'ready', 0, 0, NULL, ?, ?)`,
    )
    .run(
      SPACE_VECTOR_KB_ID,
      '空间（语义索引）',
      `空间根 ${root} 的向量索引（plan 166 W1-4）`,
      'space',
      now,
      now,
    );
}

function readSettings(): SettingsRow {
  const row = getMainDb()
    .prepare('SELECT enabled, root_path, updated_at FROM space_vector_settings WHERE id = 1')
    .get() as SettingsRow | undefined;
  return row ?? { enabled: 0, root_path: null, updated_at: '' };
}

function toSettings(root: string, row: SettingsRow): SpaceVectorSettings {
  return {
    rootPath: root,
    enabled: row.enabled === 1,
    indexedRootPath: row.root_path,
    rootChanged: row.root_path !== null && row.root_path !== root,
    updatedAt: row.updated_at,
  };
}

/** `space_vector_get_settings` —— 开关现状（**不触发任何模型调用**）。 */
export function spaceVectorGetSettings(_args?: Record<string, unknown>): SpaceVectorSettings {
  return toSettings(resolveSpaceRoot(), readSettings());
}

/**
 * `space_vector_set_settings` —— 开 / 关向量层。
 *
 * ⚠️ **关掉不删已有向量**（删是破坏性动作，且用户可能只是暂时关）。
 * 关掉之后 `space_vector_search` / `space_vector_pending` 都变成 no-op
 * ⇒ 零模型调用（plan §6 判据 6）。
 */
export function spaceVectorSetSettings(args: Record<string, unknown>): SpaceVectorSettings {
  const root = resolveSpaceRoot();
  const enabled = args.enabled === true;
  if (enabled) ensureKbRow(root);
  const db = getMainDb();
  db.prepare(
    `INSERT INTO space_vector_settings (id, enabled, root_path, updated_at)
     VALUES (1, ?, NULL, ?)
     ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
  ).run(enabled ? 1 : 0, nowRfc3339());
  return toSettings(root, readSettings());
}

/**
 * 换根时把向量整库清掉，并记下新根。
 *
 * ⭐ 为什么在 sidecar 做（而不是让渲染进程自己判断）：删向量只有一处实现
 * （`knowledge_chunks` 的 kb_id = `'space'`），谁判断「该不该清」不该散在多处。
 */
function clearIfRootChanged(root: string): boolean {
  const row = readSettings();
  if (row.root_path === null || row.root_path === root) return false;
  getMainDb().prepare('DELETE FROM knowledge_chunks WHERE knowledge_base_id = ?').run(SPACE_VECTOR_KB_ID);
  getMainDb()
    .prepare('UPDATE space_vector_settings SET root_path = ?, updated_at = ? WHERE id = 1')
    .run(root, nowRfc3339());
  return true;
}

function markRoot(root: string): void {
  getMainDb()
    .prepare('UPDATE space_vector_settings SET root_path = ?, updated_at = ? WHERE id = 1')
    .run(root, nowRfc3339());
}

export interface SpaceVectorPendingFile {
  filePath: string;
  contentHash: string | null;
}

export interface SpaceVectorPendingResult {
  rootPath: string;
  enabled: boolean;
  /** 这次调用是否因为换根清了库（调用方据此提示「已重建」）。 */
  rootCleared: boolean;
  /** 索引里有、但向量缺失 / 哈希变了 / 模型变了的文件。 */
  pending: SpaceVectorPendingFile[];
  /** 有向量、但索引里已经没有的文件（被删 / 改名）⇒ 调用方要删掉它们的向量。 */
  stale: string[];
  /** 索引里的文件总数（`pending` 可能被 limit 截断）。 */
  totalFiles: number;
  truncated: boolean;
}

/**
 * `space_vector_pending` —— **严格增量**的判据在这里，不在渲染进程。
 *
 * 一个文件「不用重算」当且仅当：索引里的 `(file_path, content_hash)` 与向量表里
 * 已有的一致，**且** embedding 模型没变（传了 `embeddingModel` 时）。
 * ⇒ 内容没变 ⇒ 一个 embedding 都不发（plan §2.1「严格增量：内容没变不重算」）。
 *
 * ⚠️ 开关关着 ⇒ 直接返回空（**不做任何事**）。
 */
export function spaceVectorPending(args?: Record<string, unknown>): SpaceVectorPendingResult {
  const root = resolveSpaceRoot();
  const settings = readSettings();
  const empty: SpaceVectorPendingResult = {
    rootPath: root,
    enabled: settings.enabled === 1,
    rootCleared: false,
    pending: [],
    stale: [],
    totalFiles: 0,
    truncated: false,
  };
  if (settings.enabled !== 1) return empty;

  const rootCleared = clearIfRootChanged(root);
  ensureKbRow(root); // ⭐ 自愈：行被旧界面删掉后也能继续写向量
  const db = getMainDb();

  const total = db
    .prepare('SELECT COUNT(*) AS n FROM kb_file_index WHERE root_path = ?')
    .get(root) as { n?: number } | undefined;
  const totalFiles = Number(total?.n ?? 0);

  const embeddingModel =
    typeof args?.embeddingModel === 'string' && args.embeddingModel.trim()
      ? args.embeddingModel.trim()
      : null;

  const rawLimit = args?.limit;
  const limit =
    typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(Math.floor(rawLimit), SPACE_VECTOR_PENDING_LIMIT)
      : SPACE_VECTOR_PENDING_LIMIT;

  // 换了 embedding 模型 ⇒ 旧向量全部作废（维度都可能不一样）
  const modelClause = embeddingModel ? 'AND c.embedding_model = ?' : '';
  // ⭐ plan 166 W1-6：索引里现在也有 CSV / DOCX，但**向量层只吃 md / txt**
  //   （plan §2.1 明写「开启时只索引 md/txt」）。渲染侧用 `read_text_file` 读内容，
  //   读 CSV / DOCX 得到的是二进制垃圾 ⇒ 会把垃圾嵌成向量并静默「成功」。
  //   ⇒ 在 sidecar 这里按扩展名收窄，**不**让它们进 pending。
  const extClause = SPACE_INDEX_EXTENSIONS.map(() => 'i.file_path LIKE ?').join(' OR ');
  const extParams = SPACE_INDEX_EXTENSIONS.map((e) => `%${e}`);
  // ⭐ 顺序必须跟 SQL 文本一致：root → 扩展名 LIKE → kb_id → （模型）→ limit。
  const pendingParams: unknown[] = [root, ...extParams, SPACE_VECTOR_KB_ID];
  if (embeddingModel) pendingParams.push(embeddingModel);
  pendingParams.push(limit);

  const pendingRows = db
    .prepare(
      `SELECT i.file_path AS file_path, i.content_hash AS content_hash
         FROM kb_file_index i
        WHERE i.root_path = ?
          AND (${extClause})
          AND NOT EXISTS (
                SELECT 1 FROM knowledge_chunks c
                 WHERE c.knowledge_base_id = ?
                   AND c.file_path = i.file_path
                   AND c.content_hash IS NOT NULL
                   AND c.content_hash = i.content_hash
                   ${modelClause}
              )
        ORDER BY i.file_path
        LIMIT ?`,
    )
    .all(...(pendingParams as never[])) as Array<{
    file_path: string;
    content_hash: string | null;
  }>;

  const staleRows = db
    .prepare(
      `SELECT DISTINCT c.file_path AS file_path
         FROM knowledge_chunks c
        WHERE c.knowledge_base_id = ?
          AND c.file_path IS NOT NULL
          AND NOT EXISTS (
                SELECT 1 FROM kb_file_index i
                 WHERE i.root_path = ? AND i.file_path = c.file_path
              )
        ORDER BY c.file_path`,
    )
    .all(SPACE_VECTOR_KB_ID, root) as Array<{ file_path: string }>;

  return {
    rootPath: root,
    enabled: true,
    rootCleared,
    pending: pendingRows.map((r) => ({ filePath: r.file_path, contentHash: r.content_hash ?? null })),
    stale: staleRows.map((r) => r.file_path),
    totalFiles,
    truncated: pendingRows.length >= limit && totalFiles > pendingRows.length,
  };
}

export interface SpaceVectorHit {
  filePath: string | null;
  content: string;
  score: number;
  /** 块在文件里的序号（`chunk_index`，来自 metadata）。 */
  chunkIndex: number | null;
}

export interface SpaceVectorSearchResult {
  enabled: boolean;
  hits: SpaceVectorHit[];
}

/**
 * `space_vector_search` —— 向量语义检索（**余弦相似度由 sidecar 算**，与手动导入的 KB 同一实现）。
 *
 * ⚠️ 开关关着 ⇒ `hits: []` 且 `enabled: false`。调用方**必须**先看 `enabled`
 * 再决定要不要为查询串发 embedding —— 否则「关着也在调模型」。
 */
export function spaceVectorSearch(args: Record<string, unknown>): SpaceVectorSearchResult {
  const settings = readSettings();
  if (settings.enabled !== 1) return { enabled: false, hits: [] };

  const queryEmbedding = Array.isArray(args.queryEmbedding)
    ? (args.queryEmbedding as number[])
    : [];
  if (queryEmbedding.length === 0) return { enabled: true, hits: [] };

  const raw: ChunkSearchResult[] = kbSearchSimilar({
    kbIds: [SPACE_VECTOR_KB_ID],
    queryEmbedding,
    topK: args.topK,
    threshold: args.threshold,
  });

  return {
    enabled: true,
    hits: raw.map((r) => {
      let chunkIndex: number | null = null;
      try {
        const meta = JSON.parse(r.metadata_json || '{}') as { index?: unknown };
        if (typeof meta.index === 'number') chunkIndex = meta.index;
      } catch {
        /* 坏 metadata ⇒ 不给行号，不让一条坏行把整个结果打挂 */
      }
      return { filePath: r.file_path ?? null, content: r.content, score: r.score, chunkIndex };
    }),
  };
}

export interface SpaceVectorStatus {
  rootPath: string;
  enabled: boolean;
  rootChanged: boolean;
  /** 已建向量的块数。 */
  chunkCount: number;
  /** 已建向量的文件数。 */
  vectorFileCount: number;
  /** 索引里的文件数（上限：还没建索引时为 0）。 */
  indexedFileCount: number;
}

/** `space_vector_status` —— 面板用（**不触发扫描、不触发模型调用**）。 */
export function spaceVectorStatus(_args?: Record<string, unknown>): SpaceVectorStatus {
  const root = resolveSpaceRoot();
  const settings = readSettings();
  const db = getMainDb();

  const chunkRow = db
    .prepare(
      `SELECT COUNT(*) AS chunks, COUNT(DISTINCT file_path) AS files
         FROM knowledge_chunks WHERE knowledge_base_id = ?`,
    )
    .get(SPACE_VECTOR_KB_ID) as { chunks?: number; files?: number } | undefined;
  const indexRow = db
    .prepare('SELECT COUNT(*) AS n FROM kb_file_index WHERE root_path = ?')
    .get(root) as { n?: number } | undefined;

  return {
    rootPath: root,
    enabled: settings.enabled === 1,
    rootChanged: settings.root_path !== null && settings.root_path !== root,
    chunkCount: Number(chunkRow?.chunks ?? 0),
    vectorFileCount: Number(chunkRow?.files ?? 0),
    indexedFileCount: Number(indexRow?.n ?? 0),
  };
}

/**
 * 记下「这些向量是为当前根建的」。
 *
 * 渲染进程写完一批向量后调它 —— 否则 `rootChanged` 会一直是 true，
 * 下一次 `pending` 又把库清了。
 */
export function spaceVectorMarkRoot(_args?: Record<string, unknown>): SpaceVectorStatus {
  const root = resolveSpaceRoot();
  const settings = readSettings();
  if (settings.enabled === 1) markRoot(root);
  return spaceVectorStatus();
}
