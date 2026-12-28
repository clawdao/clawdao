/**
 * services/adapters/kbAdd — U10 tests
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('../../knowledgeBase/embedding', () => ({
  embedTexts: vi.fn(),
}));

vi.mock('../../knowledgeBase/vectorStore', () => ({
  insertChunks: vi.fn(),
}));

import { embedTexts } from '../../knowledgeBase/embedding';
import { insertChunks } from '../../knowledgeBase/vectorStore';
import { SPACE_VECTOR_KB_ID } from '../../space/spaceVector';
import { createKbAddTool, type KbAddTransport } from '../kbAdd';

const fakeEmbedTexts = vi.mocked(embedTexts);

function makeTransport(overrides: Partial<KbAddTransport> = {}): KbAddTransport {
  return {
    embedTexts: vi.fn(async (texts: string[]) => texts.map(() => [0.1, 0.2, 0.3])),
    insertChunks: vi.fn(async () => undefined),
    ...overrides,
  };
}

interface ExecuteResult {
  content: Array<{ type: string; text: string }>;
  details?: Record<string, unknown>;
}

async function callExecute(
  tool: ReturnType<typeof createKbAddTool>,
  params: unknown,
): Promise<ExecuteResult> {
  // @ts-expect-error — Pi ToolDefinition types are broad
  const result = (await tool.execute('call-1', params, undefined)) as ExecuteResult;
  return result;
}

describe('services/adapters/kbAdd', () => {
  describe('createKbAddTool', () => {
    it('builds a tool named kb_add with the right description', () => {
      const t = createKbAddTool();
      expect(t.name).toBe('kb_add');
      expect(typeof t.description).toBe('string');
      expect((t.description as string).length).toBeGreaterThan(20);
    });

    it('returns an error when knowledgeBaseId is missing', async () => {
      const t = createKbAddTool({ transport: makeTransport() });
      const r = await callExecute(t, { content: 'hello world' });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.error).toBe('INVALID_PARAMS');
    });

    it('returns an error when knowledgeBaseId is empty', async () => {
      const t = createKbAddTool({ transport: makeTransport() });
      const r = await callExecute(t, { knowledgeBaseId: '   ', content: 'hello' });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.error).toBe('INVALID_PARAMS');
    });

    /* ───────── plan 167 W0-3：保留库闸门（空间向量层专用 id） ───────── */

    it('⭐ 守卫没瞎：保留库真值来自 spaceVector（不是测试里写死的字符串）', () => {
      expect(SPACE_VECTOR_KB_ID).toBe('space');
    });

    it('⭐ 拒绝写入保留库 space，且一个字节都没写出去', async () => {
      const transport = makeTransport();
      const t = createKbAddTool({ transport });
      const r = await callExecute(t, {
        knowledgeBaseId: SPACE_VECTOR_KB_ID,
        content: '外部内容，不许进空间向量库',
      });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.error).toBe('RESERVED_KNOWLEDGE_BASE');
      expect(parsed.message).toContain(SPACE_VECTOR_KB_ID);
      // ⭐ 关键：必须是「先拒后停」，不是「先写后报错」
      expect(transport.embedTexts).not.toHaveBeenCalled();
      expect(transport.insertChunks).not.toHaveBeenCalled();
      expect(r.details).toMatchObject({ error: true, code: 'RESERVED_KNOWLEDGE_BASE' });
    });

    it('⭐ trim 之后仍然拒绝（`  space  ` 也算保留库）', async () => {
      const transport = makeTransport();
      const t = createKbAddTool({ transport });
      const r = await callExecute(t, { knowledgeBaseId: `  ${SPACE_VECTOR_KB_ID}  `, content: 'x' });
      expect(JSON.parse(r.content[0].text).error).toBe('RESERVED_KNOWLEDGE_BASE');
      expect(transport.insertChunks).not.toHaveBeenCalled();
    });

    it('⭐ 不误伤：前缀 / 后缀 / 大小写不同的库 id 照常写入', async () => {
      for (const id of ['space-notes', 'my-space', 'Space', 'spacex']) {
        const transport = makeTransport();
        const t = createKbAddTool({ transport });
        const r = await callExecute(t, { knowledgeBaseId: id, content: '正常内容' });
        const parsed = JSON.parse(r.content[0].text);
        expect(parsed.error).toBeUndefined();
        expect(parsed.knowledgeBaseId).toBe(id);
        expect(transport.insertChunks).toHaveBeenCalledTimes(1);
      }
    });

    it('returns an error when content is missing', async () => {
      const t = createKbAddTool({ transport: makeTransport() });
      const r = await callExecute(t, { knowledgeBaseId: 'kb-1' });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.error).toBe('INVALID_PARAMS');
    });

    it('returns an error when content is empty', async () => {
      const t = createKbAddTool({ transport: makeTransport() });
      const r = await callExecute(t, { knowledgeBaseId: 'kb-1', content: '   ' });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.error).toBe('INVALID_PARAMS');
    });

    it('truncates content longer than 100k chars', async () => {
      const transport = makeTransport();
      const t = createKbAddTool({ transport });
      const long = 'x'.repeat(120_000);
      await callExecute(t, { knowledgeBaseId: 'kb-1', content: long });
      const embed = transport.embedTexts as ReturnType<typeof vi.fn>;
      expect(embed).toHaveBeenCalled();
      const passedTexts = embed.mock.calls[0][0] as string[];
      const totalLen = passedTexts.reduce((sum: number, s: string) => sum + s.length, 0);
      expect(totalLen).toBeLessThanOrEqual(100_000);
      expect(totalLen).toBeGreaterThan(0);
    });

    it('chunks, embeds, and inserts content successfully', async () => {
      const transport = makeTransport();
      const t = createKbAddTool({ transport });
      const r = await callExecute(t, {
        knowledgeBaseId: 'kb-1',
        content: 'First paragraph.\n\nSecond paragraph.',
        source: 'test-source',
      });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.inserted).toBeGreaterThanOrEqual(1);
      expect(parsed.knowledgeBaseId).toBe('kb-1');
      expect(parsed.source).toBe('test-source');
      expect(parsed.chunkStrategy).toBe('paragraph');
      expect(r.details).toHaveProperty('inserted');
    });

    it('uses default source when not provided', async () => {
      const transport = makeTransport();
      const t = createKbAddTool({ transport });
      const r = await callExecute(t, {
        knowledgeBaseId: 'kb-1',
        content: 'Some content.',
      });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.source).toMatch(/^kb-add-\d+$/);
    });

    it('respects chunkStrategy parameter', async () => {
      const transport = makeTransport();
      const t = createKbAddTool({ transport });
      const r = await callExecute(t, {
        knowledgeBaseId: 'kb-1',
        content: 'Sentence one. Sentence two. Sentence three.',
        chunkStrategy: 'sentence',
      });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.chunkStrategy).toBe('sentence');
      expect(parsed.inserted).toBeGreaterThan(0);
    });

    it('falls back to paragraph for invalid chunkStrategy', async () => {
      const transport = makeTransport();
      const t = createKbAddTool({ transport });
      const r = await callExecute(t, {
        knowledgeBaseId: 'kb-1',
        content: 'Some content.',
        chunkStrategy: 'invalid',
      });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.chunkStrategy).toBe('paragraph');
    });

    it('returns EMBED_FAILED when the embedder throws', async () => {
      const transport = makeTransport({
        embedTexts: vi.fn(async () => {
          throw new Error('embedding service unavailable');
        }),
      });
      const t = createKbAddTool({ transport });
      const r = await callExecute(t, {
        knowledgeBaseId: 'kb-1',
        content: 'Some content.',
      });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.error).toBe('EMBED_FAILED');
      expect(parsed.message).toContain('embedding service unavailable');
    });

    it('returns INSERT_FAILED when the insert call throws', async () => {
      const transport = makeTransport({
        insertChunks: vi.fn(async () => {
          throw new Error('storage quota exceeded');
        }),
      });
      const t = createKbAddTool({ transport });
      const r = await callExecute(t, {
        knowledgeBaseId: 'kb-1',
        content: 'Some content.',
      });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.error).toBe('INSERT_FAILED');
      expect(parsed.message).toContain('storage quota exceeded');
    });

    it('returns EMBED_FAILED when embedding count mismatches chunks', async () => {
      const transport = makeTransport({
        embedTexts: vi.fn(async (_texts: string[]) => [[0.1]]), // returns fewer than chunks
      });
      const t = createKbAddTool({ transport });
      // Each paragraph is well over the 500-char merge threshold, so chunker
      // will NOT merge them — producing 3 chunks vs 1 embedding.
      const longPara1 = 'A'.repeat(600);
      const longPara2 = 'B'.repeat(600);
      const longPara3 = 'C'.repeat(600);
      const r = await callExecute(t, {
        knowledgeBaseId: 'kb-1',
        content: `${longPara1}\n\n${longPara2}\n\n${longPara3}`,
      });
      const parsed = JSON.parse(r.content[0].text);
      expect(parsed.error).toBe('EMBED_FAILED');
      expect(parsed.message).toContain('Expected');
    });

    it('never throws even with catastrophic errors', async () => {
      const transport = makeTransport({
        embedTexts: vi.fn(async () => {
          throw new Error('catastrophic');
        }),
      });
      const t = createKbAddTool({ transport });
      // Should not throw — should return an error result
      const r = await callExecute(t, {
        knowledgeBaseId: 'kb-1',
        content: 'Some content.',
      });
      expect(r.content).toBeDefined();
      expect(r.content[0].type).toBe('text');
    });
  });

  describe('default module singleton', () => {
    it('exposes a kbAddTool that can be imported', async () => {
      const { kbAddTool } = await import('../kbAdd');
      expect(kbAddTool.name).toBe('kb_add');
    });
  });

  it('does not call the real embedTexts at module load', () => {
    expect(fakeEmbedTexts).not.toHaveBeenCalled();
  });
});
