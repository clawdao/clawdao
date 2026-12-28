/**
 * Knowledge Base RAG Types
 * v1.0.3 — Local-first document indexing and retrieval
 */

export type KnowledgeBaseStatus = 'indexing' | 'ready' | 'error';
export type KnowledgeBaseSourceType = 'url' | 'upload';
export type DocumentFileType = 'pdf' | 'docx' | 'md' | 'txt' | 'csv' | 'web';

export interface KnowledgeBase {
  id: string;
  name: string;
  description?: string;
  sourceType: KnowledgeBaseSourceType;
  sourceUrl?: string;
  status: KnowledgeBaseStatus;
  documentCount: number;
  chunkCount: number;
  embeddingModel: string;
  createdAt: number;
  updatedAt: number;
}

export interface KnowledgeDocument {
  id: string;
  knowledgeBaseId: string;
  fileName: string;
  filePath?: string;
  fileType: DocumentFileType;
  content?: string;
  metadata?: Record<string, unknown>;
  chunkCount: number;
  createdAt: number;
}

export interface TextChunk {
  id: string;
  content: string;
  index: number;
  metadata: {
    sourceDoc: string;
    startPosition: number;
    endPosition: number;
  };
}

export interface ParsedDocument {
  title: string;
  content: string;
  metadata: {
    source: string;
    fileType: string;
    pageCount?: number;
    createdAt: number;
  };
}

export interface ChunkConfig {
  chunkSize: number;
  chunkOverlap: number;
  splitBy: 'paragraph' | 'heading' | 'sentence' | 'fixed';
}

export interface RetrievedChunk {
  chunk: TextChunk;
  score: number;
  /**
   * ⭐ v1.0.38 / plan 166 W0-3 —— 这条块属于哪个知识库。
   *
   * 以前 `searchSimilar` 不返回它，调用方只能**猜 `kbIds[0]`**
   * （`services/memory/kbBridge.ts` 就是这么把链接挂错库的）。
   * 现在由 sidecar `kb_search_similar` 如实返回 ⇒ 这里是**必填**：
   * 缺了就说明链路断了，不要悄悄回落到「第一个 kb」。
   */
  kbId: string;
  /** 归属文档 id；老数据（171 之前写入）为 `null`。 */
  documentId?: string | null;
  /** 文件身份（空间里 = 相对空间根的路径）；老数据为 `null`。 */
  filePath?: string | null;
}

export interface RetrieveOptions {
  knowledgeBaseIds: string[];
  topK: number;
  scoreThreshold: number;
}

export interface EmbeddingConfig {
  provider: 'onnx' | 'openai' | 'ollama';
  model: string;
  dimension: number;
  apiKey?: string;
  baseUrl?: string;
}

export interface IndexingProgress {
  stage: 'parsing' | 'chunking' | 'embedding' | 'storing';
  total: number;
  completed: number;
  message?: string;
}
