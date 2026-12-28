/**
 * services/adapters/suggestCapability — Sub-Plan U4 tests
 *
 * Coverage:
 *   - happy: factory builds a tool with correct name/description
 *   - happy: query with matching core tools returns top matches with quality
 *   - happy: query with matching MCP tools returns MCP results
 *   - happy: query with matching SKILL.md tools returns SKILL.md results
 *   - edge:  missing query, empty query → INVALID_QUERY error
 *   - edge:  no custom tools registered → Chinese hint
 *   - edge:  tools exist but none match → Chinese hint
 *   - edge:  error thrown by source → caught and returned as error content
 *   - edge:  returns at most 3 results sorted by quality
 *   - util:  default singleton has the right name
 *   - util:  tool is registered in CORE_SKILL_FACTORIES
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import {
  createSuggestCapabilityTool,
  type SuggestCapabilitySources,
} from '../suggestCapability';

// ── Helpers ──────────────────────────────────────────────────────────

function makeEmptySources(): SuggestCapabilitySources {
  return {
    getCoreTools: () => [],
    getUserSkillTools: () => [],
    getAllMcpTools: async () => [],
  };
}

function makeSources(
  overrides: Partial<SuggestCapabilitySources> = {},
): SuggestCapabilitySources {
  return { ...makeEmptySources(), ...overrides };
}

interface ExecuteResult {
  content: Array<{ type: string; text: string }>;
  details?: Record<string, unknown>;
}

async function callExecute(
  tool: ReturnType<typeof createSuggestCapabilityTool>,
  params: unknown,
): Promise<ExecuteResult> {
  // @ts-expect-error — Pi ToolDefinition types are broad
  const result = (await tool.execute('call-1', params, undefined)) as ExecuteResult;
  return result;
}

function parseResult(result: ExecuteResult): unknown {
  return JSON.parse(result.content[0].text);
}

// ── Tests ────────────────────────────────────────────────────────────

describe('services/adapters/suggestCapability', () => {
  describe('createSuggestCapabilityTool', () => {
    it('builds a tool named suggest_capability with the right description', () => {
      const t = createSuggestCapabilityTool();
      expect(t.name).toBe('suggest_capability');
      expect(typeof t.description).toBe('string');
      expect((t.description as string).length).toBeGreaterThan(20);
    });

    it('returns INVALID_QUERY when query is missing', async () => {
      const t = createSuggestCapabilityTool(makeEmptySources());
      const r = await callExecute(t, {});
      const parsed = parseResult(r) as { error?: string; message?: string };
      expect(parsed.error).toBe('INVALID_QUERY');
      expect(parsed.message).toContain('non-empty string');
    });

    it('returns INVALID_QUERY when query is empty', async () => {
      const t = createSuggestCapabilityTool(makeEmptySources());
      const r = await callExecute(t, { query: '   ' });
      const parsed = parseResult(r) as { error?: string };
      expect(parsed.error).toBe('INVALID_QUERY');
    });

    it('returns hint for no custom tools when all sources are empty', async () => {
      const t = createSuggestCapabilityTool(makeEmptySources());
      const r = await callExecute(t, { query: '量子计算' });
      const parsed = parseResult(r) as {
        matches: unknown[];
        total: number;
        hint?: string;
      };
      expect(parsed.matches).toEqual([]);
      expect(parsed.total).toBe(0);
      expect(parsed.hint).toContain('没有配置自定义工具');
    });

    it('returns hint for no matches when tools exist but none match', async () => {
      const sources = makeSources({
        getCoreTools: () => [
          { name: 'web_search', description: '搜索互联网信息' },
        ],
      });
      const t = createSuggestCapabilityTool(sources);
      const r = await callExecute(t, { query: '量子计算' });
      const parsed = parseResult(r) as {
        matches: unknown[];
        hint?: string;
      };
      expect(parsed.matches).toEqual([]);
      expect(parsed.hint).toContain('没有匹配');
    });

    it('finds matching core tools by keyword overlap', async () => {
      const sources = makeSources({
        getCoreTools: () => [
          { name: 'web_search', description: '搜索互联网信息，获取实时数据' },
          { name: 'file_read', description: '读取文件内容' },
        ],
      });
      const t = createSuggestCapabilityTool(sources);
      const r = await callExecute(t, { query: '搜索' });
      const parsed = parseResult(r) as {
        matches: Array<{ name: string; quality: string }>;
        total: number;
      };
      expect(parsed.total).toBeGreaterThan(0);
      const match = parsed.matches.find((m) => m.name === 'web_search');
      expect(match).toBeDefined();
      expect(match!.quality).toBe('high');
    });

    it('finds matching MCP tools', async () => {
      const sources = makeSources({
        getAllMcpTools: async () => [
          {
            name: 'weather',
            description: '获取城市天气信息，支持全国城市',
            serverId: 'mcp-weather',
          },
          { name: 'translate', description: '文本翻译服务', serverId: 'mcp-x' },
        ],
      });
      const t = createSuggestCapabilityTool(sources);
      const r = await callExecute(t, { query: '北京天气' });
      const parsed = parseResult(r) as {
        matches: Array<{
          name: string;
          category: string;
          serverId?: string;
        }>;
        total: number;
      };
      expect(parsed.total).toBeGreaterThan(0);
      const match = parsed.matches[0];
      expect(match.name).toBe('weather');
      expect(match.category).toBe('mcp');
      expect(match.serverId).toBe('mcp-weather');
    });

    it('finds matching SKILL.md tools', async () => {
      const sources = makeSources({
        getUserSkillTools: () => [
          {
            name: 'skillmd_calc',
            label: '数学计算',
            description: '执行各种数学计算和公式推导',
          },
        ],
      });
      const t = createSuggestCapabilityTool(sources);
      const r = await callExecute(t, { query: '数学公式' });
      const parsed = parseResult(r) as {
        matches: Array<{ name: string; category: string }>;
      };
      expect(parsed.matches.length).toBeGreaterThan(0);
      expect(parsed.matches[0].name).toBe('skillmd_calc');
      expect(parsed.matches[0].category).toBe('skillmd');
    });

    it('returns at most 3 matches sorted by quality', async () => {
      const sources = makeSources({
        getCoreTools: () => [
          { name: 'tool_a', description: 'alpha foo bar baz' },
          { name: 'tool_b', description: 'bravo foo bar' },
          { name: 'tool_c', description: 'charlie foo' },
          { name: 'tool_d', description: 'delta foo bar baz qux' },
        ],
      });
      const t = createSuggestCapabilityTool(sources);
      const r = await callExecute(t, { query: 'foo bar baz' });
      const parsed = parseResult(r) as {
        matches: Array<{ name: string; quality: string }>;
        total: number;
      };
      expect(parsed.matches.length).toBeLessThanOrEqual(3);
      expect(parsed.total).toBeLessThanOrEqual(3);
      // First match should be high quality (≥2/3 keywords)
      expect(parsed.matches[0].quality).toBe('high');
    });

    it('never throws — catches errors and returns them as text content', async () => {
      const sources = makeSources({
        getCoreTools: () => {
          throw new Error('simulated failure');
        },
      });
      const t = createSuggestCapabilityTool(sources);
      const r = await callExecute(t, { query: 'test' });
      const parsed = parseResult(r) as { error?: string; message?: string };
      expect(parsed.error).toBe('SUGGEST_CAPABILITY_FAILED');
      expect(parsed.message).toContain('simulated failure');
    });

    it('includes query in the result', async () => {
      const sources = makeSources({
        getCoreTools: () => [
          { name: 'web_search', description: '搜索' },
        ],
      });
      const t = createSuggestCapabilityTool(sources);
      const r = await callExecute(t, { query: '搜索' });
      const parsed = parseResult(r) as { query?: string };
      expect(parsed.query).toBe('搜索');
    });
  });

  describe('default module singleton', () => {
    it('exposes a suggestCapabilityTool with the right name', async () => {
      const { suggestCapabilityTool } = await import('../suggestCapability');
      expect(suggestCapabilityTool.name).toBe('suggest_capability');
    });
  });

  describe('skillRegistry registration', () => {
    it('registers suggest_capability in CORE_SKILL_FACTORIES', async () => {
      const { CORE_SKILL_FACTORIES } = await import('../../skillRegistry');
      const entry = CORE_SKILL_FACTORIES.find(
        (s) => s.name === 'suggest_capability',
      );
      expect(entry).toBeDefined();
      const tool = entry!.factory();
      expect(tool.name).toBe('suggest_capability');
      expect(typeof tool.execute).toBe('function');
    });
  });
});
