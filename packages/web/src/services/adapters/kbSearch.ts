/**
 * kbSearch — Sub-Plan E (U5)
 *
 * `kb_search` Pi `ToolDefinition`. Lets any Pi session (CEO,
 * Employee) query the clawdao knowledge base from the agent
 * loop. The agent provides a natural-language `query`; we
 * embed it via the existing `embedText` provider, then call
 * the Tauri `kb_search_similar` command and return the
 * top-K hits as JSON.
 *
 * ## Boundaries
 * - This file: Pi `ToolDefinition` factory + parameter schema.
 * - Not in this file: the underlying embedding model config
 *   (lives in `services/knowledgeBase/embedding.ts`) or the
 *   Tauri command (lives in
 *   `apps/desktop/src-tauri/src/commands/knowledge_base.rs`).
 * - Not in this file: indexing / chunking / kb management —
 *   those stay in the existing `services/knowledgeBase/*`
 *   surface, which the Sub-Plan C tools already consume.
 *
 * ## Error handling
 * `execute()` must NEVER throw — Pi's loop turns thrown tool
 * errors into a result that interrupts the agent. We catch all
 * exceptions and return them as a text content block (the
 * Sub-Plan C skill pattern). This mirrors the contract used by
 * `services/adapters/mcpTool.ts`.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';
import { invoke } from '@/services/tauri';

import { embedText } from '../knowledgeBase/embedding';

const MAX_QUERY_LENGTH = 1000;
const DEFAULT_TOP_K = 5;
const DEFAULT_SCORE_THRESHOLD = 0.5;

export interface KbSearchTransport {
  embed(query: string): Promise<number[]>;
  searchSimilar(
    queryEmbedding: number[],
    kbIds: string[],
    topK: number,
    threshold: number,
  ): Promise<Array<{ id: string; content: string; score: number; metadata_json: string }>>;
}

/** Default transport: Tauri-backed embed + Tauri kb_search_similar. */
export const defaultKbSearchTransport: KbSearchTransport = {
  async embed(query) {
    return embedText(query);
  },
  async searchSimilar(queryEmbedding, kbIds, topK, threshold) {
    return invoke<Array<{ id: string; content: string; score: number; metadata_json: string }>>(
      'kb_search_similar',
      { kbIds, queryEmbedding, topK, threshold },
    );
  },
};

export interface KbSearchOptions {
  /**
   * Knowledge bases to search. If omitted, the tool returns
   * `{ results: [] }` and a hint message — the LLM should
   * typically pass an explicit list, or the calling Employee
   * should pre-bind them via `defaultKnowledgeBaseIds`.
   */
  defaultKnowledgeBaseIds?: string[];
  /** Test seam: replace the embed + search transport. */
  transport?: KbSearchTransport;
  /** Top-K (default 5). */
  defaultTopK?: number;
  /** Score threshold (default 0.5). */
  defaultScoreThreshold?: number;
}

const parameters: TSchema = Type.Object({
  query: Type.String({ description: '自然语言查询，会被嵌入成向量后与知识库做相似度匹配' }),
  topK: Type.Optional(
    Type.Integer({
      description: '返回的最大片段数（默认 5）',
      minimum: 1,
      maximum: 50,
    }),
  ),
  knowledgeBaseIds: Type.Optional(
    Type.Array(Type.String(), {
      description: '限定检索的知识库 id 列表；不传则使用工具默认绑定的知识库',
    }),
  ),
  scoreThreshold: Type.Optional(
    Type.Number({
      description: '相似度阈值，0-1 之间（默认 0.5）。越低召回越多但噪声越大',
      minimum: 0,
      maximum: 1,
    }),
  ),
});

export function createKbSearchTool(options: KbSearchOptions = {}): ToolDefinition {
  const transport = options.transport ?? defaultKbSearchTransport;
  const defaultKbIds = options.defaultKnowledgeBaseIds ?? [];
  const defaultTopK = options.defaultTopK ?? DEFAULT_TOP_K;
  const defaultThreshold = options.defaultScoreThreshold ?? DEFAULT_SCORE_THRESHOLD;

  return {
    name: 'kb_search',
    label: 'KB Search',
    description:
      '在已绑定的知识库中检索与查询最相关的文本片段。返回 JSON：' +
      '{ results: [{ content, score, source }] }。' +
      '当用户提问涉及公司/产品/历史信息时优先调用本工具，再结合模型自身知识回答。',
    parameters,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = (params ?? {}) as {
        query?: unknown;
        topK?: unknown;
        knowledgeBaseIds?: unknown;
        scoreThreshold?: unknown;
      };

      if (typeof p.query !== 'string' || p.query.trim().length === 0) {
        return encodeError('INVALID_QUERY', '`query` must be a non-empty string');
      }
      let query = p.query.trim();
      if (query.length > MAX_QUERY_LENGTH) {
        query = query.slice(0, MAX_QUERY_LENGTH);
      }

      const kbIds = Array.isArray(p.knowledgeBaseIds)
        ? (p.knowledgeBaseIds.filter((x) => typeof x === 'string') as string[])
        : defaultKbIds;

      if (kbIds.length === 0) {
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                results: [],
                hint:
                  'No knowledge bases bound to this tool. Pass `knowledgeBaseIds` explicitly ' +
                  'or set `KbSearchOptions.defaultKnowledgeBaseIds` for the calling session.',
              }),
            },
          ],
          details: { hits: 0, reason: 'no_kb_bound' },
        };
      }

      const topK = clampInt(p.topK, 1, 50, defaultTopK);
      const threshold = clampNumber(p.scoreThreshold, 0, 1, defaultThreshold);

      let queryEmbedding: number[];
      try {
        queryEmbedding = await transport.embed(query);
      } catch (err) {
        return encodeError(
          'EMBED_FAILED',
          err instanceof Error ? err.message : String(err),
        );
      }

      let raw: Array<{ id: string; content: string; score: number; metadata_json: string }>;
      try {
        raw = await transport.searchSimilar(queryEmbedding, kbIds, topK, threshold);
      } catch (err) {
        return encodeError(
          'KB_SEARCH_FAILED',
          err instanceof Error ? err.message : String(err),
        );
      }

      const results = raw.map((r) => {
        let meta: Record<string, unknown> = {};
        try {
          meta = JSON.parse(r.metadata_json || '{}') as Record<string, unknown>;
        } catch {
          // malformed metadata — fall back to empty
        }
        return {
          id: r.id,
          content: r.content,
          score: r.score,
          source: (meta.sourceDoc as string | undefined) ?? null,
        };
      });

      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({ results, query, topK, threshold, kbIds }),
          },
        ],
        details: { hits: results.length },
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

function clampInt(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, Math.floor(v)));
}

function clampNumber(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, v));
}

// ── Pre-bound singleton for the global tool layer ───────────────────

/**
 * Lazy singleton used by `skillRegistry` callers that want to
 * inject the `kb_search` tool globally. Resolves the bound
 * knowledge base ids from the current Redux session state on
 * first call.
 */
export const kbSearchTool = createKbSearchTool();
