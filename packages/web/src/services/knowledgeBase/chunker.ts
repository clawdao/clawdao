/**
 * Text Chunker Service
 * Splits documents into semantic chunks for vector embedding.
 * v1.0.3 — Supports paragraph, heading, sentence, and fixed-size strategies
 */

import type { ChunkConfig, TextChunk } from '@clawdao/shared-types';

export const DEFAULT_CHUNK_CONFIG: ChunkConfig = {
  chunkSize: 500,
  chunkOverlap: 50,
  splitBy: 'paragraph',
};

/**
 * Generate a deterministic chunk ID
 */
function generateChunkId(docId: string, index: number): string {
  return `chunk-${docId}-${index}`;
}

/**
 * Split text by paragraphs (double newline)
 */
function splitByParagraph(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map(p => p.trim())
    .filter(p => p.length > 0);
}

/**
 * Split text by sentences
 */
function splitBySentence(text: string): string[] {
  // Simple sentence splitting by punctuation followed by space and capital letter
  const sentences = text
    .replace(/([.!?。！？])(\s+)(?=[A-Z\u4e00-\u9fff])/g, '$1\n')
    .split('\n')
    .map(s => s.trim())
    .filter(s => s.length > 0);
  return sentences;
}

/**
 * Split text by fixed size with overlap
 */
function splitByFixedSize(text: string, chunkSize: number, overlap: number): string[] {
  const chunks: string[] = [];
  let start = 0;

  while (start < text.length) {
    const end = Math.min(start + chunkSize, text.length);
    chunks.push(text.slice(start, end).trim());
    start += chunkSize - overlap;
  }

  return chunks.filter(c => c.length > 0);
}

/**
 * Split text by headings (Markdown/structured text)
 */
function splitByHeading(text: string): string[] {
  const lines = text.split('\n');
  const chunks: string[] = [];
  let currentChunk: string[] = [];

  for (const line of lines) {
    if (/^#{1,6}\s+/.test(line)) {
      if (currentChunk.length > 0) {
        chunks.push(currentChunk.join('\n').trim());
      }
      currentChunk = [line];
    } else {
      currentChunk.push(line);
    }
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk.join('\n').trim());
  }

  return chunks.filter(c => c.length > 0);
}

/**
 * Merge small chunks to meet minimum size
 */
function mergeSmallChunks(chunks: string[], minSize: number): string[] {
  const merged: string[] = [];
  let buffer = '';

  for (const chunk of chunks) {
    if (buffer.length < minSize) {
      buffer += (buffer ? '\n\n' : '') + chunk;
    } else {
      if (buffer) merged.push(buffer);
      buffer = chunk;
    }
  }

  if (buffer) merged.push(buffer);
  return merged;
}

/**
 * Main chunking function
 */
export function chunkText(
  text: string,
  sourceDoc: string,
  config: ChunkConfig = DEFAULT_CHUNK_CONFIG
): TextChunk[] {
  let rawChunks: string[];

  switch (config.splitBy) {
    case 'paragraph':
      rawChunks = splitByParagraph(text);
      rawChunks = mergeSmallChunks(rawChunks, config.chunkSize);
      break;
    case 'sentence':
      rawChunks = splitBySentence(text);
      rawChunks = mergeSmallChunks(rawChunks, config.chunkSize);
      break;
    case 'heading':
      rawChunks = splitByHeading(text);
      break;
    case 'fixed':
      rawChunks = splitByFixedSize(text, config.chunkSize, config.chunkOverlap);
      break;
    default:
      rawChunks = splitByParagraph(text);
  }

  let position = 0;
  return rawChunks.map((content, index) => {
    const startPosition = position;
    const endPosition = position + content.length;
    position = endPosition;

    return {
      id: generateChunkId(sourceDoc, index),
      content: content.trim(),
      index,
      metadata: {
        sourceDoc,
        startPosition,
        endPosition,
      },
    };
  });
}

/**
 * Chunk a parsed document
 */
export function chunkDocument(
  content: string,
  sourceDoc: string,
  config?: Partial<ChunkConfig>
): TextChunk[] {
  const mergedConfig = { ...DEFAULT_CHUNK_CONFIG, ...config };
  return chunkText(content, sourceDoc, mergedConfig);
}
