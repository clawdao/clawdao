/**
 * services/memory/__tests__/consolidator-consolidate.test.ts — Layer 2.
 *
 * Locks runDailyConsolidation: evict expired → ask skill → apply
 * deletions/merges → stage promotions. Mocks scriptRunner + manager +
 * storage. evictExpired has its own test in retention.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockManager, mockStorage, mockScriptRunner, mockRetention } = vi.hoisted(() => ({
  mockManager: {
    init: vi.fn(async () => {}),
    get: vi.fn(async () => null),
    update: vi.fn(async (id: string, patch: Record<string, unknown>) => ({ id, ...patch })),
    delete: vi.fn(async (id: string) => id),
  },
  mockStorage: {
    deleteExpired: vi.fn(async () => 0),
    listAll: vi.fn(async () => []),
  },
  mockScriptRunner: { run: vi.fn() },
  mockRetention: { evictExpired: vi.fn(async () => ({ deletedTotal: 0, errors: [] })) },
}));

vi.mock('../manager', () => ({ memoryManager: mockManager }));
vi.mock('../storage', () => ({ memoryStorage: mockStorage }));
vi.mock('../../scriptRunner', () => ({ scriptRunner: mockScriptRunner }));
vi.mock('../retention', () => mockRetention);

import { runDailyConsolidation, getPendingPromotions, clearPendingPromotions } from '../consolidator';
import { makeMemory } from './fixtures/memories';

beforeEach(() => {
  for (const m of [mockManager, mockStorage, mockScriptRunner]) {
    for (const fn of Object.values(m)) {
      if (typeof fn === 'function' && 'mockClear' in fn) (fn as ReturnType<typeof vi.fn>).mockClear();
    }
  }
  mockRetention.evictExpired.mockClear();
  mockRetention.evictExpired.mockResolvedValue({ deletedTotal: 0, errors: [] });
  mockScriptRunner.run.mockReset();
  clearPendingPromotions();
});

describe('runDailyConsolidation — empty input', () => {
  it('returns a clean report when there are no memories', async () => {
    mockStorage.listAll.mockResolvedValue([]);
    const report = await runDailyConsolidation();
    expect(report.totalMemories).toBe(0);
    expect(report.notes).toContain('no');
    expect(mockScriptRunner.run).not.toHaveBeenCalled();
  });
});

describe('runDailyConsolidation — eviction pass', () => {
  it('runs evictExpired first and reports the count', async () => {
    mockRetention.evictExpired.mockResolvedValue({ deletedTotal: 5, errors: [] });
    mockStorage.listAll.mockResolvedValue([]);
    const report = await runDailyConsolidation();
    expect(report.expiredEvicted).toBe(5);
    expect(mockScriptRunner.run).not.toHaveBeenCalled();
  });

  it('surfaces eviction errors instead of failing the run', async () => {
    mockRetention.evictExpired.mockResolvedValue({ deletedTotal: 0, errors: ['SQLite busy'] });
    mockStorage.listAll.mockResolvedValue([]);
    const report = await runDailyConsolidation();
    expect(report.errors).toContain('SQLite busy');
  });
});

describe('runDailyConsolidation — skill payload', () => {
  it('ships the full memory list + model to the daily-consolidate skill', async () => {
    mockStorage.listAll.mockResolvedValue([
      makeMemory({ id: 'm1', subject: 'project', predicate: 'uses-tool' }),
      makeMemory({ id: 'm2', subject: 'user', predicate: 'name' }),
    ]);
    mockScriptRunner.run.mockResolvedValue({ success: true, data: { deletions: [], merges: [], promotions: [] }, durationMs: 1 });
    await runDailyConsolidation({ model: 'claude-haiku-4-5-20251001' });
    expect(mockScriptRunner.run).toHaveBeenCalledTimes(1);
    const [name, payload] = mockScriptRunner.run.mock.calls[0];
    expect(name).toBe('daily-consolidate');
    expect(payload.model).toBe('claude-haiku-4-5-20251001');
    expect(payload.memories).toHaveLength(2);
    expect(payload.memories[0].id).toBe('m1');
  });

  it('forwards baseUrl + api for local/custom providers (ollama regression)', async () => {
    mockStorage.listAll.mockResolvedValue([makeMemory({ id: 'm1' })]);
    mockScriptRunner.run.mockResolvedValue({ success: true, data: {}, durationMs: 1 });
    await runDailyConsolidation({
      provider: 'ollama (local)',
      model: 'qwen2.5',
      baseUrl: 'http://127.0.0.1:11434/v1',
      api: 'openai-completions',
    });
    const [, payload] = mockScriptRunner.run.mock.calls[0];
    expect(payload.provider).toBe('ollama (local)');
    expect(payload.baseUrl).toBe('http://127.0.0.1:11434/v1');
    expect(payload.api).toBe('openai-completions');
  });
});

describe('runDailyConsolidation — apply deletions + merges', () => {
  it('applies deletions returned by the skill', async () => {
    mockStorage.listAll.mockResolvedValue([makeMemory({ id: 'm1' }), makeMemory({ id: 'm2' })]);
    mockScriptRunner.run.mockResolvedValue({
      success: true, durationMs: 1,
      data: { deletions: ['m1'], merges: [], promotions: [] },
    });
    const report = await runDailyConsolidation();
    expect(mockManager.delete).toHaveBeenCalledWith('m1');
    expect(report.deletions).toBe(1);
  });

  it('applies a merge: updates the winner with merged content + supersedes losers', async () => {
    mockStorage.listAll.mockResolvedValue([
      makeMemory({ id: 'win', tags: ['a'], importanceScore: 0.5, confidence: 0.6 }),
      makeMemory({ id: 'loser-1', content: 'old1' }),
      makeMemory({ id: 'loser-2', content: 'old2' }),
    ]);
    mockScriptRunner.run.mockResolvedValue({
      success: true, durationMs: 1,
      data: {
        deletions: [],
        merges: [{
          winnerId: 'win',
          loserIds: ['loser-1', 'loser-2'],
          mergedContent: 'merged',
          mergedTags: ['a', 'b'],
          mergedConfidence: 0.9,
          mergedImportanceScore: 0.7,
        }],
        promotions: [],
      },
    });
    const report = await runDailyConsolidation();
    expect(mockManager.update).toHaveBeenCalledWith('win', expect.objectContaining({
      content: 'merged',
      tags: ['a', 'b'],
      confidence: 0.9,
      importanceScore: 0.7,
    }));
    expect(mockManager.update).toHaveBeenCalledWith('loser-1', expect.objectContaining({ supersededBy: 'win' }));
    expect(mockManager.update).toHaveBeenCalledWith('loser-2', expect.objectContaining({ supersededBy: 'win' }));
    expect(report.merges).toBe(1);
  });

  it('skips a merge when the winnerId is not in the current list (stale proposal)', async () => {
    mockStorage.listAll.mockResolvedValue([makeMemory({ id: 'm1' })]);
    mockScriptRunner.run.mockResolvedValue({
      success: true, durationMs: 1,
      data: {
        deletions: [],
        merges: [{ winnerId: 'gone', loserIds: [], mergedContent: 'x' }],
        promotions: [],
      },
    });
    const report = await runDailyConsolidation();
    expect(report.merges).toBe(0);
    expect(mockManager.update).not.toHaveBeenCalled();
  });

  it('does NOT mark a winner as its own loser', async () => {
    mockStorage.listAll.mockResolvedValue([makeMemory({ id: 'win' })]);
    mockScriptRunner.run.mockResolvedValue({
      success: true, durationMs: 1,
      data: {
        deletions: [],
        merges: [{ winnerId: 'win', loserIds: ['win'], mergedContent: 'x' }],
        promotions: [],
      },
    });
    await runDailyConsolidation();
    // The winner got the content update once, but NOT a supersededBy update
    const winCall = (mockManager.update as ReturnType<typeof vi.fn>).mock.calls.find((c) => c[0] === 'win' && c[1].supersededBy);
    expect(winCall).toBeUndefined();
  });
});

describe('runDailyConsolidation — promotion staging', () => {
  it('stages promotion proposals on the shared queue (visible via getPendingPromotions)', async () => {
    mockStorage.listAll.mockResolvedValue([makeMemory({ id: 'm1' })]);
    mockScriptRunner.run.mockResolvedValue({
      success: true, durationMs: 1,
      data: {
        deletions: [],
        merges: [],
        promotions: [
          { memoryId: 'm1', kbTitle: 'Title', kbSummary: 'Summary' },
        ],
      },
    });
    const report = await runDailyConsolidation();
    expect(report.promotionsFound).toBe(1);
    const pending = getPendingPromotions();
    expect(pending).toHaveLength(1);
    expect(pending[0].memoryId).toBe('m1');
  });
});

describe('runDailyConsolidation — dryRun', () => {
  it('does NOT apply any write when dryRun=true', async () => {
    mockStorage.listAll.mockResolvedValue([makeMemory({ id: 'm1' })]);
    mockScriptRunner.run.mockResolvedValue({
      success: true, durationMs: 1,
      data: { deletions: ['m1'], merges: [], promotions: [] },
    });
    const report = await runDailyConsolidation({ dryRun: true });
    expect(report.deletions).toBe(1); // count reported
    expect(mockManager.delete).not.toHaveBeenCalled(); // but nothing written
  });
});

describe('runDailyConsolidation — failure', () => {
  it('captures skill failures into the report instead of throwing', async () => {
    mockStorage.listAll.mockResolvedValue([makeMemory({ id: 'm1' })]);
    mockScriptRunner.run.mockResolvedValue({ success: false, error: 'gateway offline', durationMs: 0 });
    const report = await runDailyConsolidation();
    expect(report.errors.length).toBeGreaterThan(0);
    expect(report.deletions).toBe(0);
    expect(mockManager.delete).not.toHaveBeenCalled();
  });
});
