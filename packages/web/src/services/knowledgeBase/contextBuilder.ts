/**
 * Context Builder Service
 * Assembles RAG prompts with retrieved chunks and citations.
 * v1.0.3 — System prompt + retrieved context + user query formatting
 */

import type { RetrievedChunk } from '@clawdao/shared-types';

export interface RAGContext {
  systemPrompt: string;
  contextText: string;
  citations: Array<{
    number: number;
    source: string;
    preview: string;
  }>;
}

const DEFAULT_SYSTEM_PROMPT = `你是一个基于知识库的问答助手。请根据提供的参考资料回答用户问题。
回答要求：
1. 优先使用参考资料中的信息
2. 如果参考资料中没有相关信息，请明确说明"根据现有资料，无法找到相关信息"
3. 在回答中引用资料来源编号，格式为 [1]、[2] 等
4. 保持回答简洁、准确、有条理`;

/**
 * Build RAG context from query and retrieved chunks
 */
export function buildRagContext(
  query: string,
  retrievedChunks: RetrievedChunk[],
  systemPrompt?: string
): RAGContext {
  if (retrievedChunks.length === 0) {
    return {
      systemPrompt: systemPrompt ?? DEFAULT_SYSTEM_PROMPT,
      contextText: `用户问题：${query}\n\n（未检索到相关参考资料）`,
      citations: [],
    };
  }

  const contextParts = retrievedChunks.map((r, i) => {
    const num = i + 1;
    return `[${num}] ${r.chunk.content}\n（来源：${r.chunk.metadata.sourceDoc}）`;
  });

  const contextText = `基于以下参考资料回答问题：

${contextParts.join('\n\n')}

用户问题：${query}

请根据参考资料回答，如果参考资料中没有相关信息，请明确说明。在回答中引用资料来源的编号（如 [1]、[2]）。`;

  const citations = retrievedChunks.map((r, i) => ({
    number: i + 1,
    source: r.chunk.metadata.sourceDoc,
    preview: r.chunk.content.slice(0, 200) + (r.chunk.content.length > 200 ? '...' : ''),
  }));

  return {
    systemPrompt: systemPrompt ?? DEFAULT_SYSTEM_PROMPT,
    contextText,
    citations,
  };
}

/**
 * Build a simple context string for direct LLM injection
 */
export function buildContextString(
  query: string,
  retrievedChunks: RetrievedChunk[]
): string {
  if (retrievedChunks.length === 0) {
    return query;
  }

  const parts = retrievedChunks.map((r, i) => {
    return `[${i + 1}] ${r.chunk.content}`;
  });

  return `请严格基于以下参考资料回答我的问题。不要进行网络搜索，不要依赖你的训练数据，直接根据提供的参考资料回答。如果参考资料中没有相关信息，请明确说明。

参考资料：
${parts.join('\n\n')}

我的问题：${query}`;
}

/**
 * Extract citations from an LLM response text
 * Returns array of citation numbers found in the text
 */
export function extractCitations(responseText: string): number[] {
  const citationRegex = /\[(\d+)\]/g;
  const citations = new Set<number>();
  let match;

  while ((match = citationRegex.exec(responseText)) !== null) {
    citations.add(Number.parseInt(match[1], 10));
  }

  return Array.from(citations).sort((a, b) => a - b);
}

/**
 * Format a retrieved chunk for display
 */
export function formatChunkPreview(chunk: RetrievedChunk, maxLength = 300): string {
  const text = chunk.chunk.content;
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength) + '...';
}
