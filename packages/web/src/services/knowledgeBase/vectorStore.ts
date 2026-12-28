/**
 * Vector Store Service — sidecar SQLite 后端（v1.0.4 起；plan 166 W0-1/2/3 改造）
 * 向量以 JSON 存在 sidecar 的 `knowledge_chunks` 表里，余弦相似度由 sidecar 算。
 * （早期是 PGlite WASM/IndexedDB，在 Tauri WebView 里不可靠，已换掉。）
 *
 * ⭐ plan 166 W0-1/2/3 的三条契约：
 * - **id 由 sidecar 派生**：传了 `filePath` 就不必（也不该）自己算 id ——
 *   sidecar 用 `hash(kb_id + file_path) + chunk_index`（`commands/kb.ts#makeChunkId`），
 *   渲染进程**不许**有第二份实现；本文件返回 sidecar 落库的真实 id。
 * - **删除连带删向量**：`deleteByDocument` / `deleteByPath` 以前是空函数 / 不存在。
 * - **检索如实返回 `kbId`**：不再让调用方猜 `kbIds[0]`。
 */

import { invoke } from '@/services/tauri';
import type { TextChunk } from '@clawdao/shared-types';

/** sidecar `kb_search_similar` 的返回形状（snake_case）。 */
interface ChunkSearchResult {
  id: string;
  kb_id: string;
  document_id: string | null;
  file_path: string | null;
  content: string;
  score: number;
  metadata_json: string;
}

/** 一条待写入的向量块。 */
export interface ChunkInsertItem {
  chunk: TextChunk;
  embedding: number[];
  /** 归属文档 id（`knowledge_documents.id`）；没有文档行的写入路径留空。 */
  documentId?: string | null;
  /**
   * 文件身份（空间里 = 相对空间根的路径）。
   * ⭐ 传了它，sidecar 就用 `hash(kb_id + file_path) + chunk.index` 派生 id，
   * **忽略** `chunk.id`；不传则沿用 `chunk.id`（老调用路径）。
   */
  filePath?: string | null;
  /** 文件内容哈希（W1-2 增量索引用）；W0 只建列，暂不填。 */
  contentHash?: string | null;
  /** 产生这条向量的 embedding 模型。 */
  embeddingModel?: string | null;
}

/**
 * 写入向量块。
 *
 * @returns sidecar **实际落库**的 id（要用它写链接，别用自己手里的 `chunk.id`）。
 */
export async function insertChunks(
  knowledgeBaseId: string,
  items: ChunkInsertItem[],
): Promise<string[]> {
  const records = items.map(({ chunk, embedding, documentId, filePath, contentHash, embeddingModel }) => ({
    id: chunk.id,
    knowledge_base_id: knowledgeBaseId,
    content: chunk.content,
    embedding_json: JSON.stringify(embedding),
    metadata_json: JSON.stringify({
      sourceDoc: chunk.metadata.sourceDoc,
      index: chunk.index,
      startPosition: chunk.metadata.startPosition,
      endPosition: chunk.metadata.endPosition,
    }),
    document_id: documentId ?? null,
    file_path: filePath ?? null,
    content_hash: contentHash ?? null,
    embedding_model: embeddingModel ?? null,
    // ⭐ file_path 存在时 sidecar **必须**拿到它，否则会抛错（防「整文件塌成一行」）
    chunk_index: chunk.index,
  }));
  return invoke<string[]>('kb_insert_chunks', { chunks: records });
}

/** 检索结果（camelCase；`kbId` 由 sidecar 如实返回）。 */
export interface SimilarChunk {
  id: string;
  kbId: string;
  documentId: string | null;
  filePath: string | null;
  content: string;
  score: number;
  metadata: Record<string, unknown>;
}

/**
 * 按余弦相似度检索（sidecar 计算）。
 *
 * ⭐ 每条命中都带回自己的 `kbId` / `documentId` / `filePath` ——
 * 调用方**不要**再假设「命中都属于第一个 kb」。
 */
export async function searchSimilar(
  queryEmbedding: number[],
  knowledgeBaseIds: string[],
  topK: number = 5,
  scoreThreshold: number = 0.7
): Promise<SimilarChunk[]> {
  if (knowledgeBaseIds.length === 0) return [];
  const results = await invoke<ChunkSearchResult[]>('kb_search_similar', {
    kbIds: knowledgeBaseIds,
    queryEmbedding,
    topK,
    threshold: scoreThreshold,
  });
  return results.map(r => ({
    id: r.id,
    kbId: r.kb_id,
    documentId: r.document_id ?? null,
    filePath: r.file_path ?? null,
    content: r.content,
    score: r.score,
    metadata: JSON.parse(r.metadata_json || '{}'),
  }));
}

/**
 * Get total chunk count for a knowledge base.
 */
export async function getChunkCount(knowledgeBaseId: string): Promise<number> {
  return invoke<number>('kb_get_chunk_count', { kbId: knowledgeBaseId });
}

/**
 * Delete all chunks for a knowledge base.
 */
export async function deleteByKnowledgeBase(knowledgeBaseId: string): Promise<void> {
  await invoke('kb_delete_chunks_by_kb', { kbId: knowledgeBaseId });
}

/**
 * 删某个**文档**的向量（plan 166 W0-2 / H2）。
 *
 * ⭐ 以前这里是空函数（注释写「不需要，kb_delete_document 会级联」——
 * 而 `kb_delete_document` 其实**只删 meta + documents**，向量变孤儿且永远删不掉）。
 * 现在 sidecar 的 `kb_delete_document` 自己会连带删；本函数给「只想删向量、留着文档行」
 * 的调用方用。
 *
 * @returns 实际删掉的行数。
 */
export async function deleteByDocument(documentId: string): Promise<number> {
  return invoke<number>('kb_delete_chunks_by_document', { documentId });
}

/**
 * 删某个**文件路径**的向量（plan 166 W0-2）。
 *
 * 用途：文件改名 / 被删 ⇒ 旧路径的向量必须消失（否则检索还能召回已删内容）。
 * W1-2 的空间索引器按「空间里的文件」索引，没有 `knowledge_documents` 行，只能按路径删。
 *
 * ⚠️ `knowledgeBaseId` 必填 —— 不带就成了跨库删除。
 */
export async function deleteByPath(knowledgeBaseId: string, filePath: string): Promise<number> {
  return invoke<number>('kb_delete_chunks_by_path', { kbId: knowledgeBaseId, filePath });
}

/**
 * Check if vector store is available (sidecar SQLite is always available in Tauri).
 */
export async function isVectorStoreAvailable(): Promise<boolean> {
  return true;
}

/**
 * Reset the entire vector store (for testing/debugging).
 */
export async function resetVectorStore(): Promise<void> {
  // sidecar SQLite 不需要 reset —— 删掉所有 KB 即可
}

/**
 * Debug: run raw select. Not supported via IPC — use SQLite directly.
 */
export async function debugSelectChunks(knowledgeBaseId: string, limit = 5): Promise<Array<Record<string, unknown>>> {
  // 生产用不到 —— 以前只给 PGlite 调试
  console.log(`[VectorStore] debugSelectChunks(${knowledgeBaseId}, ${limit}) — use kb_get_chunk_count instead`);
  const count = await getChunkCount(knowledgeBaseId);
  return [{ count, note: 'Use kb_list_chunk_metas for chunk content' }];
}
