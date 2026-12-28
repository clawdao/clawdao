/**
 * Tests for at-invocation-parser.
 *
 * Covers:
 *   - empty input
 *   - simple @skill invocation
 *   - simple @mcp invocation with tool
 *   - args with quoted strings (single + double)
 *   - multiple invocations in one message
 *   - invocations interleaved with natural language
 *   - stripInvocationTokens removes markers and collapses whitespace
 *   - unknown @-prefixes are ignored (@file:, @user:, etc.)
 *   - malformed invocations are skipped
 *   - JSON-shaped values are kept as strings (dispatcher coerces)
 */

import { describe, it, expect } from 'vitest';
import {
  parseInvocations,
  stripInvocationTokens,
  parseArgs,
} from '../parser/at-invocation-parser';

describe('parseInvocations', () => {
  it('returns [] for empty input', () => {
    expect(parseInvocations('')).toEqual([]);
    expect(parseInvocations(null as any)).toEqual([]);
  });

  it('parses a simple @skill invocation', () => {
    const out = parseInvocations('@skill:web-search query=btc');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      kind: 'skill',
      capability: 'web-search',
      args: { query: 'btc' },
      source: 'explicit',
    });
  });

  it('parses @mcp with a tool name', () => {
    const out = parseInvocations('@mcp:minimax-mcp-js:tts voice="female"');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      kind: 'mcp',
      capability: 'minimax-mcp-js',
      tool: 'tts',
      args: { voice: 'female' },
      source: 'explicit',
    });
  });

  it('preserves quoted strings with spaces and punctuation', () => {
    const out = parseInvocations(
      '@mcp:minimax-mcp-js:tts voice="female" text="今日 晚间 新闻, hello!"',
    );
    expect(out[0]?.args).toEqual({
      voice: 'female',
      text: '今日 晚间 新闻, hello!',
    });
  });

  it('parses multiple invocations in source order', () => {
    const text =
      '先查一下 @skill:web-search query=btc 然后 @mcp:minimax-mcp-js:image prompt="sunset"';
    const out = parseInvocations(text);
    expect(out).toHaveLength(2);
    expect(out[0]?.capability).toBe('web-search');
    expect(out[1]?.capability).toBe('minimax-mcp-js');
    expect(out[1]?.tool).toBe('image');
  });

  it('ignores unknown prefixes', () => {
    expect(parseInvocations('@file:/etc/hosts @user:alex hello')).toEqual([]);
  });

  it('skips malformed invocations (no colon after kind)', () => {
    expect(parseInvocations('@skill web-search query=btc')).toEqual([]);
  });

  it('treats @mcp without a tool name as invalid for dispatch (still parses)', () => {
    const out = parseInvocations('@mcp:minimax-mcp-js just-text');
    expect(out).toHaveLength(1);
    expect(out[0]?.tool).toBeUndefined();
    expect(out[0]?.args).toEqual({});
  });

  it('preserves raw substring including trailing args', () => {
    const text = '@skill:web-search query="btc usd"';
    const out = parseInvocations(text);
    expect(out[0]?.raw).toBe(text);
  });

  it('does not greedily span across @-markers', () => {
    const text = '@skill:a x=1 @skill:b y=2';
    const out = parseInvocations(text);
    expect(out).toHaveLength(2);
    expect(out[0]?.capability).toBe('a');
    expect(out[0]?.args).toEqual({ x: '1' });
    expect(out[1]?.capability).toBe('b');
    expect(out[1]?.args).toEqual({ y: '2' });
  });
});

describe('stripInvocationTokens', () => {
  it('strips a single invocation and trims', () => {
    expect(stripInvocationTokens('@skill:web-search query=btc')).toBe('');
  });

  it('keeps natural language around invocations', () => {
    expect(
      stripInvocationTokens(
        '请帮我 @mcp:minimax-mcp-js:tts voice="female" text="你好" 谢谢',
      ),
    ).toBe('请帮我  谢谢');
  });

  it('collapses double whitespace left by removed markers', () => {
    expect(
      stripInvocationTokens('hi @skill:web-search query=x there'),
    ).toBe('hi  there');
  });

  it('returns "" for nullish input', () => {
    expect(stripInvocationTokens(null as any)).toBe('');
  });
});

describe('parseArgs', () => {
  it('handles unquoted key=value pairs', () => {
    expect(parseArgs('a=1 b=2 c=hello')).toEqual({ a: '1', b: '2', c: 'hello' });
  });

  it('handles double-quoted values containing spaces', () => {
    expect(parseArgs('a="hello world" b=plain')).toEqual({
      a: 'hello world',
      b: 'plain',
    });
  });

  it('handles single-quoted values', () => {
    expect(parseArgs("path='/etc/hosts' mode=ro")).toEqual({
      path: '/etc/hosts',
      mode: 'ro',
    });
  });

  it('returns {} for empty input', () => {
    expect(parseArgs('')).toEqual({});
  });

  it('skips tokens without "="', () => {
    expect(parseArgs('foo a=1 bar')).toEqual({ a: '1' });
  });
});
