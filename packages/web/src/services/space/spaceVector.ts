/**
 * services/space/spaceVector —— **空间向量层在渲染进程的唯一出口**（plan 166 W1-4）。
 *
 * ## ⚠️ 为什么 embedding 在渲染进程算（而不是 sidecar）
 *
 * plan §4.2 的 W0-6 决策门假设「sidecar 能读到同一份 models.json + auth.json ⇒
 * 加个薄客户端即可」。**2026-12-05 实施时取证发现这个前提不成立**：
 *
 * · sidecar 的 `~/.clawdao/models.json` 是 **pi-ai 的 provider 注册表**，`auth.json` 是它的凭证；
 * · 而 embedding 端点绑定（`activeModelByCapability.embedding` / `baseUrl` / apiKey）
 *   在**渲染进程的 Tauri store**（`services/llm/storage.ts`）—— sidecar 读不到；
 * · `llmClient.embed` 也是从渲染进程直连 `{baseUrl}/embeddings`（Tauri HTTP Proxy），不经过 sidecar。
 *
 * ⇒ 走 W0-6 自己写好的降级路径：**渲染进程算 embedding，sidecar 只存**。
 * 分块复用 `services/knowledgeBase/chunker.ts`、embedding 复用 `services/knowledgeBase/embedding.ts`、
 * 存 / 删复用 `services/knowledgeBase/vectorStore.ts` —— **不新写第二套**。
 *
 * ## 由此产生的硬约束（必须写进用户可见文案）
 *
 * 1. **向量只在应用开着、渲染进程活着时更新**。sidecar 的 watcher 与 cron
 *    **更新不了向量**（它们没有 embedding 通路）⇒ 面板要如实说明。
 * 2. **开关默认关**；关着 ⇒ 这里每个函数都**早退**，一个模型调用都不发
 *    （plan §6 判据 6）。
 * 3. **默认走本地端点**（D8 精确化）；选远程模型 = 显式上传，UI 必须明示；
 *    **没有可用端点时向量层不可用**，不许承诺开箱即用。
 */

import { invoke } from '../tauri';
import { chunkDocument } from '../knowledgeBase/chunker';
import { describeEmbeddingTarget, embedTextsWithModel, type EmbeddingTargetInfo } from '../knowledgeBase/embedding';
import { deleteByPath, insertChunks } from '../knowledgeBase/vectorStore';

/** 空间向量块的 `knowledge_base_id`（与 sidecar `SPACE_VECTOR_KB_ID` 一致）。 */
export const SPACE_VECTOR_KB_ID = 'space';

/** 单次 `indexSpaceVectors()` 最多处理多少个文件（防一次点「立即建索引」把 UI 卡死）。 */
export const SPACE_VECTOR_BATCH = 20;

export interface SpaceVectorSettings {
  rootPath: string;
  enabled: boolean;
  indexedRootPath: string | null;
  rootChanged: boolean;
  updatedAt: string;
}

export interface SpaceVectorStatus {
  rootPath: string;
  enabled: boolean;
  rootChanged: boolean;
  chunkCount: number;
  vectorFileCount: number;
  indexedFileCount: number;
}

export interface SpaceVectorPendingFile {
  filePath: string;
  contentHash: string | null;
}

export interface SpaceVectorPending {
  rootPath: string;
  enabled: boolean;
  rootCleared: boolean;
  pending: SpaceVectorPendingFile[];
  stale: string[];
  totalFiles: number;
  truncated: boolean;
}

export interface SpaceVectorHit {
  filePath: string | null;
  content: string;
  score: number;
  chunkIndex: number | null;
}

function asRecord(raw: unknown, what: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`${what} returned a non-object value (${typeof raw})`);
  }
  return raw as Record<string, unknown>;
}

function asArray<T>(raw: unknown, field: string, what: string): T[] {
  if (!Array.isArray(raw)) throw new Error(`${what} returned an invalid ${field} field`);
  return raw as T[];
}

/** 开关现状（**不触发任何模型调用**）。 */
export async function fetchVectorSettings(): Promise<SpaceVectorSettings> {
  const r = asRecord(await invoke<unknown>('space_vector_get_settings', {}), 'space_vector_get_settings');
  return {
    rootPath: String(r.rootPath ?? ''),
    enabled: r.enabled === true,
    indexedRootPath: typeof r.indexedRootPath === 'string' ? r.indexedRootPath : null,
    rootChanged: r.rootChanged === true,
    updatedAt: String(r.updatedAt ?? ''),
  };
}

/** 开 / 关向量层（**关掉不删已有向量**）。 */
export async function setVectorEnabled(enabled: boolean): Promise<SpaceVectorSettings> {
  const r = asRecord(
    await invoke<unknown>('space_vector_set_settings', { enabled }),
    'space_vector_set_settings',
  );
  return {
    rootPath: String(r.rootPath ?? ''),
    enabled: r.enabled === true,
    indexedRootPath: typeof r.indexedRootPath === 'string' ? r.indexedRootPath : null,
    rootChanged: r.rootChanged === true,
    updatedAt: String(r.updatedAt ?? ''),
  };
}

/** 面板用（**不触发扫描、不触发模型调用**）。 */
export async function fetchVectorStatus(): Promise<SpaceVectorStatus> {
  const r = asRecord(await invoke<unknown>('space_vector_status', {}), 'space_vector_status');
  return {
    rootPath: String(r.rootPath ?? ''),
    enabled: r.enabled === true,
    rootChanged: r.rootChanged === true,
    chunkCount: Number(r.chunkCount ?? 0),
    vectorFileCount: Number(r.vectorFileCount ?? 0),
    indexedFileCount: Number(r.indexedFileCount ?? 0),
  };
}

/** 哪些文件需要（重新）算向量；哪些文件的向量该删。开关关着 ⇒ 空。 */
export async function fetchVectorPending(opts?: {
  embeddingModel?: string;
  limit?: number;
}): Promise<SpaceVectorPending> {
  const r = asRecord(
    await invoke<unknown>('space_vector_pending', {
      ...(opts?.embeddingModel ? { embeddingModel: opts.embeddingModel } : {}),
      ...(opts?.limit ? { limit: opts.limit } : {}),
    }),
    'space_vector_pending',
  );
  return {
    rootPath: String(r.rootPath ?? ''),
    enabled: r.enabled === true,
    rootCleared: r.rootCleared === true,
    pending: asArray<SpaceVectorPendingFile>(r.pending, 'pending', 'space_vector_pending'),
    stale: asArray<string>(r.stale, 'stale', 'space_vector_pending'),
    totalFiles: Number(r.totalFiles ?? 0),
    truncated: r.truncated === true,
  };
}

/** 当前会被用的 embedding 端点；`null` = 没有可用端点（向量层不可用）。 */
export function currentEmbeddingTarget(): EmbeddingTargetInfo | null {
  return describeEmbeddingTarget();
}

export interface SpaceVectorIndexReport {
  /** 开关关着 ⇒ 什么都没做（**零模型调用**）。 */
  skipped: 'disabled' | 'no-target' | null;
  /** 真的建了向量的文件数。 */
  indexedFiles: number;
  /** 写进去的块数。 */
  indexedChunks: number;
  /** 删掉向量的历史文件数（被删 / 改名）。 */
  staleRemoved: number;
  /** 换根导致的整库清空。 */
  rootCleared: boolean;
  /** 单个文件失败（**不中断整批**）。 */
  failed: Array<{ filePath: string; error: string }>;
  /** 本批之后还剩多少待处理（`> 0` ⇒ 需要再点一次）。 */
  remaining: number;
  /** 用的哪个模型（写进 `embedding_model` 列）。 */
  model: string | null;
}

/**
 * 把空间里「需要（重新）算向量」的文件补上 —— **严格增量**：
 * 只有内容哈希变了 / 换了 embedding 模型 / 新文件才会发 embedding。
 *
 * ⭐ 开关关着 ⇒ **一个模型调用都不发**（plan §6 判据 6）。
 * ⭐ 单个文件失败不中断整批（一个坏文件不该让整次建索引白跑）。
 */
export async function indexSpaceVectors(opts?: { batch?: number }): Promise<SpaceVectorIndexReport> {
  const report: SpaceVectorIndexReport = {
    skipped: null,
    indexedFiles: 0,
    indexedChunks: 0,
    staleRemoved: 0,
    rootCleared: false,
    failed: [],
    remaining: 0,
    model: null,
  };

  const settings = await fetchVectorSettings();
  if (!settings.enabled) {
    report.skipped = 'disabled';
    return report;
  }

  const target = currentEmbeddingTarget();
  if (!target) {
    report.skipped = 'no-target';
    return report;
  }
  report.model = target.model;

  const batch = opts?.batch && opts.batch > 0 ? Math.min(opts.batch, SPACE_VECTOR_BATCH) : SPACE_VECTOR_BATCH;
  const pending = await fetchVectorPending({ embeddingModel: target.model, limit: batch });
  report.rootCleared = pending.rootCleared;

  // ① 先清掉「索引里已经没有」的文件的向量（被删 / 改名）
  for (const filePath of pending.stale) {
    try {
      await deleteByPath(SPACE_VECTOR_KB_ID, filePath);
      report.staleRemoved++;
    } catch (err) {
      report.failed.push({ filePath, error: err instanceof Error ? err.message : String(err) });
    }
  }

  // ② 再补待处理的文件
  for (const file of pending.pending) {
    try {
      const content = await invoke<string>('read_text_file', {
        root: pending.rootPath,
        path: file.filePath,
      });
      const chunks = chunkDocument(content, file.filePath);
      if (chunks.length === 0) continue;

      const { vectors } = await embedTextsWithModel(chunks.map((c) => c.content));
      // 先删旧块再写新块：块数变了也不会留下幽灵块
      await deleteByPath(SPACE_VECTOR_KB_ID, file.filePath);
      await insertChunks(
        SPACE_VECTOR_KB_ID,
        chunks.map((chunk, i) => ({
          chunk,
          embedding: vectors[i] ?? [],
          documentId: null,
          filePath: file.filePath,
          contentHash: file.contentHash,
          embeddingModel: target.model,
        })),
      );
      report.indexedFiles++;
      report.indexedChunks += chunks.length;
    } catch (err) {
      report.failed.push({
        filePath: file.filePath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ③ 记下「这些向量是为当前根建的」（否则下次 pending 会误判成换根）
  await invoke<unknown>('space_vector_mark_root', {});

  const after = await fetchVectorPending({ embeddingModel: target.model, limit: 1 });
  report.remaining = after.pending.length > 0 ? Math.max(after.pending.length, 1) : 0;
  return report;
}

/**
 * 语义检索（**开关关着 ⇒ 不发 embedding，返回空**）。
 *
 * ⭐ `enabled === false` 时**绝不能**先去 embed 查询串 —— 那就是「关着也在调模型」。
 */
export async function searchSpaceVectors(
  query: string,
  opts?: { topK?: number; threshold?: number },
): Promise<{ enabled: boolean; hits: SpaceVectorHit[] }> {
  const settings = await fetchVectorSettings();
  if (!settings.enabled) return { enabled: false, hits: [] };
  if (!query.trim()) return { enabled: true, hits: [] };

  const { vectors } = await embedTextsWithModel([query]);
  const queryEmbedding = vectors[0] ?? [];
  if (queryEmbedding.length === 0) return { enabled: true, hits: [] };

  const r = asRecord(
    await invoke<unknown>('space_vector_search', {
      queryEmbedding,
      topK: opts?.topK ?? 8,
      threshold: opts?.threshold ?? 0.3,
    }),
    'space_vector_search',
  );
  return {
    enabled: r.enabled === true,
    hits: asArray<SpaceVectorHit>(r.hits, 'hits', 'space_vector_search'),
  };
}
