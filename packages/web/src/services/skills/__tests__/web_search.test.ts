/**
 * Tests for web_search skill (Sub-Plan C U2)
 *
 * Coverage:
 *   - happy: returns formatted list of results from the transport
 *   - happy: clamps maxResults to [1, 20]
 *   - edge:  empty result list returns "empty: true" content (no throw)
 *   - edge:  missing/empty query → error content (no throw)
 *   - error: transport throws → error content (no throw)
 *   - util:  tool name/label/description sanity
 */
import { describe, it, expect } from 'vitest';
import { createWebSearchTool, type WebSearchResult, type WebSearchTransport } from '../web_search';

function makeTransport(
  results: WebSearchResult[] | { throws: Error },
): WebSearchTransport {
  if (Array.isArray(results)) {
    return { search: async () => results };
  }
  return { search: async () => { throw results.throws; } };
}

describe('createWebSearchTool', () => {
  it('has the right name/label/description', () => {
    const tool = createWebSearchTool();
    expect(tool.name).toBe('web_search');
    expect(tool.label).toBe('Web Search');
    expect(tool.description.length).toBeGreaterThan(10);
  });

  it('returns formatted results on happy path', async () => {
    const tool = createWebSearchTool({
      transport: makeTransport([
        { title: 'clawdao docs', url: 'https://clawdao.dev', snippet: 'official site' },
        { title: 'pi refactor', url: 'https://github.com/x/y', snippet: 'plan v2.13' },
      ]),
    });
    const result = (await tool.execute(
      'c1',
      { query: 'clawdao' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { count: number } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.query).toBe('clawdao');
    expect(payload.results).toHaveLength(2);
    expect(payload.results[0].title).toBe('clawdao docs');
    expect(result.details.count).toBe(2);
  });

  it('clamps maxResults to [1, 20]', async () => {
    let seenMax = 0;
    const tool = createWebSearchTool({
      transport: {
        search: async (_q, max) => {
          seenMax = max;
          return [];
        },
      },
    });
    await tool.execute('c1', { query: 'x', maxResults: 100 }, undefined, undefined, undefined as never);
    expect(seenMax).toBe(20);

    await tool.execute('c1', { query: 'x', maxResults: 0 }, undefined, undefined, undefined as never);
    expect(seenMax).toBe(1);

    await tool.execute('c1', { query: 'x' }, undefined, undefined, undefined as never);
    expect(seenMax).toBe(5);
  });

  it('returns empty-flagged content when transport returns []', async () => {
    const tool = createWebSearchTool({ transport: makeTransport([]) });
    const result = (await tool.execute(
      'c1',
      { query: 'nothing-here' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { empty: boolean } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.results).toEqual([]);
    expect(payload.hint).toMatch(/配置/);
    expect(result.details.empty).toBe(true);
  });

  it('returns error content when query is empty', async () => {
    const tool = createWebSearchTool({ transport: makeTransport([]) });
    const result = (await tool.execute(
      'c1',
      { query: '' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { error: boolean } };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('INVALID_QUERY');
    expect(result.details.error).toBe(true);
  });

  it('encodes transport errors as content (does not throw)', async () => {
    const tool = createWebSearchTool({
      transport: makeTransport({ throws: new Error('rate limited') }),
    });
    const result = (await tool.execute(
      'c1',
      { query: 'x' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }> };

    const payload = JSON.parse(result.content[0].text);
    expect(payload.error).toBe('SEARCH_FAILED');
    expect(payload.message).toMatch(/rate limited/);
  });
});
