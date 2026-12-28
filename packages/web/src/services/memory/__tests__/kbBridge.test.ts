/**
 * services/memory/__tests__/kbBridge.test.ts — Layer 2.
 *
 * Locks linkMemoryToMatchingKb (threshold / cap / empty handling) and
 * onKbDocumentCreated (CONTEXT memory write + per-entity link records).
 *
 * Mocks: memoryStorage (writer + KB link), the KB retriever + vector store,
 * memoryManager (writer).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockManager, mockStorage, retrieveDefault, insertChunks } = vi.hoisted(() => ({
  mockManager: {
    add: vi.fn(async (input: { type: string; content: string }) => ({
      id: 'mem-' + Math.random().toString(36).slice(2, 8),
      type: input.type,
      content: input.content,
    })),
    update: vi.fn(async (id: string, patch: Record<string, unknown>) => ({ id, ...patch })),
    get: vi.fn(async () => null),
  },
  mockStorage: {
    upsertKbLink: vi.fn(async () => {}),
    listKbLinksForMemory: vi.fn(async () => []),
    listKbLinksForKb: vi.fn(async () => []),
    deleteKbLinksForMemory: vi.fn(async () => {}),
  },
  retrieveDefault: vi.fn(),
  insertChunks: vi.fn(),
}));

vi.mock('../manager', () => ({ memoryManager: mockManager }));
vi.mock('../storage', () => ({ memoryStorage: mockStorage }));
vi.mock('../../knowledgeBase/retriever', () => ({ retrieveDefault }));
vi.mock('../../knowledgeBase/vectorStore', () => ({ insertChunks }));
vi.mock('../../tauri', () => ({ invoke: vi.fn() }));

import { linkMemoryToMatchingKb, onKbDocumentCreated } from '../kbBridge';
import { makeMemory } from './fixtures/memories';

beforeEach(() => {
  for (const m of [mockManager, mockStorage]) {
    for (const fn of Object.values(m)) {
      if (typeof fn === 'function' && 'mockClear' in fn) (fn as ReturnType<typeof vi.fn>).mockClear();
    }
  }
  (retrieveDefault as ReturnType<typeof vi.fn>).mockReset();
  (insertChunks as ReturnType<typeof vi.fn>).mockReset();
});

const SAMPLE_CHUNK = {
  chunk: {
    id: 'c1',
    content: 'React 18 was released in 2022 with concurrent rendering.',
    index: 0,
    metadata: { sourceDoc: 'react-overview.md', startPosition: 0, endPosition: 100 },
  },
  score: 0.95,
  // ⭐ plan 166 W0-3 —— 检索结果如实带回归属（以前没有这两项，kbBridge 只能猜 kbIds[0]）
  kbId: 'kb-tech-stack',
  documentId: 'doc-1',
  filePath: 'notes/react-overview.md',
};

describe('linkMemoryToMatchingKb', () => {
  it('returns empty when no KB ids are bound', async () => {
    const m = makeMemory({ id: 'mem-x' });
    const links = await linkMemoryToMatchingKb(m, []);
    expect(links).toEqual([]);
    expect(retrieveDefault).not.toHaveBeenCalled();
  });

  it('skips KB work when retrieveDefault returns nothing', async () => {
    (retrieveDefault as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const m = makeMemory({ id: 'mem-x' });
    const links = await linkMemoryToMatchingKb(m, ['kb-1']);
    expect(links).toEqual([]);
    expect(mockStorage.upsertKbLink).not.toHaveBeenCalled();
  });

  it('records a reference link for each chunk above the score threshold', async () => {
    (retrieveDefault as ReturnType<typeof vi.fn>).mockResolvedValue([
      SAMPLE_CHUNK,
      { ...SAMPLE_CHUNK, score: 0.5 }, // below threshold
      { ...SAMPLE_CHUNK, chunk: { ...SAMPLE_CHUNK.chunk, id: 'c2' }, score: 0.7 }, // above
    ]);
    const m = makeMemory({ id: 'mem-x' });
    const links = await linkMemoryToMatchingKb(m, ['kb-1'], { scoreThreshold: 0.6, maxLinks: 5 });
    expect(links).toHaveLength(2); // 0.95 and 0.7, 0.5 filtered out
    expect(mockStorage.upsertKbLink).toHaveBeenCalledTimes(2);
  });

  it('caps the link count at maxLinks', async () => {
    (retrieveDefault as ReturnType<typeof vi.fn>).mockResolvedValue(
      Array.from({ length: 10 }, (_, i) => ({
        ...SAMPLE_CHUNK,
        chunk: { ...SAMPLE_CHUNK.chunk, id: `c${i}` },
        score: 0.99,
      })),
    );
    const m = makeMemory({ id: 'mem-x' });
    const links = await linkMemoryToMatchingKb(m, ['kb-1'], { scoreThreshold: 0.5, maxLinks: 3 });
    expect(links).toHaveLength(3);
  });

  it('mirrors matched kbSourceIds + summaries onto the memory', async () => {
    (retrieveDefault as ReturnType<typeof vi.fn>).mockResolvedValue([SAMPLE_CHUNK]);
    const m = makeMemory({ id: 'mem-x', kbSourceIds: [], kbSourceSummaries: [] });
    await linkMemoryToMatchingKb(m, ['kb-tech-stack'], { scoreThreshold: 0.6 });
    expect(mockManager.update).toHaveBeenCalledWith('mem-x', expect.objectContaining({
      kbSourceIds: expect.arrayContaining(['kb-tech-stack']),
    }));
  });

  // ⭐ plan 166 W0-3 —— 多 KB 场景：链接必须挂到**命中块自己的 kb**，不是 kbIds[0]
  it('⭐ 多 KB：每条链接挂到命中块自己的 kbId（不再猜 kbIds[0]）', async () => {
    (retrieveDefault as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...SAMPLE_CHUNK, kbId: 'kb-second', documentId: 'doc-2', chunk: { ...SAMPLE_CHUNK.chunk, id: 'c2' } },
      { ...SAMPLE_CHUNK, kbId: 'kb-first', documentId: 'doc-1' },
    ]);
    const m = makeMemory({ id: 'mem-x', kbSourceIds: [], kbSourceSummaries: [] });
    const links = await linkMemoryToMatchingKb(m, ['kb-first', 'kb-second'], {
      scoreThreshold: 0.6,
      maxLinks: 5,
    });

    expect(links.map((l) => l.kbId).sort()).toEqual(['kb-first', 'kb-second']);
    // docId 也如实取 document_id（不是文件名）
    expect(links.map((l) => l.docId).sort()).toEqual(['doc-1', 'doc-2']);
    // 镜像到记忆上的 kbSourceIds 也要是两个库
    const patch = (mockManager.update as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect([...patch.kbSourceIds].sort()).toEqual(['kb-first', 'kb-second']);
  });

  it('老数据（无 documentId）⇒ docId 回落 sourceDoc，不丢链接', async () => {
    (retrieveDefault as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...SAMPLE_CHUNK, documentId: null, filePath: null },
    ]);
    const m = makeMemory({ id: 'mem-x' });
    const links = await linkMemoryToMatchingKb(m, ['kb-tech-stack'], { scoreThreshold: 0.6 });
    expect(links[0].docId).toBe('react-overview.md');
    expect(links[0].kbId).toBe('kb-tech-stack');
  });

  it('does not throw when retrieveDefault rejects — returns empty', async () => {
    (retrieveDefault as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('KB down'));
    const links = await linkMemoryToMatchingKb(makeMemory({ id: 'mem-x' }), ['kb-1']);
    expect(links).toEqual([]);
  });
});

describe('onKbDocumentCreated', () => {
  it('writes a CONTEXT memory indexing the document', async () => {
    const mem = await onKbDocumentCreated({
      kbId: 'kb-tech-stack',
      docId: 'react-overview.md',
      title: 'React Overview',
      summary: 'React 18 docs chapter about concurrent rendering',
    });
    expect(mem).not.toBeNull();
    expect(mockManager.add).toHaveBeenCalledTimes(1);
    const m = (mockManager.add as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(m.type).toBe('context');
    expect(m.scope).toBe('global');
    expect(m.content).toContain('React Overview');
    expect(m.priority).toBe('short_term');
  });

  it('records a "source" MemoryKBLink', async () => {
    await onKbDocumentCreated({
      kbId: 'kb-1', docId: 'd1', title: 't', summary: 's',
    });
    expect(mockStorage.upsertKbLink).toHaveBeenCalledTimes(1);
    const call = mockStorage.upsertKbLink.mock.calls[0][0];
    expect(call.relationship).toBe('source');
  });

  it('returns null when summary is empty/whitespace-only', async () => {
    const result = await onKbDocumentCreated({
      kbId: 'kb-1', docId: 'd1', title: 't', summary: '   ',
    });
    expect(result).toBeNull();
    expect(mockManager.add).not.toHaveBeenCalled();
  });

  it('writes a fallback link for the whole doc when entities are not provided', async () => {
    await onKbDocumentCreated({ kbId: 'kb-1', docId: 'd1', title: 't', summary: 's' });
    const call = mockStorage.upsertKbLink.mock.calls[0][0];
    expect(call.chunkIds).toEqual([]);
  });
});
