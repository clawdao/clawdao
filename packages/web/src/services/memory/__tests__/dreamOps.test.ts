/**
 * services/memory/__tests__/dreamOps.test.ts — v1.0.28 Dreaming U1.
 *
 * Covers the plan's U1 test scenarios:
 *   - dreamOps wrappers hit the right Tauri commands with the right payload
 *   - queryHash normalization (case/whitespace-insensitive dedup key)
 *   - unifiedRetrieve integration: access_count 与 recall_events 双写一致
 *   - 空结果集不写事件；recall 写入失败不影响检索返回（fire-and-forget）
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── dreamOps wrapper tests (mock the Tauri invoke layer) ───────────────────

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../../tauri', () => ({ invoke: mockInvoke }));

import { dreamOps } from '../storage/dreamOps';
import { queryHash, normalizeQuery } from '../utils/hash';
import type { DreamRunRecord } from '../storage/wire';

function makeRun(overrides: Partial<DreamRunRecord> = {}): DreamRunRecord {
  return {
    id: 'dream-1',
    started_at: '2026-08-28T03:00:00.000Z',
    finished_at: null,
    phase: 'light',
    status: 'running',
    signals_json: '{}',
    preimage_json: null,
    error: null,
    ...overrides,
  };
}

describe('dreamOps — Tauri command wrappers', () => {
  beforeEach(() => mockInvoke.mockReset());

  it('recordRecallEvent posts memory_id/query_hash/score/source and returns row id', async () => {
    mockInvoke.mockResolvedValue(42);
    const id = await dreamOps.recordRecallEvent({
      memoryId: 'mem-1',
      queryHash: 'deadbeef',
      queryText: '项目用什么构建',
      score: 0.83,
      source: 'session',
      now: '2026-08-28T10:00:00.000Z',
    });
    expect(id).toBe(42);
    expect(mockInvoke).toHaveBeenCalledWith('dream_insert_recall_event', {
      memoryId: 'mem-1',
      queryHash: 'deadbeef',
      queryText: '项目用什么构建',
      score: 0.83,
      source: 'session',
      now: '2026-08-28T10:00:00.000Z',
    });
  });

  it('recordRecallEvent truncates queryText to the audit cap', async () => {
    mockInvoke.mockResolvedValue(1);
    await dreamOps.recordRecallEvent({
      memoryId: 'm', queryHash: 'h', queryText: 'x'.repeat(1000), score: 0, source: 'pi',
    });
    const args = mockInvoke.mock.calls[0][1] as { queryText: string };
    expect(args.queryText.length).toBe(500);
  });

  it('recallStats passes the window through (null = full history)', async () => {
    mockInvoke.mockResolvedValue([]);
    await dreamOps.recallStats('2026-08-27T03:00:00.000Z');
    expect(mockInvoke).toHaveBeenCalledWith('dream_recall_stats', {
      since: '2026-08-27T03:00:00.000Z',
    });
    await dreamOps.recallStats();
    expect(mockInvoke).toHaveBeenLastCalledWith('dream_recall_stats', { since: null });
  });

  it('dream run insert/update/latest hit their commands', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await dreamOps.insertDreamRun(makeRun());
    expect(mockInvoke).toHaveBeenCalledWith('dream_run_insert', { run: makeRun() });
    await dreamOps.updateDreamRun(makeRun({ phase: 'rem' }));
    expect(mockInvoke).toHaveBeenCalledWith('dream_run_update', {
      run: makeRun({ phase: 'rem' }),
    });

    mockInvoke.mockResolvedValue(makeRun({ status: 'success' }));
    expect(await dreamOps.latestDreamRun()).toMatchObject({ status: 'success' });
    expect(mockInvoke).toHaveBeenCalledWith('dream_run_latest');

    mockInvoke.mockResolvedValue(null);
    expect(await dreamOps.latestExecutedDreamRun()).toBeNull();
    expect(mockInvoke).toHaveBeenCalledWith('dream_run_latest_executed');
  });
});

describe('queryHash — normalization for diversity stats', () => {
  it('same query modulo case/whitespace produces the same hash', () => {
    expect(queryHash('  项目 用什么构建 ')).toBe(queryHash('项目 用什么构建'));
    expect(queryHash('Hello World')).toBe(queryHash('hello  world'));
  });

  it('different queries produce different hashes', () => {
    expect(queryHash('项目用什么构建')).not.toBe(queryHash('今天天气怎么样'));
  });

  it('normalizeQuery trims, lowercases, and collapses whitespace', () => {
    expect(normalizeQuery('  A  B\tC\n')).toBe('a b c');
  });
});

// ── unifiedRetrieve integration: access_count 与 recall_events 双写 ────────

const {
  ftsRows,
  mockMemoryStorage,
  mockMemoryManager,
  mockRetrieveDefault,
} = vi.hoisted(() => {
  const ftsRows: Array<Record<string, unknown>> = [];
  return {
    ftsRows,
    mockMemoryStorage: {
      ftsSearch: vi.fn(async () => ftsRows),
      listByScope: vi.fn(async () => []),
      incrementAccess: vi.fn(async () => {}),
      recordRecallEvent: vi.fn(async (_event: import('../storage/dreamOps').NewRecallEvent) => 1),
      listAllEpisodes: vi.fn(async () => []),
    },
    mockMemoryManager: {
      init: vi.fn(async () => {}),
      listVisible: vi.fn(async () => []),
    },
    mockRetrieveDefault: vi.fn(async () => []),
  };
});

vi.mock('../storage', () => ({ memoryStorage: mockMemoryStorage }));
vi.mock('../manager', () => ({ memoryManager: mockMemoryManager }));
vi.mock('../../knowledgeBase/retriever', () => ({ retrieveDefault: mockRetrieveDefault }));

import { unifiedRetrieve } from '../retrieval';
import { makeMemory } from './fixtures/memories';

/** bumpAccessAsync is fire-and-forget — flush the microtask queue.
 *  Each awaited async mock costs ~3 ticks, so 3 memories × 2 writes need
 *  ~20 ticks; 25 gives headroom. */
async function flushFireAndForget(): Promise<void> {
  for (let i = 0; i < 25; i++) await Promise.resolve();
}

describe('unifiedRetrieve — recall event telemetry (U1)', () => {
  beforeEach(() => {
    ftsRows.length = 0;
    mockMemoryStorage.incrementAccess.mockClear();
    mockMemoryStorage.recordRecallEvent.mockClear();
  });

  it('happy path: 3 recalled memories → 3 events, same query_hash, score/source correct', async () => {
    ftsRows.push(
      makeMemory({ id: 'm1', content: 'react 构建' }),
      makeMemory({ id: 'm2', content: 'react 测试' }),
      makeMemory({ id: 'm3', content: 'react 部署' }),
    );
    await unifiedRetrieve('react', {
      agentId: null, sessionId: null, knowledgeBaseIds: [], source: 'session',
    });
    await flushFireAndForget();

    expect(mockMemoryStorage.recordRecallEvent).toHaveBeenCalledTimes(3);
    const calls = mockMemoryStorage.recordRecallEvent.mock.calls.map((c) => c[0]);
    const hashes = new Set(calls.map((c) => c.queryHash));
    expect(hashes.size).toBe(1); // 同一 query → 同一 query_hash
    for (const c of calls) {
      expect(c.source).toBe('session');
      expect(c.queryText).toBe('react');
      expect(typeof c.score).toBe('number');
    }
    // 双写一致：每条被召回的记忆同时 bump access_count
    expect(mockMemoryStorage.incrementAccess).toHaveBeenCalledTimes(3);
    expect(calls.map((c) => c.memoryId).sort()).toEqual(['m1', 'm2', 'm3']);
  });

  it('missing source label falls back to unknown', async () => {
    ftsRows.push(makeMemory({ id: 'm1', content: 'react' }));
    await unifiedRetrieve('react', { agentId: null, sessionId: null, knowledgeBaseIds: [] });
    await flushFireAndForget();
    expect(mockMemoryStorage.recordRecallEvent.mock.calls[0][0].source).toBe('unknown');
  });

  it('empty result set writes no events', async () => {
    await unifiedRetrieve('nothing-matches', {
      agentId: null, sessionId: null, knowledgeBaseIds: [],
    });
    await flushFireAndForget();
    expect(mockMemoryStorage.recordRecallEvent).not.toHaveBeenCalled();
    expect(mockMemoryStorage.incrementAccess).not.toHaveBeenCalled();
  });

  it('recall event write failure is silent — retrieval result still returns', async () => {
    ftsRows.push(makeMemory({ id: 'm1', content: 'react' }));
    mockMemoryStorage.recordRecallEvent.mockRejectedValueOnce(new Error('database is locked'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const r = await unifiedRetrieve('react', {
      agentId: null, sessionId: null, knowledgeBaseIds: [],
    });
    await flushFireAndForget();

    expect(r.memories.length).toBe(1); // 主链路结果不受埋点失败影响
    expect(mockMemoryStorage.incrementAccess).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
