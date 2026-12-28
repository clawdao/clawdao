/**
 * services/memory/__tests__/migration.test.ts — Layer 2.
 *
 * Locks the migration's idempotency guarantee + the new "only flag on full
 * success" rule (review fix #7). Most-important property: running twice does
 * NOT double-write or trigger a re-import on the second boot.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── hoisted mocks ──────────────────────────────────────────────────────────

const { mockInvoke, localStoreData, mockMemoryStorage } = vi.hoisted(() => {
  const localStoreData = new Map<string, unknown>();
  const mockInvoke = vi.fn(async (cmd: string) => {
    if (cmd === 'db_list_all_memories') return [];
    return undefined;
  });
  const mockMemoryStorage = {
    upsert: vi.fn(async () => {}),
    upsertEpisode: vi.fn(async () => {}),
    upsertScratchpad: vi.fn(async () => {}),
  };
  return { mockInvoke, localStoreData, mockMemoryStorage };
});

vi.mock('../../tauri', () => ({ invoke: (...args: unknown[]) => mockInvoke(...args) }));
vi.mock('../../store', () => ({
  localStore: {
    getItem: vi.fn(async (k: string) => localStoreData.get(k) ?? null),
    setItem: vi.fn(async (k: string, v: unknown) => { localStoreData.set(k, v); }),
  },
}));
vi.mock('../storage', () => ({ memoryStorage: mockMemoryStorage }));

import { runMemoryMigration } from '../migration';

beforeEach(() => {
  localStoreData.clear();
  mockInvoke.mockClear();
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'db_list_all_memories') return [];
    return undefined;
  });
  for (const fn of Object.values(mockMemoryStorage)) {
    if (typeof fn === 'function' && 'mockClear' in fn) (fn as ReturnType<typeof vi.fn>).mockClear();
  }
});

describe('runMemoryMigration — idempotency', () => {
  it('is a no-op when the done flag is already true', async () => {
    localStoreData.set('memory_v2_migration_done', true);
    const report = await runMemoryMigration();
    expect(report.alreadyDone).toBe(true);
    expect(mockMemoryStorage.upsert).not.toHaveBeenCalled();
  });

  it('processes Tauri Store + legacy SQLite sources on first run', async () => {
    localStoreData.set('semantic_memories', [
      { id: 'sm-1', type: 'fact', content: 'A', scope: 'global', tags: [], priority: 'short_term', confidence: 0.7, importanceScore: 0.5, accessCount: 0 },
    ]);
    localStoreData.set('episodes', [
      { id: 'ep-1', sessionId: 's', summary: 'x', goal: '', outcome: 'success', startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:00.000Z', actionNodes: [], toolsUsed: [], entities: [], tags: [], importanceScore: 0.5, accessCount: 0 },
    ]);
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'db_list_all_memories') {
        return [{ id: 'sql-1', content: 'B', embedding_json: null, metadata_json: JSON.stringify({ type: 'fact' }), created_at: '2026-01-01T00:00:00.000Z' }];
      }
      return undefined;
    });
    const report = await runMemoryMigration();
    expect(report.alreadyDone).toBe(false);
    expect(report.storeMemories).toBe(1);
    expect(report.storeEpisodes).toBe(1);
    expect(report.sqliteMemories).toBe(1);
    expect(localStoreData.get('memory_v2_migration_done')).toBe(true);
  });

  it('drops legacy SQLite memories whose metadata.type is unmappable (e.g. conversation)', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'db_list_all_memories') {
        return [
          { id: '1', content: 'conv', embedding_json: null, metadata_json: JSON.stringify({ type: 'conversation' }), created_at: '2026-01-01T00:00:00.000Z' },
          { id: '2', content: 'fact', embedding_json: null, metadata_json: JSON.stringify({ type: 'fact' }), created_at: '2026-01-01T00:00:00.000Z' },
        ];
      }
      return undefined;
    });
    const report = await runMemoryMigration();
    // Skipped is incremented for the conversation row in the SQLite branch.
    expect(report.sqliteMemories).toBe(1); // only the 'fact' was upserted
    expect(report.skipped).toBeGreaterThanOrEqual(1);
  });
});

describe('runMemoryMigration — review fix #7: flag only on full success', () => {
  it('does NOT set the done flag when any error is recorded', async () => {
    // Force the legacy SQLite query to throw.
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'db_list_all_memories') throw new Error('DB unreachable');
      return undefined;
    });
    const report = await runMemoryMigration();
    expect(report.errors.length).toBeGreaterThan(0);
    // Flag stays unset → next boot retries.
    expect(localStoreData.get('memory_v2_migration_done')).toBeUndefined();
  });

  it('does NOT set the done flag when any record was skipped', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'db_list_all_memories') {
        // One row that maps to a skip (type=conversation).
        return [{ id: '1', content: 'c', embedding_json: null, metadata_json: JSON.stringify({ type: 'conversation' }), created_at: '2026-01-01T00:00:00.000Z' }];
      }
      return undefined;
    });
    const report = await runMemoryMigration();
    expect(report.skipped).toBeGreaterThan(0);
    expect(localStoreData.get('memory_v2_migration_done')).toBeUndefined();
  });

  it('force:true overrides the partial-failure gate', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'db_list_all_memories') throw new Error('DB unreachable');
      return undefined;
    });
    const report = await runMemoryMigration({ force: true });
    expect(report.errors.length).toBeGreaterThan(0);
    // With force=true, flag is set despite the error.
    expect(localStoreData.get('memory_v2_migration_done')).toBe(true);
  });

  it('sets the done flag when run is clean (no errors, no skips)', async () => {
    // No legacy data anywhere → clean run.
    const report = await runMemoryMigration();
    expect(report.errors.length).toBe(0);
    expect(report.skipped).toBe(0);
    expect(localStoreData.get('memory_v2_migration_done')).toBe(true);
  });
});
