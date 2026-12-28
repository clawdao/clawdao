/**
 * services/adapters/kbSearch — Sub-Plan E (U5) tests
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('../../knowledgeBase/embedding', () => ({
  embedText: vi.fn(),
}));

import { embedText } from '../../knowledgeBase/embedding';
import {
  createKbSearchTool,
  type KbSearchTransport,
} from '../kbSearch';

const fakeEmbedding = vi.mocked(embedText);

function makeTransport(overrides: Partial<KbSearchTransport> = {}): KbSearchTransport {
  return {
    embed: vi.fn(async (q: string) => [0.1, 0.2, 0.3].slice(0, Math.max(1, q.length))),
    searchSimilar: vi.fn(async () => []),
    ...overrides,
  };
}

interface ExecuteResult {
  content: Array<{ type: string; text: string }>;
  details?: Record<string, unknown>;
}

async function callExecute(
  tool: ReturnType<typeof createKbSearchTool>,
  params: unknown,
): Promise<ExecuteResult> {
  // @ts-expect-error — Pi ToolDefinition types are broad
  const result = (await tool.execute('call-1', params, undefined)) as ExecuteResult;
  return result;
}

describe('services/adapters/kbSearch', () => {
  describe('createKbSearchTool', () => {
    it('builds a tool named kb_search with the right description', () => {
      const t = createKbSearchTool();
      expect(t.name).toBe('kb_search');
      expect(typeof t.description).toBe('string');
      expect((t.description as string).length).toBeGreaterThan(20);
    });

    it('returns an error when query is missing', async () => {
      const t = createKbSearchTool({ transport: makeTransport() });
      const r = await callExecute(t, {});
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.error).toBe('INVALID_QUERY');
    });

    it('returns an error when query is empty', async () => {
      const t = createKbSearchTool({ transport: makeTransport() });
      const r = await callExecute(t, { query: '   ' });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.error).toBe('INVALID_QUERY');
    });

    it('truncates queries longer than 1000 chars', async () => {
      const transport = makeTransport();
      const t = createKbSearchTool({ transport });
      const long = 'a'.repeat(1500);
      const r = await callExecute(t, { query: long, knowledgeBaseIds: ['kb-1'] });
      const embed = transport.embed as ReturnType<typeof vi.fn>;
      expect(embed).toHaveBeenCalledWith('a'.repeat(1000));
    });

    it('returns hint when no knowledge bases are bound or passed', async () => {
      const t = createKbSearchTool({ transport: makeTransport() });
      const r = await callExecute(t, { query: 'hi' });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.results).toEqual([]);
      expect(parsed.hint).toContain('No knowledge bases bound');
      expect(r.details).toEqual({ hits: 0, reason: 'no_kb_bound' });
    });

    it('runs embed + searchSimilar with defaults and returns hits', async () => {
      const transport = makeTransport({
        searchSimilar: vi.fn(async () => [
          {
            id: 'c1',
            content: 'snippet 1',
            score: 0.91,
            metadata_json: JSON.stringify({ sourceDoc: 'doc-a.md' }),
          },
          {
            id: 'c2',
            content: 'snippet 2',
            score: 0.73,
            metadata_json: 'not-json',
          },
        ]),
      });
      const t = createKbSearchTool({
        transport,
        defaultKnowledgeBaseIds: ['kb-1', 'kb-2'],
        defaultTopK: 3,
        defaultScoreThreshold: 0.4,
      });
      const r = await callExecute(t, { query: 'clawdao' });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.results).toHaveLength(2);
      expect(parsed.results[0]).toEqual({
        id: 'c1',
        content: 'snippet 1',
        score: 0.91,
        source: 'doc-a.md',
      });
      // malformed metadata_json → source: null
      expect(parsed.results[1].source).toBeNull();
      expect(parsed.topK).toBe(3);
      expect(parsed.threshold).toBe(0.4);
      expect(parsed.kbIds).toEqual(['kb-1', 'kb-2']);
      const search = transport.searchSimilar as ReturnType<typeof vi.fn>;
      expect(search).toHaveBeenCalledWith(expect.any(Array), ['kb-1', 'kb-2'], 3, 0.4);
      expect(r.details).toEqual({ hits: 2 });
    });

    it('clamps topK to [1, 50]', async () => {
      const transport = makeTransport();
      const t = createKbSearchTool({ transport, defaultKnowledgeBaseIds: ['kb-1'] });
      await callExecute(t, { query: 'q', topK: 9999 });
      const search = transport.searchSimilar as ReturnType<typeof vi.fn>;
      expect(search).toHaveBeenCalledWith(expect.any(Array), ['kb-1'], 50, expect.any(Number));
    });

    it('clamps scoreThreshold to [0, 1]', async () => {
      const transport = makeTransport();
      const t = createKbSearchTool({ transport, defaultKnowledgeBaseIds: ['kb-1'] });
      await callExecute(t, { query: 'q', scoreThreshold: 5 });
      const search = transport.searchSimilar as ReturnType<typeof vi.fn>;
      expect(search.mock.calls[0][3]).toBe(1);
    });

    it('uses explicit knowledgeBaseIds over defaults', async () => {
      const transport = makeTransport();
      const t = createKbSearchTool({
        transport,
        defaultKnowledgeBaseIds: ['default-1'],
      });
      await callExecute(t, { query: 'q', knowledgeBaseIds: ['override-1', 'override-2'] });
      const search = transport.searchSimilar as ReturnType<typeof vi.fn>;
      expect(search.mock.calls[0][1]).toEqual(['override-1', 'override-2']);
    });

    it('returns EMBED_FAILED when the embedder throws', async () => {
      const transport = makeTransport({
        embed: vi.fn(async () => {
          throw new Error('quota exceeded');
        }),
      });
      const t = createKbSearchTool({ transport, defaultKnowledgeBaseIds: ['kb-1'] });
      const r = await callExecute(t, { query: 'q' });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.error).toBe('EMBED_FAILED');
      expect(parsed.message).toContain('quota exceeded');
    });

    it('returns KB_SEARCH_FAILED when the search call throws', async () => {
      const transport = makeTransport({
        searchSimilar: vi.fn(async () => {
          throw new Error('pgvector offline');
        }),
      });
      const t = createKbSearchTool({ transport, defaultKnowledgeBaseIds: ['kb-1'] });
      const r = await callExecute(t, { query: 'q' });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.error).toBe('KB_SEARCH_FAILED');
      expect(parsed.message).toContain('pgvector offline');
    });

    it('handles empty results without throwing', async () => {
      const transport = makeTransport({
        searchSimilar: vi.fn(async () => []),
      });
      const t = createKbSearchTool({ transport, defaultKnowledgeBaseIds: ['kb-1'] });
      const r = await callExecute(t, { query: 'q' });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.results).toEqual([]);
      expect(r.details).toEqual({ hits: 0 });
    });
  });

  describe('default module singleton', () => {
    it('exposes a kbSearchTool with no default knowledge bases', async () => {
      const { kbSearchTool } = await import('../kbSearch');
      const r = await callExecute(kbSearchTool, { query: 'x' });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.results).toEqual([]);
      expect(parsed.hint).toContain('No knowledge bases bound');
    });
  });

  it('does not call the real embedText at module load', () => {
    // The factory is lazy: this assertion is just to lock in that
    // import doesn't trigger any network I/O.
    expect(fakeEmbedding).not.toHaveBeenCalled();
  });
});
