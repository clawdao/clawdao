/**
 * services/memory/__tests__/retrieval.test.ts — Layer 2.
 *
 * Locks the unified-retrieval scoring formula, the scope union, the
 * budget truncation, and the bumpAccessAsync side effect.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockMemoryStorage, mockMemoryManager, retrieveDefault, bumpAccess, mockDiary } = vi.hoisted(() => {
  // Track which FTS IDs the tests put in the store.
  const ftsRows: { id: string; content: string; subject?: string; tags?: string[] }[] = [];
  return {
    mockMemoryStorage: {
      ftsSearch: vi.fn(async (q: string, _limit: number) =>
        ftsRows.filter((r) => r.content.toLowerCase().includes(q.toLowerCase()) ||
                              r.subject?.toLowerCase().includes(q.toLowerCase())),
      ),
      listByScope: vi.fn(async (scope: string, scopeOwner: string | null) => {
        return ftsRows
          .filter((r) => {
            // baseline: include 'global' rows (no owner) + scope/owner match
            const scopeOnRow = (r as unknown as { scope: string; scopeOwner: string | null }).scope ?? 'global';
            const ownerOnRow = (r as unknown as { scopeOwner: string | null }).scopeOwner ?? null;
            if (scopeOnRow !== scope) return false;
            if (scope === 'global') return true;
            return ownerOnRow === scopeOwner;
          })
          .map((r) => ({
            id: r.id,
            type: 'fact' as const,
            priority: 'long_term' as const,
            scope: 'global' as const,
            scopeOwner: null,
            content: r.content,
            subject: r.subject,
            tags: r.tags ?? [],
            source: 'extraction' as const,
            kbSourceIds: [],
            kbSourceSummaries: [],
            importanceScore: 0.5,
            confidence: 0.7,
            accessCount: 0,
            lastAccessedAt: null,
            createdAt: '2026-06-13T00:00:00.000Z',
            updatedAt: '2026-06-13T00:00:00.000Z',
            expiresAt: null,
            supersededBy: null,
          }));
      }),
      incrementAccess: vi.fn(async (id: string) => {
        bumpAccess.calls.push(id);
      }),
      recordRecallEvent: vi.fn(async () => 1),
      upsertEpisode: vi.fn(async () => {}),
      listAllEpisodes: vi.fn(async () => []),
    },
    mockMemoryManager: {
      init: vi.fn(async () => {}),
      listVisible: vi.fn(async (override?: { agentId?: string | null; sessionId?: string | null }) => {
        const agentId = override?.agentId ?? null;
        const sessionId = override?.sessionId ?? null;
        return ftsRows
          .filter((r) => {
            // 'global' scope always; agent-scope when owner matches; session-scope likewise.
            const r1 = r as unknown as { scope: string; scopeOwner: string | null };
            const scope = r1.scope ?? 'global';
            const owner = r1.scopeOwner ?? null;
            if (scope === 'global') return true;
            if (scope === 'agent' && owner === agentId) return true;
            if (scope === 'session' && owner === sessionId) return true;
            return false;
          })
          .map((r) => ({
            id: r.id,
            type: 'fact' as const,
            priority: 'long_term' as const,
            scope: 'global' as const,
            scopeOwner: null,
            content: r.content,
            subject: r.subject,
            tags: r.tags ?? [],
            source: 'extraction' as const,
            kbSourceIds: [],
            kbSourceSummaries: [],
            importanceScore: 0.5,
            confidence: 0.7,
            accessCount: 0,
            lastAccessedAt: null,
            createdAt: '2026-06-13T00:00:00.000Z',
            updatedAt: '2026-06-13T00:00:00.000Z',
            expiresAt: null,
            supersededBy: null,
          }));
      }),
    },
    retrieveDefault: vi.fn(async () => []),
    bumpAccess: { calls: [] as string[] },
    mockDiary: { readDreamsMd: vi.fn(async () => null) },
    _testStore: ftsRows, // not exposed but the ftsSearch/listByScope use closure
  };
});

vi.mock('../storage', () => ({ memoryStorage: mockMemoryStorage }));
vi.mock('../manager', () => ({ memoryManager: mockMemoryManager }));
vi.mock('../../knowledgeBase/retriever', () => ({ retrieveDefault }));
vi.mock('../../tauri', () => ({ invoke: vi.fn() }));
// 只替换 IO（readDreamsMd），解析逻辑用真实现——这样测试覆盖「日记 → 候选命中」全链。
vi.mock('../dreaming/diary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dreaming/diary')>();
  return { ...actual, readDreamsMd: mockDiary.readDreamsMd };
});

import { unifiedRetrieve } from '../retrieval';
import { makeMemory } from './fixtures/memories';

// In-memory storage of test data
// Access the ftsRows via the mock's listByScope: we'll just inject by
// monkey-patching the mock implementations per-test. The actual data layer
// is replaced by listByScope + ftsSearch returns.

beforeEach(() => {
  mockMemoryStorage.ftsSearch.mockClear();
  mockMemoryStorage.listByScope.mockClear();
  mockMemoryStorage.incrementAccess.mockClear();
  mockMemoryStorage.recordRecallEvent.mockClear();
  mockMemoryManager.listVisible.mockClear();
  mockMemoryStorage.listAllEpisodes.mockClear();
  retrieveDefault.mockClear();
  bumpAccess.calls.length = 0;
  // Make retrieveDefault return [] by default (no KB chunks)
  (retrieveDefault as ReturnType<typeof vi.fn>).mockResolvedValue([]);
});

describe('unifiedRetrieve — basic shape', () => {
  it('returns empty result when FTS and KB both return nothing', async () => {
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const r = await unifiedRetrieve('hello', { agentId: null, sessionId: null, knowledgeBaseIds: [] });
    expect(r.memories).toEqual([]);
    expect(r.kbChunks).toEqual([]);
    expect(r.promptFragment).toBe('');
  });

  it('skips the KB step when knowledgeBaseIds is empty', async () => {
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await unifiedRetrieve('q', { agentId: null, sessionId: null, knowledgeBaseIds: [] });
    expect(retrieveDefault).not.toHaveBeenCalled();
  });

  it('calls retrieveDefault when knowledgeBaseIds is non-empty', async () => {
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await unifiedRetrieve('q', { agentId: null, sessionId: null, knowledgeBaseIds: ['kb-1'] });
    expect(retrieveDefault).toHaveBeenCalledWith('q', ['kb-1']);
  });
});

describe('unifiedRetrieve — scope union (FTS + scope-baseline)', () => {
  it('unions FTS hits with high-importance scope-baseline memories', async () => {
    // Two memories: 'foo' matches FTS query; 'bar' is high-importance global baseline.
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...makeMemory({ id: 'm1' }), content: 'foo content', importanceScore: 0.5, lastAccessedAt: null, scope: 'global' as const, scopeOwner: null },
    ]);
    (mockMemoryManager.listVisible as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...makeMemory({ id: 'm2' }), content: 'baseline content', importanceScore: 0.9, lastAccessedAt: '2026-06-13T09:00:00.000Z', scope: 'global' as const, scopeOwner: null },
    ]);
    const r = await unifiedRetrieve('foo', { agentId: null, sessionId: null, knowledgeBaseIds: [] });
    const ids = r.memories.map((m) => m.memory.id).sort();
    expect(ids).toContain('m1');
    expect(ids).toContain('m2');
  });

  it('does NOT add a scope-baseline memory that is also unimportant', async () => {
    // FTS returns one hit. The "baseline" memory is global + not important + never accessed.
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...makeMemory({ id: 'm1' }), content: 'foo', importanceScore: 0.5, scope: 'global' as const, scopeOwner: null, lastAccessedAt: null },
    ]);
    (mockMemoryManager.listVisible as ReturnType<typeof vi.fn>).mockResolvedValue([
      // importance 0.4 < 0.7 threshold AND lastAccessedAt is null → skipped
      { ...makeMemory({ id: 'm2' }), content: 'unimportant', importanceScore: 0.4, scope: 'global' as const, scopeOwner: null, lastAccessedAt: null },
    ]);
    const r = await unifiedRetrieve('foo', { agentId: null, sessionId: null, knowledgeBaseIds: [] });
    expect(r.memories.map((m) => m.memory.id)).toEqual(['m1']);
  });

  it('keeps a high-importance global baseline even if it does NOT match FTS', async () => {
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (mockMemoryManager.listVisible as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...makeMemory({ id: 'm2' }), content: 'always-shown', importanceScore: 0.9, scope: 'global' as const, scopeOwner: null, lastAccessedAt: '2026-06-13T09:00:00.000Z' },
    ]);
    const r = await unifiedRetrieve('foo', { agentId: null, sessionId: null, knowledgeBaseIds: [] });
    expect(r.memories).toHaveLength(1);
    expect(r.memories[0].memory.id).toBe('m2');
  });

  it('admits a mid-importance baseline record that shares a token with the query (memory-routing fix #2)', async () => {
    // FTS misses the record (e.g. user typed "daoclaw" but the record has
    // "ClawDao" — FTS5 phrase match doesn't catch the case-insensitive
    // overlap). Before the fix this record (importance 0.5) was dropped
    // because 0.5 < 0.7. After the fix the query-overlap gate lets it
    // in via `hasQueryOverlap && importance >= 0.4`.
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (mockMemoryManager.listVisible as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...makeMemory({ id: 'm2' }), content: '今天是你ClawDao的生日', importanceScore: 0.5, scope: 'global' as const, scopeOwner: null, lastAccessedAt: null },
    ]);
    const r = await unifiedRetrieve('daoclaw的生日是哪天?', { agentId: null, sessionId: null, knowledgeBaseIds: [] });
    expect(r.memories).toHaveLength(1);
    expect(r.memories[0].memory.id).toBe('m2');
    expect(r.memories[0].reason).toBe('important');
  });

  it('still drops a baseline record that has no query overlap and is low importance', async () => {
    // Regression guard: the new overlap gate must NOT let pure-noise
    // records into context. A record with content "weather forecast"
    // and importance 0.3 must stay out when the query is "daoclaw生日".
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (mockMemoryManager.listVisible as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...makeMemory({ id: 'm2' }), content: 'weather forecast today', importanceScore: 0.3, scope: 'global' as const, scopeOwner: null, lastAccessedAt: null },
    ]);
    const r = await unifiedRetrieve('daoclaw生日', { agentId: null, sessionId: null, knowledgeBaseIds: [] });
    expect(r.memories).toHaveLength(0);
  });
});

describe('unifiedRetrieve — KB chunks', () => {
  it('surfaces KB chunks under their own slot', async () => {
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (retrieveDefault as ReturnType<typeof vi.fn>).mockResolvedValue([
      { chunk: { id: 'c1', content: 'KB content', index: 0, metadata: { sourceDoc: 'doc.md', startPosition: 0, endPosition: 100 } }, score: 0.9 },
    ]);
    const r = await unifiedRetrieve('q', { agentId: null, sessionId: null, knowledgeBaseIds: ['kb-1'] });
    expect(r.kbChunks).toHaveLength(1);
    expect(r.kbChunks[0].chunk.id).toBe('c1');
  });
});

describe('unifiedRetrieve — side effects', () => {
  it('bumps access for every surfaced memory (fire-and-forget)', async () => {
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...makeMemory({ id: 'm1', lastAccessedAt: null }), content: 'a', scope: 'global' as const, scopeOwner: null },
      { ...makeMemory({ id: 'm2', lastAccessedAt: null }), content: 'b', scope: 'global' as const, scopeOwner: null },
    ]);
    (mockMemoryManager.listVisible as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const r = await unifiedRetrieve('q', { agentId: null, sessionId: null, knowledgeBaseIds: [] });
    expect(r.memories.map((m) => m.memory.id).sort()).toEqual(['m1', 'm2']);
    // bumpAccessAsync is async; wait a microtask.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(bumpAccess.calls.sort()).toEqual(['m1', 'm2']);
  });

  it('does not bubble errors when incrementAccess throws', async () => {
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...makeMemory({ id: 'm1', lastAccessedAt: null }), content: 'a', scope: 'global' as const, scopeOwner: null },
    ]);
    (mockMemoryStorage.incrementAccess as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
    const r = await unifiedRetrieve('q', { agentId: null, sessionId: null, knowledgeBaseIds: [] });
    // retrieval still succeeded
    expect(r.memories).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    // The fire-and-forget rejected silently (no propagated throw)
    expect(r).toBeTruthy();
  });
});

describe('unifiedRetrieve — never throws', () => {
  it('returns a degraded result when FTS throws', async () => {
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('fts broken'));
    const r = await unifiedRetrieve('q', { agentId: null, sessionId: null, knowledgeBaseIds: [] });
    // No memories, no KB chunks, empty prompt. No thrown error.
    expect(r.memories).toEqual([]);
    expect(r.kbChunks).toEqual([]);
    expect(r.promptFragment).toBe('');
  });

  it('returns a degraded result when listVisible throws', async () => {
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (mockMemoryManager.listVisible as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('vis broken'));
    const r = await unifiedRetrieve('q', { agentId: null, sessionId: null, knowledgeBaseIds: [] });
    expect(r.memories).toEqual([]);
  });
});

describe('unifiedRetrieve — 梦境日记第五路召回（2026-11-30）', () => {
  const DIARY = [
    '# Dream Diary',
    '',
    '<!-- dream-entry -->',
    '*2026-11-29*',
    '',
    '## What Happened',
    '（无）',
    '',
    '## Reflections',
    '（无）',
    '',
    '## Candidates',
    '- [likely_situational] OpenScreen 竖屏录屏配置配方 [memory/mem-abc123]',
    '- [likely_durable] 品牌规范与许可协议属于持久事实',
    '',
    '## Possible Lasting Updates',
    '（无）',
    '<!-- /dream-entry -->',
  ].join('\n');

  beforeEach(() => {
    (mockMemoryStorage.ftsSearch as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (mockMemoryManager.listVisible as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (mockMemoryStorage.listAllEpisodes as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (mockDiary.readDreamsMd as ReturnType<typeof vi.fn>).mockResolvedValue(DIARY);
  });

  it('只在日记里的知识（如 OpenScreen 配方）也能被召回，且标记为未扎根线索', async () => {
    const r = await unifiedRetrieve('OpenScreen 竖屏录屏配置配方 是什么？', {
      agentId: null,
      sessionId: null,
      knowledgeBaseIds: [],
      source: 'ceo',
    });
    expect(r.dreamCandidates).toHaveLength(1);
    expect(r.dreamCandidates[0].candidate.text).toContain('OpenScreen 竖屏录屏配置配方');
    expect(r.dreamCandidates[0].diaryDate).toBe('2026-11-29');
    // 注入片段要有「未扎根」状态说明，防止模型当成已验证事实
    expect(r.promptFragment).toContain('梦境候选');
    expect(r.promptFragment).toContain('尚未扎根');
    expect(r.promptFragment).toContain('OpenScreen');
  });

  it('不相关的候选不注入；日记读取失败静默降级', async () => {
    const r1 = await unifiedRetrieve('完全无关的查询词比如天气预报', {
      agentId: null,
      sessionId: null,
      knowledgeBaseIds: [],
    });
    expect(r1.dreamCandidates).toHaveLength(0);

    (mockDiary.readDreamsMd as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('disk gone'));
    const r2 = await unifiedRetrieve('OpenScreen 配方', {
      agentId: null,
      sessionId: null,
      knowledgeBaseIds: [],
    });
    expect(r2.dreamCandidates).toEqual([]);
    expect(r2.promptFragment).toBe('');
  });
});
