/**
 * services/memory/__tests__/manager.test.ts — Layer 2.
 *
 * Tests the MemoryManager class: write-time dedup, scope-owner resolution,
 * init idempotency, scope context (set/get/clear/listVisible override).
 *
 * Mocks the storage layer (already locked by Layer 1) and the migration
 * (already locked by its own test). The manager is the orchestration glue;
 * here we verify it routes correctly.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── mocks ──────────────────────────────────────────────────────────────────
// Mock storage with in-memory state so dedup/listByScope work realistically.
// vi.mock is hoisted to top of file, so the mock factory + the state it
// closes over must be declared inside vi.hoisted().

const { storageState, mockStorage, migrationReport } = vi.hoisted(() => {
  const storageState = {
    memories: new Map<string, unknown>(),
    episodes: [] as unknown[],
    scratchpads: new Map<string, unknown>(),
    kbLinks: new Map<string, unknown[]>(),
  };
  const mockStorage = {
    upsert: vi.fn(async (m: { id: string }) => {
      storageState.memories.set(m.id, m);
    }),
    get: vi.fn(async (id: string) => storageState.memories.get(id) ?? null),
    listAll: vi.fn(async () => Array.from(storageState.memories.values())),
    listByScope: vi.fn(async (scope: string, scopeOwner: string | null) => {
      return Array.from(storageState.memories.values()).filter((m) => {
        const mm = m as { scope: string; scopeOwner: string | null };
        if (mm.scope !== scope) return false;
        if (scope === 'global') return true;
        return mm.scopeOwner === scopeOwner;
      });
    }),
    findBySubjectPredicate: vi.fn(async (subject: string, predicate: string, scope: string, scopeOwner: string | null) => {
      return Array.from(storageState.memories.values()).filter((m) => {
        const mm = m as { subject?: string; predicate?: string; scope: string; scopeOwner: string | null; supersededBy: string | null };
        return mm.subject === subject && mm.predicate === predicate && mm.scope === scope &&
               (scope === 'global' || mm.scopeOwner === scopeOwner);
      });
    }),
    ftsSearch: vi.fn(async () => []),
    incrementAccess: vi.fn(async () => {}),
    delete: vi.fn(async (id: string) => { storageState.memories.delete(id); }),
    deleteExpired: vi.fn(async () => 0),
    clearAll: vi.fn(async () => { storageState.memories.clear(); }),
    upsertEpisode: vi.fn(async () => {}),
    listAllEpisodes: vi.fn(async () => storageState.episodes),
    listEpisodesBySession: vi.fn(async () => []),
    deleteEpisode: vi.fn(async () => {}),
    upsertScratchpad: vi.fn(async (s: { scope: string; scopeOwner: string | null }) => {
      storageState.scratchpads.set(`${s.scope}::${s.scopeOwner ?? '__global__'}`, s);
    }),
    getScratchpad: vi.fn(async (scope: string, scopeOwner: string | null) =>
      storageState.scratchpads.get(`${scope}::${scopeOwner ?? '__global__'}`) ?? null,
    ),
    upsertKbLink: vi.fn(async () => {}),
    listKbLinksForMemory: vi.fn(async () => []),
    listKbLinksForMemories: vi.fn(async () => ({})),
    listKbLinksForKb: vi.fn(async () => []),
    deleteKbLinksForMemory: vi.fn(async () => {}),
    enqueueExtraction: vi.fn(async () => {}),
    listPendingExtractions: vi.fn(async () => []),
    setExtractionStatus: vi.fn(async () => {}),
  };
  const migrationReport = { alreadyDone: true, storeMemories: 0, storeEpisodes: 0, storeScratchpad: 0, sqliteMemories: 0, skipped: 0, errors: [] };
  return { storageState, mockStorage, migrationReport };
});

vi.mock('../storage', () => ({ memoryStorage: mockStorage }));
vi.mock('../migration', () => ({ runMemoryMigration: vi.fn(async () => migrationReport) }));

// ── system under test ──────────────────────────────────────────────────────

import { memoryManager } from '../manager';
import type { SemanticMemory } from '../types';
import { makeMemory } from './fixtures/memories';

beforeEach(() => {
  storageState.memories.clear();
  storageState.episodes.length = 0;
  storageState.scratchpads.clear();
  storageState.kbLinks.clear();
  for (const fn of Object.values(mockStorage)) {
    if (typeof fn === 'function' && 'mockClear' in fn) (fn as ReturnType<typeof vi.fn>).mockClear();
  }
  memoryManager.clearScopeContext();
});

// ── scope context ──────────────────────────────────────────────────────────

describe('memoryManager scope context', () => {
  it('set + get round-trips agentId and sessionId', () => {
    memoryManager.setScopeContext({ agentId: 'alice', sessionId: 'sess-1' });
    expect(memoryManager.getScopeContext()).toEqual({ agentId: 'alice', sessionId: 'sess-1' });
  });

  it('clearScopeContext resets both fields to null', () => {
    memoryManager.setScopeContext({ agentId: 'alice', sessionId: 'sess-1' });
    memoryManager.clearScopeContext();
    expect(memoryManager.getScopeContext()).toEqual({ agentId: null, sessionId: null });
  });

  it('setScopeContext is a partial update — unspecified fields keep prior value', () => {
    memoryManager.setScopeContext({ agentId: 'alice', sessionId: 'sess-1' });
    memoryManager.setScopeContext({ sessionId: 'sess-2' });
    expect(memoryManager.getScopeContext()).toEqual({ agentId: 'alice', sessionId: 'sess-2' });
  });
});

// ── write path: dedup + scope owner ───────────────────────────────────────

describe('memoryManager.add — write-time dedup', () => {
  it('inserts a fresh memory when no subject+predicate match exists', async () => {
    const result = await memoryManager.add({
      type: 'fact',
      content: '项目使用 React',
      scope: 'global',
      subject: 'project',
      predicate: 'uses-tool',
    });
    expect(result.content).toBe('项目使用 React');
    expect(storageState.memories.size).toBe(1);
    expect(mockStorage.upsert).toHaveBeenCalledTimes(1);
  });

  it('merges new content into an existing memory when subject+predicate match in same scope', async () => {
    await memoryManager.add({
      type: 'fact', content: '项目使用 React', scope: 'global',
      subject: 'project', predicate: 'uses-tool', tags: ['a'], confidence: 0.6,
    });
    const id = Array.from(storageState.memories.keys())[0];

    const merged = await memoryManager.add({
      type: 'fact', content: '项目使用 React 18', scope: 'global',
      subject: 'project', predicate: 'uses-tool', tags: ['b'], confidence: 0.9,
    });

    expect(storageState.memories.size).toBe(1); // still one memory, not two
    expect(merged.id).toBe(id);
    expect(merged.content).toBe('项目使用 React 18'); // new content wins
    expect(merged.tags).toEqual(expect.arrayContaining(['a', 'b'])); // tags merged
    expect(merged.confidence).toBe(0.9); // max wins
  });

  it('does NOT merge across scopes even with same subject+predicate', async () => {
    await memoryManager.add({
      type: 'fact', content: '内容 A', scope: 'global',
      subject: 'project', predicate: 'uses-tool',
    });
    await memoryManager.add({
      type: 'fact', content: '内容 B', scope: 'agent', scopeOwner: 'alice',
      subject: 'project', predicate: 'uses-tool',
    });
    expect(storageState.memories.size).toBe(2);
  });

  it('does NOT merge when subject is omitted (dedup requires both subject AND predicate)', async () => {
    await memoryManager.add({ type: 'fact', content: '随手记 1', scope: 'global' });
    await memoryManager.add({ type: 'fact', content: '随手记 2', scope: 'global' });
    expect(storageState.memories.size).toBe(2);
  });

  it('rejects nothing — content="" still inserts (manager has no length check; tools have one)', async () => {
    const result = await memoryManager.add({ type: 'fact', content: '', scope: 'global' });
    expect(result.content).toBe('');
  });
});

describe('memoryManager.add — scope owner resolution', () => {
  it('uses provided scopeOwner verbatim', async () => {
    const result = await memoryManager.add({
      type: 'fact', content: 'x', scope: 'agent', scopeOwner: 'alice',
    });
    expect(result.scopeOwner).toBe('alice');
  });

  it('falls back to scopeContext.agentId when scope=agent and scopeOwner omitted', async () => {
    memoryManager.setScopeContext({ agentId: 'bob', sessionId: null });
    const result = await memoryManager.add({ type: 'fact', content: 'x', scope: 'agent' });
    expect(result.scopeOwner).toBe('bob');
  });

  it('falls back to scopeContext.sessionId when scope=session', async () => {
    memoryManager.setScopeContext({ agentId: null, sessionId: 'sess-X' });
    const result = await memoryManager.add({ type: 'fact', content: 'x', scope: 'session' });
    expect(result.scopeOwner).toBe('sess-X');
  });

  it('keeps scopeOwner null for global scope', async () => {
    const result = await memoryManager.add({ type: 'fact', content: 'x', scope: 'global' });
    expect(result.scopeOwner).toBeNull();
  });
});

// ── retrieval ──────────────────────────────────────────────────────────────

describe('memoryManager.listVisible', () => {
  it('unions GLOBAL + AGENT(ctx.agentId) + SESSION(ctx.sessionId) when scope context is set', async () => {
    storageState.memories.set('g1', makeMemory({ id: 'g1', scope: 'global', scopeOwner: null }));
    storageState.memories.set('a1', makeMemory({ id: 'a1', scope: 'agent', scopeOwner: 'alice' }));
    storageState.memories.set('a2', makeMemory({ id: 'a2', scope: 'agent', scopeOwner: 'bob' }));
    storageState.memories.set('s1', makeMemory({ id: 's1', scope: 'session', scopeOwner: 'sess-1' }));
    memoryManager.setScopeContext({ agentId: 'alice', sessionId: 'sess-1' });
    const visible = await memoryManager.listVisible();
    expect(visible.map((m) => m.id).sort()).toEqual(['a1', 'g1', 's1']);
  });

  it('only returns GLOBAL when no scope context is set', async () => {
    storageState.memories.set('g1', makeMemory({ id: 'g1', scope: 'global', scopeOwner: null }));
    storageState.memories.set('a1', makeMemory({ id: 'a1', scope: 'agent', scopeOwner: 'alice' }));
    const visible = await memoryManager.listVisible();
    expect(visible.map((m) => m.id)).toEqual(['g1']);
  });

  it('accepts an explicit override without mutating the singleton', async () => {
    storageState.memories.set('a-bob', makeMemory({ id: 'a-bob', scope: 'agent', scopeOwner: 'bob' }));
    memoryManager.setScopeContext({ agentId: 'alice', sessionId: null });
    const visible = await memoryManager.listVisible({ agentId: 'bob', sessionId: null });
    expect(visible.map((m) => m.id)).toEqual(['a-bob']);
    // singleton scope context untouched
    expect(memoryManager.getScopeContext().agentId).toBe('alice');
  });
});

describe('memoryManager.stats', () => {
  it('zeroes all known types and increments only the present ones', async () => {
    storageState.memories.set('1', makeMemory({ id: '1', type: 'fact', priority: 'long_term' }));
    storageState.memories.set('2', makeMemory({ id: '2', type: 'fact', priority: 'short_term' }));
    storageState.memories.set('3', makeMemory({ id: '3', type: 'preference', priority: 'short_term' }));
    const stats = await memoryManager.stats();
    expect(stats.totalMemories).toBe(3);
    expect(stats.byType.fact).toBe(2);
    expect(stats.byType.preference).toBe(1);
    expect(stats.byType.org).toBe(0); // present in the seed even with no rows
    expect(stats.byPriority.long_term).toBe(1);
    expect(stats.byPriority.short_term).toBe(2);
  });
});

// ── lifecycle ──────────────────────────────────────────────────────────────

describe('memoryManager.init — idempotency', () => {
  it('is safe to call multiple times concurrently', async () => {
    // Reset the initialized flag for this test only via internal API — the
    // manager's init() is a one-shot, so the cheapest check is to verify
    // listAll (which calls init) works back-to-back without errors.
    const [a, b, c] = await Promise.all([
      memoryManager.listAll(),
      memoryManager.listAll(),
      memoryManager.listAll(),
    ]);
    expect(a).toBeInstanceOf(Array);
    expect(b).toBeInstanceOf(Array);
    expect(c).toBeInstanceOf(Array);
  });

  it('is initialized after first call', async () => {
    await memoryManager.listAll();
    expect(memoryManager.isInitialized()).toBe(true);
  });
});

// ── delete cascades ────────────────────────────────────────────────────────

describe('memoryManager.delete', () => {
  it('deletes the memory and its KB links', async () => {
    storageState.memories.set('mem-x', makeMemory({ id: 'mem-x' }) as SemanticMemory);
    await memoryManager.delete('mem-x');
    expect(storageState.memories.has('mem-x')).toBe(false);
    expect(mockStorage.deleteKbLinksForMemory).toHaveBeenCalledWith('mem-x');
  });
});
