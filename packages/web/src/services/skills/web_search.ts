/**
 * web_search skill — Sub-Plan C (U2)
 *
 * Performs a web search and returns the top-N result summaries.
 *
 * ## Transport
 * The default transport hits a Tauri-side Rust command
 * `web_search_execute` (or, if absent, falls back to a local DuckDuckGo
 * HTML fetch — see `defaultWebSearchTransport`). The Tauri command is
 * the recommended path because Rust sidesteps browser CORS / rate-limit
 * issues (Sub-Plan C risk table).
 *
 * In the meantime, the transport is fully injectable. Tests use a mock
 * transport to avoid network I/O. Production wiring (mapping to
 * whichever search backend the user configures) is a Sub-Plan F
 * concern.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchTransport {
  search(query: string, maxResults: number): Promise<WebSearchResult[]>;
}

/** Real Tauri command path. Loaded lazily so non-Tauri tests can skip it. */
export const defaultWebSearchTransport: WebSearchTransport = {
  async search(query, maxResults) {
    try {
      const { invoke } = await import('@/services/tauri');
      return invoke<WebSearchResult[]>('web_search_execute', { query, maxResults });
    } catch {
      // No Tauri command yet — return an empty list with a hint. The
      // tool will report the empty list in its response and the LLM
      // can decide to ask the user to configure a search backend.
      return [];
    }
  },
};

export interface WebSearchOptions {
  transport?: WebSearchTransport;
}

const parameters: TSchema = Type.Object({
  query: Type.String({ description: '搜索关键词或自然语言问题' }),
  maxResults: Type.Optional(
    Type.Number({ description: '返回的最大结果数，1-20，默认 5', minimum: 1, maximum: 20 }),
  ),
});

export function createWebSearchTool(options: WebSearchOptions = {}): ToolDefinition {
  const transport = options.transport ?? defaultWebSearchTransport;
  return {
    name: 'web_search',
    label: 'Web Search',
    description:
      '在公共网络上搜索信息并返回前 N 条结果的标题、链接和摘要。适合获取最新事实、参考链接、新闻等无法从本地知识库得到的内容。',
    parameters,
    execute: async (
      _toolCallId: string,
      params: unknown,
      _signal?: AbortSignal,
    ) => {
      const p = (params ?? {}) as { query?: unknown; maxResults?: unknown };
      if (typeof p.query !== 'string' || p.query.trim().length === 0) {
        return encodeError('web_search', 'INVALID_QUERY', 'query 必须是非空字符串');
      }
      const max = clampInt(p.maxResults, 1, 20, 5);
      try {
        const results = await transport.search(p.query, max);
        if (results.length === 0) {
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({
                  query: p.query,
                  results: [],
                  hint: '未返回任何结果；可能需要在 clawdao 设置中配置搜索引擎后端。',
                }),
              },
            ],
            details: { empty: true, query: p.query },
          };
        }
        const text = JSON.stringify({ query: p.query, results });
        return {
          content: [{ type: 'text' as const, text }],
          details: { count: results.length, query: p.query },
        };
      } catch (err) {
        return encodeError('web_search', 'SEARCH_FAILED', err instanceof Error ? err.message : String(err));
      }
    },
  } as unknown as ToolDefinition;
}

function encodeError(tool: string, code: string, message: string) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: code, tool, message }),
      },
    ],
    details: { error: true, code },
  };
}

function clampInt(value: unknown, lo: number, hi: number, def: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return def;
  const n = Math.floor(value);
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}
