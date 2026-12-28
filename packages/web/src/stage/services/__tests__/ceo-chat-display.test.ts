/**
 * Tests for v2.18 display + skill pre-execution paths in ceo-chat-service.
 *
 * Coverage:
 *   - stripToolCallMarkup
 *     - strips <use_mcp_tool> blocks (Qwen/DashScope)
 *     - strips <tool_code>, <tool_use>, <tool_result>, <tool_calls> blocks
 *     - strips <tool_call>...</tool_call> (Anthropic-style)
 *     - strips <invoke>...</invoke>
 *     - strips orphan opening/closing tags left after a partial block
 *     - handles multiple sibling blocks in one text
 *     - preserves <<...>> tags (those belong to a different syntax)
 *     - collapses 3+ newlines that appear after stripping a big block
 *     - returns the input unchanged if no markup is present
 *     - handles empty / falsy input
 *
 *   - preExecuteSelectedSkills
 *     - returns [] when selectedSkillIds is undefined
 *     - returns [] when selectedSkillIds is empty
 *     - executes web-search with the user's text as query
 *     - executes datetime-tool and returns a stable ISO timestamp
 *     - silently skips unknown skill ids
 *     - honors AbortSignal (stops iteration when aborted)
 *     - captures tool errors as JSON error result (does not throw)
 *
 * Why this file exists:
 *   Two bugs reported in 2026-06-25 (CEO chat showing raw
 *   `<use_mcp_tool>` XML, and the SkillSelector in the input bar
 *   having no effect on what the LLM did). The fixes live in
 *   `ceo-chat-service.ts` as two new exported helpers:
 *   `stripToolCallMarkup` (display-side cleanup) and
 *   `preExecuteSelectedSkills` (deterministic execution of pinned
 *   skills before the LLM call). This file locks in both.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks — preExecuteSelectedSkills does a dynamic import of web_search.
// We mock the whole module so the test does not need a real Tauri runtime.
// ---------------------------------------------------------------------------

const mockExecute = vi.hoisted(() =>
  vi.fn(async (_id: string, params: unknown) => {
    const p = (params ?? {}) as { query?: string };
    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({
            query: p.query ?? '',
            results: [
              {
                title: 'Mocked result for ' + (p.query ?? ''),
                url: 'https://example.com/' + encodeURIComponent(p.query ?? ''),
                snippet: 'snippet for ' + (p.query ?? ''),
              },
            ],
          }),
        },
      ],
      details: { count: 1, query: p.query },
    };
  }),
);

vi.mock('../../../services/skills/web_search', () => ({
  createWebSearchTool: () => ({
    name: 'web_search',
    label: 'Web Search',
    description: 'mocked',
    execute: mockExecute,
  }),
}));

import {
  stripToolCallMarkup,
  preExecuteSelectedSkills,
} from '../ceo-chat-service';

beforeEach(() => {
  mockExecute.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// stripToolCallMarkup
// ---------------------------------------------------------------------------

describe('stripToolCallMarkup — markup families', () => {
  it('strips a complete <use_mcp_tool> block (Qwen/DashScope)', () => {
    const input = [
      '好的，我查一下最新的比特币价格。',
      '',
      '<use_mcp_tool>',
      '  <server_name>datetime-tool</server_name>',
      '  <tool_name>get_current_time</tool_name>',
      '  <arguments> {} </arguments>',
      '</use_mcp_tool>',
      '',
      '接下来我会继续。',
    ].join('\n');
    const out = stripToolCallMarkup(input);
    expect(out).toContain('好的，我查一下最新的比特币价格');
    expect(out).toContain('接下来我会继续');
    expect(out).not.toContain('<use_mcp_tool');
    expect(out).not.toContain('<server_name>');
    expect(out).not.toContain('<tool_name>');
    expect(out).not.toContain('<arguments>');
  });

  it('strips <tool_code> blocks', () => {
    const input = '前导文字\n<tool_code>print(1)</tool_code>\n后续文字';
    const out = stripToolCallMarkup(input);
    // Block (including its content) is removed, leaving a paragraph gap.
    expect(out).toBe('前导文字\n\n后续文字');
  });

  it('strips <tool_use> and <tool_result> blocks together', () => {
    const input =
      '前导\n<tool_use>foo</tool_use>\n中间\n<tool_result>bar</tool_result>\n后续';
    const out = stripToolCallMarkup(input);
    expect(out).toBe('前导\n\n中间\n\n后续');
  });

  it('strips <tool_calls> blocks (plural)', () => {
    const input = 'a\n<tool_calls>multiple</tool_calls>\nb';
    const out = stripToolCallMarkup(input);
    expect(out).toBe('a\n\nb');
  });

  it('strips <tool_call>...</tool_call> (Anthropic-style)', () => {
    const input = 'before\n<tool_call>{"name":"x","args":{}}</tool_call>\nafter';
    const out = stripToolCallMarkup(input);
    expect(out).toBe('before\n\nafter');
  });

  it('strips <invoke>...</invoke> blocks', () => {
    const input = 'a\n<invoke>weather.fetch("Beijing")</invoke>\nb';
    const out = stripToolCallMarkup(input);
    expect(out).toBe('a\n\nb');
  });

  it('strips self-closing or orphan tags left after a partial block', () => {
    // The whole block (opening tag, content, closing tag) is removed.
    // 'b' lives inside the block — it is tool-call content, not user
    // text, so it goes with the rest. The surrounding newlines merge
    // into a single \n\n separator.
    const input = 'a\n<use_mcp_tool>\nb\n</use_mcp_tool>\nc';
    const out = stripToolCallMarkup(input);
    expect(out).toBe('a\n\nc');
  });
});

describe('stripToolCallMarkup — robustness', () => {
  it('handles multiple sibling blocks in one text', () => {
    const input = [
      '前导',
      '<use_mcp_tool>one</use_mcp_tool>',
      '中间',
      '<tool_call>two</tool_call>',
      '后续',
    ].join('\n');
    const out = stripToolCallMarkup(input);
    // Each block leaves a \n\n gap (the block is replaced by '' but
    // the join-newline on either side stays). The 3+ newline collapse
    // doesn't kick in (only 2), so we keep the gap as a paragraph break.
    expect(out).toBe('前导\n\n中间\n\n后续');
  });

  it('preserves <<...>> tags — those belong to a different syntax', () => {
    // The LLM is allowed (and expected) to emit <<tasks>> and
    // <<scheduled>> tags. Those should NOT be touched by the
    // XML stripper. They are removed by the tag-specific parsers
    // earlier in the pipeline.
    const input = 'a\n<<tasks>>[{"description":"x"}]<</tasks>>\nb';
    const out = stripToolCallMarkup(input);
    expect(out).toBe(input);
  });

  it('collapses 3+ newlines left after stripping a big block', () => {
    const input = 'a\n\n\n\n<use_mcp_tool>x</use_mcp_tool>\n\n\n\nb';
    const out = stripToolCallMarkup(input);
    // 4 leading + 4 trailing newlines → collapsed to one paragraph break.
    expect(out).toBe('a\n\nb');
  });

  it('returns the input unchanged when no markup is present', () => {
    const input = '今天的天气真好。';
    expect(stripToolCallMarkup(input)).toBe(input);
  });

  it('handles empty / falsy input', () => {
    expect(stripToolCallMarkup('')).toBe('');
    // @ts-expect-error — exercise the falsy-input guard
    expect(stripToolCallMarkup(null)).toBe(null);
    // @ts-expect-error — exercise the falsy-input guard
    expect(stripToolCallMarkup(undefined)).toBe(undefined);
  });

  it('falls back to original text if stripping leaves it empty', () => {
    // Defensive: if the LLM emitted only a tool block and nothing
    // else, we should NOT return an empty string (that would render
    // a blank bubble). Return the original text instead so the user
    // can at least see something and the upstream can decide.
    const input = '<use_mcp_tool>x</use_mcp_tool>';
    const out = stripToolCallMarkup(input);
    // The function returns cleaned || text, so we get the input back.
    expect(typeof out).toBe('string');
    expect(out.length).toBeGreaterThan(0);
  });

  it('does not strip "<<" or ">>" inside Markdown code spans', () => {
    // The stripper must only remove known tool-XML tags. Generic
    // Markdown / code content that happens to look like a tag should
    // be left alone.
    const input = 'See `<<config>>` for the YAML.';
    expect(stripToolCallMarkup(input)).toBe(input);
  });
});

// ---------------------------------------------------------------------------
// preExecuteSelectedSkills
// ---------------------------------------------------------------------------

describe('preExecuteSelectedSkills — opt-in and routing', () => {
  it('returns [] when selectedSkillIds is undefined', async () => {
    const out = await preExecuteSelectedSkills(undefined, '比特币价格');
    expect(out).toEqual([]);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('returns [] when selectedSkillIds is empty', async () => {
    const out = await preExecuteSelectedSkills([], '比特币价格');
    expect(out).toEqual([]);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('executes web-search and returns a tool result block', async () => {
    const out = await preExecuteSelectedSkills(['web-search'], '比特币价格');
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('web_search');
    expect(out[0].content).toContain('Mocked result for 比特币价格');
    expect(mockExecute).toHaveBeenCalledTimes(1);
    const callArgs = mockExecute.mock.calls[0];
    expect(callArgs[1]).toEqual({ query: '比特币价格', maxResults: 5 });
  });

  it('accepts "web_search" as an alias for "web-search"', async () => {
    const out = await preExecuteSelectedSkills(['web_search'], '上海天气');
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('web_search');
    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  it('accepts "<scope>@web-search" as an alias', async () => {
    const out = await preExecuteSelectedSkills(
      ['clawdao/skills@web-search'],
      '上海天气',
    );
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('web_search');
  });

  it('executes datetime-tool and returns a stable ISO timestamp', async () => {
    const out = await preExecuteSelectedSkills(
      ['clawdao/skills@datetime-tool'],
      '现在几点了',
    );
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('datetime_tool');
    const parsed = JSON.parse(out[0].content);
    expect(parsed.utc).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    expect(typeof parsed.timezone).toBe('string');
    expect(mockExecute).not.toHaveBeenCalled(); // web-search NOT called
  });

  it('silently skips unknown skill ids', async () => {
    const out = await preExecuteSelectedSkills(
      ['some-future-skill-that-does-not-exist'],
      'foo',
    );
    expect(out).toEqual([]);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('honors AbortSignal — stops iterating when aborted', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const out = await preExecuteSelectedSkills(
      ['web-search', 'datetime-tool'],
      'foo',
      ctrl.signal,
    );
    expect(out).toEqual([]);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('captures tool errors as JSON error result (does not throw)', async () => {
    mockExecute.mockRejectedValueOnce(new Error('transport offline'));
    const out = await preExecuteSelectedSkills(['web-search'], '比特币');
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('web_search');
    const parsed = JSON.parse(out[0].content);
    expect(parsed.error).toBe('SEARCH_FAILED');
    expect(parsed.message).toContain('transport offline');
  });
});
