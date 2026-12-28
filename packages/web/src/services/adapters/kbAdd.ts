/**
 * kbAdd — U10
 *
 * `kb_add` Pi `ToolDefinition`. Lets any Pi session (CEO, Employee)
 * write knowledge to the clawdao knowledge base from the agent loop.
 * The agent provides content and optionally a chunk strategy; we
 * chunk the text, embed each chunk, and store them via the Tauri
 * vector store backend.
 *
 * ## Boundaries
 * - This file: Pi `ToolDefinition` factory + parameter schema.
 * - Not in this file: chunking logic (lives in
 *   `services/knowledgeBase/chunker.ts`), embedding
 *   (`services/knowledgeBase/embedding.ts`), or vector store storage
 *   (`services/knowledgeBase/vectorStore.ts`).
 *
 * ## Error handling
 * `execute()` must NEVER throw — same contract as kbSearch.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition, TextChunk } from '@clawdao/shared-types';
import { chunkText } from '../knowledgeBase/chunker';
import { embedTexts } from '../knowledgeBase/embedding';
import { insertChunks, type ChunkInsertItem } from '../knowledgeBase/vectorStore';
import { SPACE_VECTOR_KB_ID } from '../space/spaceVector';

const MAX_CONTENT_LENGTH = 100_000;

const CHUNK_STRATEGIES = ['paragraph', 'sentence', 'fixed'] as const;
type ChunkStrategy = (typeof CHUNK_STRATEGIES)[number];

export interface KbAddTransport {
  embedTexts(texts: string[]): Promise<number[][]>;
  /**
   * ⭐ plan 166 W0-1 —— 条目带上 `filePath`（= `source`），
   * id 由 sidecar 按 `hash(kb_id + file_path) + index` 派生。
   * kbAdd 不需要落库 id ⇒ 保持 `Promise<void>`。
   */
  insertChunks(knowledgeBaseId: string, chunks: ChunkInsertItem[]): Promise<void>;
}

/** Default transport: real embedTexts + vectorStore.insertChunks. */
const defaultKbAddTransport: KbAddTransport = {
  async embedTexts(texts) {
    return embedTexts(texts);
  },
  async insertChunks(knowledgeBaseId, chunks) {
    await insertChunks(knowledgeBaseId, chunks);
  },
};

export interface KbAddOptions {
  /** Test seam: replace the embed + insert transport. */
  transport?: KbAddTransport;
}

const parameters: TSchema = Type.Object({
  knowledgeBaseId: Type.String({
    description:
      '目标知识库 ID，内容将被写入该知识库。' +
      `⚠️ 不能用保留库 "${SPACE_VECTOR_KB_ID}"（空间向量层专用），会被拒绝。`,
  }),
  content: Type.String({
    description: '要写入知识库的文本内容，最多 100,000 字符',
  }),
  source: Type.Optional(
    Type.String({
      description: '来源文档标识（可选），用于溯源和元数据标记',
    }),
  ),
  chunkStrategy: Type.Optional(
    Type.Union(
      [
        Type.Literal('paragraph'),
        Type.Literal('sentence'),
        Type.Literal('fixed'),
      ],
      {
        description: '分块策略：paragraph（按段落，默认）、sentence（按句子）、fixed（固定大小）',
      },
    ),
  ),
  // Review fix #16: surface the KB→Memory bridge side effect as an opt-out param
  // so bulk-ingestion callers (e.g. re-indexing) can disable it without
  // surprising the memory store.
  skipMemoryIndex: Type.Optional(
    Type.Boolean({
      description:
        'true 时只写入知识库，不同时为本文档创建轻量级语义记忆索引（默认 false — 同时创建索引）。' +
        '批量回灌时建议传 true 避免记忆库膨胀。',
    }),
  ),
});

export function createKbAddTool(options: KbAddOptions = {}): ToolDefinition {
  const transport = options.transport ?? defaultKbAddTransport;

  return {
    name: 'kb_add',
    label: 'KB Add',
    description:
      '将文本内容写入知识库。自动分块、嵌入向量并存储。' +
      '同时为本文档在语义记忆库中创建一条轻量级 CONTEXT 索引（标题 + 摘要），' +
      '便于后续检索时把"知识库存在某个文档"这件事浮到上下文里——传 ' +
      '`skipMemoryIndex: true` 可跳过索引（批量回灌时用）。' +
      '返回 JSON：{ inserted, knowledgeBaseId, source, chunkStrategy, memoryIndexed }。' +
      '当用户需要保存信息到公司知识库时调用本工具。',
    parameters,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = (params ?? {}) as {
        knowledgeBaseId?: unknown;
        content?: unknown;
        source?: unknown;
        chunkStrategy?: unknown;
        skipMemoryIndex?: unknown;
      };

      // ── Validate required fields ──────────────────────────────────
      if (typeof p.knowledgeBaseId !== 'string' || p.knowledgeBaseId.trim().length === 0) {
        return encodeError('INVALID_PARAMS', '`knowledgeBaseId` must be a non-empty string');
      }
      const knowledgeBaseId = p.knowledgeBaseId.trim();

      // ⭐ plan 167 W0-3 —— 保留库闸门。
      // `SPACE_VECTOR_KB_ID`（= 'space'）是**空间向量层**的专属 knowledge_base_id，
      // 由 `indexSpaceVectors()` 独占维护（先删旧块再插、严格增量）。
      // 模型经 `kb_add` 往里写会同时踩三条：
      //   ① 污染空间语义检索结果（`space_vector_search` 会把外部内容当空间内容返回）；
      //   ② 被下一次增量当幽灵块删掉（写了也白写，还留下 deleteByPath 的副作用）；
      //   ③ 顺带经 KB→Memory bridge 往记忆库写一条 CONTEXT（污染记忆）。
      // ⇒ **显式拒绝，不静默改写到别的库**（静默改写会让模型以为写进了它点名的库）。
      if (knowledgeBaseId === SPACE_VECTOR_KB_ID) {
        return encodeError(
          'RESERVED_KNOWLEDGE_BASE',
          `\`knowledgeBaseId\` 不能是保留库 "${SPACE_VECTOR_KB_ID}"（空间向量层专用，` +
            '由空间索引独占维护）。请换一个知识库 id（例如 "company" / "project-notes"）。',
        );
      }

      if (typeof p.content !== 'string' || p.content.trim().length === 0) {
        return encodeError('INVALID_PARAMS', '`content` must be a non-empty string');
      }
      let content = p.content;
      if (content.length > MAX_CONTENT_LENGTH) {
        content = content.slice(0, MAX_CONTENT_LENGTH);
      }

      // ── Parse optional fields ─────────────────────────────────────
      const source =
        typeof p.source === 'string' && p.source.trim().length > 0
          ? p.source.trim()
          : `kb-add-${Date.now()}`;

      const strategy: ChunkStrategy =
        typeof p.chunkStrategy === 'string' &&
        (CHUNK_STRATEGIES as readonly string[]).includes(p.chunkStrategy)
          ? (p.chunkStrategy as ChunkStrategy)
          : 'paragraph';

      // ── Chunk ─────────────────────────────────────────────────────
      let chunks: TextChunk[];
      try {
        chunks = chunkText(content, source, {
          chunkSize: 500,
          chunkOverlap: 50,
          splitBy: strategy,
        });
      } catch (err) {
        return encodeError('CHUNK_FAILED', err instanceof Error ? err.message : String(err));
      }

      if (chunks.length === 0) {
        return encodeError('CHUNK_FAILED', 'Content produced zero chunks after splitting');
      }

      // ── Embed ─────────────────────────────────────────────────────
      let embeddings: number[][];
      try {
        embeddings = await transport.embedTexts(chunks.map((c) => c.content));
      } catch (err) {
        return encodeError('EMBED_FAILED', err instanceof Error ? err.message : String(err));
      }

      if (embeddings.length !== chunks.length) {
        return encodeError(
          'EMBED_FAILED',
          `Expected ${chunks.length} embeddings but got ${embeddings.length}`,
        );
      }

      // ── Insert ────────────────────────────────────────────────────
      try {
        const records = chunks.map((chunk, i) => ({
          chunk,
          embedding: embeddings[i],
          // ⭐ plan 166 W0-1 —— 带上文件身份，id 由 sidecar 派生（不再用文件名）
          filePath: source,
        }));
        await transport.insertChunks(knowledgeBaseId, records);
      } catch (err) {
        return encodeError('INSERT_FAILED', err instanceof Error ? err.message : String(err));
      }

      // ── Phase 4 M4.5: KB → Memory bridge ──────────────────────────
      // Whenever a doc lands in the KB, record a lightweight memory that
      // indexes it. Failures here are non-fatal — the KB insert already
      // succeeded; we just lose the "memory knows about this doc" hint.
      // Review fix #16: callers can opt out via skipMemoryIndex (bulk
      // re-ingestion paths set this to keep the memory store lean).
      const skipMemoryIndex = p.skipMemoryIndex === true;
      let memoryIndexed = false;
      if (!skipMemoryIndex) {
        try {
          const { onKbDocumentCreated } = await import('../memory/kbBridge');
          const memory = await onKbDocumentCreated({
            kbId: knowledgeBaseId,
            docId: source,
            title: source,
            summary: content.slice(0, 240),
          });
          memoryIndexed = memory !== null;
        } catch (err) {
          console.warn('[kb_add] memory bridge sync failed (non-fatal):', err);
        }
      }

      // ── Success ───────────────────────────────────────────────────
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({
              inserted: chunks.length,
              knowledgeBaseId,
              source,
              chunkStrategy: strategy,
              memoryIndexed,
            }),
          },
        ],
        details: { inserted: chunks.length, knowledgeBaseId, source, memoryIndexed },
      };
    },
  } as unknown as ToolDefinition;
}

function encodeError(code: string, message: string) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: code, message }),
      },
    ],
    details: { error: true, code },
  };
}

// ── Pre-bound singleton for the global tool layer ───────────────────
export const kbAddTool = createKbAddTool();
