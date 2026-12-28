/**
 * services/memory/__tests__/storage-memory.test.ts — Layer 1.
 *
 * Locks the Tauri command names + parameter shapes for memv2_* operations.
 * If a Rust-side rename or shape change ships, this test breaks loudly
 * instead of silently returning null/empty arrays at runtime.
 *
 * Convention follows apps/desktop/src/services/memory/__tests__/workspace.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockInvoke = vi.fn();
vi.mock('../../tauri', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

import { memoryStorage } from '../storage';
import {
  sampleMemory,
  sampleMemoryRecord,
  makeMemory,
} from './fixtures/memories';

beforeEach(() => {
  mockInvoke.mockReset();
});

describe('memoryStorage.upsert', () => {
  it('calls memv2_upsert with the snake_case wire record', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await memoryStorage.upsert(sampleMemory);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith(
      'memv2_upsert',
      { memory: expect.objectContaining({ id: 'mem-001', mem_type: 'fact' }) },
    );
  });
});

describe('memoryStorage.get', () => {
  it('returns null when Tauri returns null', async () => {
    mockInvoke.mockResolvedValue(null);
    const result = await memoryStorage.get('missing');
    expect(result).toBeNull();
    expect(mockInvoke).toHaveBeenCalledWith('memv2_get', { id: 'missing' });
  });

  it('converts the wire record into a domain memory', async () => {
    mockInvoke.mockResolvedValue(sampleMemoryRecord);
    const result = await memoryStorage.get('mem-001');
    expect(result).toMatchObject({ id: 'mem-001', type: 'fact', scope: 'global' });
  });
});

describe('memoryStorage.listAll', () => {
  it('maps every record to a domain memory', async () => {
    mockInvoke.mockResolvedValue([sampleMemoryRecord, { ...sampleMemoryRecord, id: 'mem-002' }]);
    const result = await memoryStorage.listAll();
    expect(result).toHaveLength(2);
    expect(result[0].id).toBe('mem-001');
    expect(result[1].id).toBe('mem-002');
  });

  it('returns an empty array when Tauri returns an empty array', async () => {
    mockInvoke.mockResolvedValue([]);
    expect(await memoryStorage.listAll()).toEqual([]);
  });
});

describe('memoryStorage.listByScope', () => {
  it('passes scope + scopeOwner through to memv2_list_by_scope', async () => {
    mockInvoke.mockResolvedValue([]);
    await memoryStorage.listByScope('agent', 'alice');
    expect(mockInvoke).toHaveBeenCalledWith('memv2_list_by_scope', {
      scope: 'agent',
      scopeOwner: 'alice',
    });
  });

  it('passes null scopeOwner for global scope', async () => {
    mockInvoke.mockResolvedValue([]);
    await memoryStorage.listByScope('global', null);
    expect(mockInvoke).toHaveBeenCalledWith('memv2_list_by_scope', {
      scope: 'global',
      scopeOwner: null,
    });
  });
});

describe('memoryStorage.findBySubjectPredicate', () => {
  it('passes all four search keys', async () => {
    mockInvoke.mockResolvedValue([]);
    await memoryStorage.findBySubjectPredicate('user', 'likes', 'global', null);
    expect(mockInvoke).toHaveBeenCalledWith('memv2_find_by_subject_predicate', {
      subject: 'user',
      predicate: 'likes',
      scope: 'global',
      scopeOwner: null,
    });
  });
});

describe('memoryStorage.ftsSearch', () => {
  it('short-circuits empty queries without invoking', async () => {
    expect(await memoryStorage.ftsSearch('  ')).toEqual([]);
    expect(await memoryStorage.ftsSearch('')).toEqual([]);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('trims the query and passes it with the limit', async () => {
    mockInvoke.mockResolvedValue([sampleMemoryRecord]);
    const result = await memoryStorage.ftsSearch('  React  ', 5);
    expect(mockInvoke).toHaveBeenCalledWith('memv2_fts_search', {
      query: 'React',
      limit: 5,
    });
    expect(result).toHaveLength(1);
  });

  it('defaults the limit to 20', async () => {
    mockInvoke.mockResolvedValue([]);
    await memoryStorage.ftsSearch('x');
    expect(mockInvoke).toHaveBeenCalledWith('memv2_fts_search', expect.objectContaining({ limit: 20 }));
  });
});

describe('memoryStorage.incrementAccess', () => {
  it('forwards id + now to memv2_increment_access', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await memoryStorage.incrementAccess('mem-001', '2026-06-13T10:00:00.000Z');
    expect(mockInvoke).toHaveBeenCalledWith('memv2_increment_access', {
      id: 'mem-001',
      now: '2026-06-13T10:00:00.000Z',
    });
  });

  it('defaults `now` to a fresh ISO string when omitted', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await memoryStorage.incrementAccess('mem-001');
    const args = mockInvoke.mock.calls[0][1] as { now: string };
    expect(typeof args.now).toBe('string');
    expect(Date.parse(args.now)).not.toBeNaN();
  });
});

describe('memoryStorage.delete / deleteExpired / clearAll', () => {
  it('delete forwards the id', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await memoryStorage.delete('mem-001');
    expect(mockInvoke).toHaveBeenCalledWith('memv2_delete', { id: 'mem-001' });
  });

  it('deleteExpired returns the wire count', async () => {
    mockInvoke.mockResolvedValue(7);
    const n = await memoryStorage.deleteExpired('2026-06-13T10:00:00.000Z');
    expect(n).toBe(7);
    expect(mockInvoke).toHaveBeenCalledWith('memv2_delete_expired', { now: '2026-06-13T10:00:00.000Z' });
  });

  it('clearAll calls memv2_clear_all with no arguments', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await memoryStorage.clearAll();
    expect(mockInvoke).toHaveBeenCalledWith('memv2_clear_all');
  });
});

describe('wire-format round-trip via upsert + get', () => {
  // Sanity: a memory written through upsert and read back via get arrives
  // identical (modulo legacy mirrors). Catches asymmetric to/from drift.
  it('upserts a memory and reads it back identically', async () => {
    const written = makeMemory({ id: 'rt-001', tags: ['a', 'b'] });
    // Simulate the Tauri side by capturing the upsert payload and replaying it.
    let captured: typeof sampleMemoryRecord | null = null;
    mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'memv2_upsert') {
        captured = (args as { memory: typeof sampleMemoryRecord }).memory;
        return undefined;
      }
      if (cmd === 'memv2_get') return captured;
      return undefined;
    });
    await memoryStorage.upsert(written);
    const read = await memoryStorage.get('rt-001');
    expect(read).toMatchObject({
      id: 'rt-001',
      type: 'fact',
      tags: ['a', 'b'],
      scope: 'global',
    });
  });
});
