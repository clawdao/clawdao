/**
 * suggestCapability — Sub-Plan U4
 *
 * `suggest_capability` Pi `ToolDefinition`. Lets any Pi session (CEO,
 * Employee) suggest relevant tools based on a natural-language query.
 * The agent provides a `query`; we scan three sources (core skills,
 * SKILL.md user-defined skills, MCP servers) via simple keyword matching
 * and return the top-3 matches with quality ratings.
 *
 * ## Boundaries
 * - This file: Pi `ToolDefinition` factory + parameter schema.
 * - Not in this file: the actual skill/MCP data sources — those are
 *   injected via `SuggestCapabilitySources` (default: real imports).
 *
 * ## Error handling
 * `execute()` must NEVER throw — Pi's loop turns thrown tool errors into a
 * result that interrupts the agent. We catch all exceptions and return them
 * as a text content block (the Sub-Plan C skill pattern). This mirrors the
 * contract used by `services/adapters/kbSearch.ts`.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';
import { getAllSkillToolDefinitions, getSkillMdLoader } from '../skillRegistry';
import { mcpBridge } from '../mcp/tauri-bridge';

// ── Data source types ────────────────────────────────────────────────

export interface SourceToolInfo {
  name: string;
  label?: string;
  description: string;
}

export interface SourceMcpToolInfo extends SourceToolInfo {
  serverId: string;
}

export interface SuggestCapabilitySources {
  /** Core/system skills (file_read, web_search, etc.) */
  getCoreTools(): SourceToolInfo[];
  /** SKILL.md user-defined skills */
  getUserSkillTools(): SourceToolInfo[];
  /** MCP server tools */
  getAllMcpTools(): Promise<SourceMcpToolInfo[]>;
}

// ── Parameter schema ─────────────────────────────────────────────────

const parameters: TSchema = Type.Object({
  query: Type.String({
    description:
      '你要寻找的能力的关键词。使用自然语言描述你想要完成的任务，例如 "北京天气"、"量子计算"。',
  }),
});

// ── Scored match type ────────────────────────────────────────────────

interface ScoredMatch {
  name: string;
  label?: string;
  description: string;
  category: 'core' | 'skillmd' | 'mcp';
  serverId?: string;
  quality: 'high' | 'medium' | 'low';
  matchedKeywords: string[];
}

// ── Default sources (production) ─────────────────────────────────────

export const defaultSuggestCapabilitySources: SuggestCapabilitySources = {
  getCoreTools(): SourceToolInfo[] {
    return getAllSkillToolDefinitions().map((t) => ({
      name: t.name ?? '',
      label: (t as Record<string, unknown>).label as string | undefined,
      description: t.description ?? '',
    }));
  },

  getUserSkillTools(): SourceToolInfo[] {
    const loader = getSkillMdLoader();
    return loader.listTools().map((t) => ({
      name: t.name ?? '',
      label: (t as Record<string, unknown>).label as string | undefined,
      description: t.description ?? '',
    }));
  },

  async getAllMcpTools(): Promise<SourceMcpToolInfo[]> {
    try {
      const serverIds = await mcpBridge.listServers();
      const all: SourceMcpToolInfo[] = [];
      for (const serverId of serverIds) {
        try {
          const tools = await mcpBridge.listTools(serverId);
          for (const t of tools) {
            all.push({
              name: t.name,
              description: t.description ?? '',
              serverId,
            });
          }
        } catch {
          // skip servers that fail to list tools
        }
      }
      return all;
    } catch {
      return [];
    }
  },
};

// ── Keyword matching logic ───────────────────────────────────────────

/**
 * Split text into searchable keywords. CJK characters become individual
 * tokens; ASCII words are split on whitespace/punctuation.
 */
function tokenize(text: string): string[] {
  const tokens: string[] = [];
  let current = '';
  for (const ch of text) {
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    // CJK character → individual token
    if (/[一-鿿㐀-䶿豈-﫿]/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      tokens.push(ch);
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  // Lowercase, deduplicate, filter empty / pure-punctuation
  const seen = new Set<string>();
  return tokens
    .map((t) =>
      t
        .toLowerCase()
        .replace(/[^a-z0-9一-鿿㐀-䶿豈-﫿]/g, ''),
    )
    .filter((t) => t.length > 0 && !seen.has(t) && seen.add(t));
}

/**
 * Score a tool against a set of keywords. A keyword matches if it appears
 * as a substring in the tool's name, label, or description.
 */
function scoreTool(
  keywords: string[],
  tool: { name: string; label?: string; description: string },
): { score: number; matchedKeywords: string[] } {
  const searchText = `${tool.name} ${tool.label ?? ''} ${tool.description}`.toLowerCase();
  const matchedKeywords: string[] = [];
  for (const kw of keywords) {
    if (searchText.includes(kw)) {
      matchedKeywords.push(kw);
    }
  }
  const score = keywords.length > 0 ? matchedKeywords.length / keywords.length : 0;
  return { score, matchedKeywords };
}

/**
 * Classify match quality based on keyword match ratio.
 * >=50% → high, >25% → medium, else low.
 */
function classifyQuality(score: number): 'high' | 'medium' | 'low' {
  if (score >= 0.5) return 'high';
  if (score > 0.25) return 'medium';
  return 'low';
}

// ── Tool factory ─────────────────────────────────────────────────────

export function createSuggestCapabilityTool(
  sources?: SuggestCapabilitySources,
): ToolDefinition {
  const resolvedSources = sources ?? defaultSuggestCapabilitySources;

  return {
    name: 'suggest_capability',
    label: 'Suggest Capability',
    description:
      '扫描所有可用工具（内置技能、SKILL.md 用户自定义技能、MCP 服务器）并推荐匹配的工具。' +
      '当用户需要某种能力但你无法完成时应优先调用。返回 JSON：{ matches: [{ name, description, category, quality }] }。',
    parameters,
    execute: async (_toolCallId: string, params: unknown) => {
      try {
        const p = (params ?? {}) as { query?: unknown };

        if (typeof p.query !== 'string' || p.query.trim().length === 0) {
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({
                  error: 'INVALID_QUERY',
                  message: '`query` must be a non-empty string',
                }),
              },
            ],
            details: { error: true, code: 'INVALID_QUERY' },
          };
        }

        const query = p.query.trim();

        // Gather tools from all three sources
        const coreTools = resolvedSources.getCoreTools();
        const skillTools = resolvedSources.getUserSkillTools();
        const mcpTools = await resolvedSources.getAllMcpTools();

        const noCustomTools =
          coreTools.length === 0 &&
          skillTools.length === 0 &&
          mcpTools.length === 0;

        // Tokenize query
        const keywords = tokenize(query);

        if (keywords.length === 0) {
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({
                  matches: [],
                  total: 0,
                  query,
                  hint: '无法从查询中提取关键词。请用更具体的词语描述你需要的功能。',
                }),
              },
            ],
            details: { hits: 0 },
          };
        }

        // Score all tools
        const allMatches: ScoredMatch[] = [];

        for (const t of coreTools) {
          const { score, matchedKeywords } = scoreTool(keywords, t);
          if (score > 0) {
            allMatches.push({
              name: t.name,
              label: t.label,
              description: t.description,
              category: 'core',
              quality: classifyQuality(score),
              matchedKeywords,
            });
          }
        }

        for (const t of skillTools) {
          const { score, matchedKeywords } = scoreTool(keywords, t);
          if (score > 0) {
            allMatches.push({
              name: t.name,
              label: t.label,
              description: t.description,
              category: 'skillmd',
              quality: classifyQuality(score),
              matchedKeywords,
            });
          }
        }

        for (const t of mcpTools) {
          const { score, matchedKeywords } = scoreTool(keywords, t);
          if (score > 0) {
            allMatches.push({
              name: t.name,
              label: t.label,
              description: t.description,
              category: 'mcp',
              serverId: t.serverId,
              quality: classifyQuality(score),
              matchedKeywords,
            });
          }
        }

        // Sort by score descending (high > medium > low), then by name
        const qualityRank = { high: 3, medium: 2, low: 1 };
        allMatches.sort((a, b) => {
          const rankDiff =
            (qualityRank[b.quality] ?? 0) - (qualityRank[a.quality] ?? 0);
          if (rankDiff !== 0) return rankDiff;
          return a.name.localeCompare(b.name);
        });

        const top3 = allMatches.slice(0, 3);

        if (top3.length === 0) {
          let hint: string;
          if (noCustomTools) {
            hint =
              '当前没有配置自定义工具。你可以安装一个 MCP Server 或创建一个 SKILL.md 来添加功能。';
          } else {
            hint =
              '当前没有匹配的工具。你可以安装一个 MCP Server 或创建一个 SKILL.md 来添加所需功能。';
          }
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({ matches: [], total: 0, query, hint }),
              },
            ],
            details: { hits: 0 },
          };
        }

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                matches: top3.map((m) => ({
                  name: m.name,
                  ...(m.label ? { label: m.label } : {}),
                  description: m.description,
                  category: m.category,
                  ...(m.serverId ? { serverId: m.serverId } : {}),
                  quality: m.quality,
                  matchedKeywords: m.matchedKeywords,
                })),
                total: top3.length,
                query,
              }),
            },
          ],
          details: { hits: top3.length },
        };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                error: 'SUGGEST_CAPABILITY_FAILED',
                message: err instanceof Error ? err.message : String(err),
              }),
            },
          ],
          details: { error: true, code: 'SUGGEST_CAPABILITY_FAILED' },
        };
      }
    },
  } as unknown as ToolDefinition;
}

// ── Pre-bound singleton for the global tool layer ────────────────────

/**
 * Lazy singleton used by `skillRegistry` callers that want to
 * inject the `suggest_capability` tool globally.
 */
export const suggestCapabilityTool = createSuggestCapabilityTool();
