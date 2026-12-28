/**
 * Retriever Service
 * Performs vector similarity search over knowledge bases.
 * v1.0.3 — Query embedding + PGlite HNSW search + threshold filtering
 */

import type { RetrievedChunk, RetrieveOptions, TextChunk } from '@clawdao/shared-types';
import { embedText } from './embedding.js';
import { searchSimilar } from './vectorStore.js';

/**
 * Retrieve relevant chunks from knowledge bases
 */
export async function retrieve(
  query: string,
  options: RetrieveOptions
): Promise<RetrievedChunk[]> {
  console.log('[Retriever] retrieve called:', { query: query.slice(0, 50), options });

  if (options.knowledgeBaseIds.length === 0) {
    console.log('[Retriever] No knowledge base IDs provided');
    return [];
  }

  // 1. Embed the query
  console.log('[Retriever] Embedding query...');
  const queryEmbedding = await embedText(query);
  console.log('[Retriever] Query embedded, dimension:', queryEmbedding.length);

  // 2. Search vector store
  console.log('[Retriever] Searching vector store...');
  const results = await searchSimilar(
    queryEmbedding,
    options.knowledgeBaseIds,
    options.topK,
    options.scoreThreshold
  );
  console.log('[Retriever] Vector search returned:', results.length, 'results');

  // 3. Map to RetrievedChunk format
  const chunks = results.map((result, index) => ({
    chunk: {
      id: result.id,
      content: result.content,
      index,
      metadata: {
        sourceDoc: (result.metadata.sourceDoc as string) ?? 'unknown',
        startPosition: (result.metadata.startPosition as number) ?? 0,
        endPosition: (result.metadata.endPosition as number) ?? 0,
      },
    } as TextChunk,
    score: result.score,
    // ⭐ plan 166 W0-3 —— 如实带上归属，不再让调用方猜 kbIds[0]
    kbId: result.kbId,
    documentId: result.documentId,
    filePath: result.filePath,
  }));

  console.log('[Retriever] Final chunks:', chunks.map(c => ({ id: c.chunk.id.slice(0, 20), score: c.score, source: c.chunk.metadata.sourceDoc })));
  return chunks;
}

/**
 * Retrieve with default options
 */
export async function retrieveDefault(
  query: string,
  knowledgeBaseIds: string[]
): Promise<RetrievedChunk[]> {
  return retrieve(query, {
    knowledgeBaseIds,
    topK: 5,
    scoreThreshold: 0.5,
  });
}

/**
 * Retrieve with custom score threshold
 */
export async function retrieveWithThreshold(
  query: string,
  knowledgeBaseIds: string[],
  scoreThreshold: number
): Promise<RetrievedChunk[]> {
  return retrieve(query, {
    knowledgeBaseIds,
    topK: 5,
    scoreThreshold,
  });
}

/**
 * Retrieve top-N results without threshold filtering
 */
export async function retrieveTopN(
  query: string,
  knowledgeBaseIds: string[],
  topK: number
): Promise<RetrievedChunk[]> {
  return retrieve(query, {
    knowledgeBaseIds,
    topK,
    scoreThreshold: 0, // No threshold
  });
}
