/**
 * services/memory/__tests__/retention.test.ts — Layer 2.
 *
 * computeExpiresAt per priority, evictExpired pass-through, promotePriority.
 * computeExpiresAt is a pure function — no mocks needed.
 * evictExpired / promotePriority go through memoryStorage.deleteExpired +
 * memoryManager.update.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockStorage } = vi.hoisted(() => ({
  mockStorage: {
    deleteExpired: vi.fn(async () => 0),
    upsert: vi.fn(async () => {}),
  },
}));

vi.mock('../storage', () => ({ memoryStorage: mockStorage }));

import {
  computeExpiresAt,
  evictExpired,
  promotePriority,
} from '../retention';
import { makeMemory } from './fixtures/memories';

beforeEach(() => {
  mockStorage.deleteExpired.mockClear();
  mockStorage.upsert.mockClear();
});

describe('computeExpiresAt — per-priority TTL', () => {
  const T0 = '2026-06-13T00:00:00.000Z';

  it('transient → now + 1 day', () => {
    const r = computeExpiresAt('transient', T0);
    expect(r).toBe('2026-06-14T00:00:00.000Z');
  });

  it('short_term → now + 3 days', () => {
    const r = computeExpiresAt('short_term', T0);
    expect(r).toBe('2026-06-16T00:00:00.000Z');
  });

  it('long_term → now + 30 days', () => {
    const r = computeExpiresAt('long_term', T0);
    expect(r).toBe('2026-07-13T00:00:00.000Z');
  });

  it('permanent → null (never expires)', () => {
    expect(computeExpiresAt('permanent', T0)).toBeNull();
  });

  it('returns null for an unparseable now', () => {
    expect(computeExpiresAt('transient', 'not-a-date')).toBeNull();
  });
});

describe('evictExpired — pass-through + error capture', () => {
  it('returns the count returned by storage.deleteExpired', async () => {
    mockStorage.deleteExpired.mockResolvedValue(7);
    const r = await evictExpired('2026-06-13T00:00:00.000Z');
    expect(r.deletedTotal).toBe(7);
    expect(mockStorage.deleteExpired).toHaveBeenCalledWith('2026-06-13T00:00:00.000Z');
  });

  it('captures errors instead of throwing', async () => {
    mockStorage.deleteExpired.mockRejectedValue(new Error('SQLite busy'));
    const r = await evictExpired();
    expect(r.deletedTotal).toBe(0);
    expect(r.errors).toContain('SQLite busy');
  });

  it('defaults `now` to a fresh ISO when omitted', async () => {
    mockStorage.deleteExpired.mockResolvedValue(0);
    await evictExpired();
    const arg = mockStorage.deleteExpired.mock.calls[0][0] as string;
    expect(typeof arg).toBe('string');
    expect(Date.parse(arg)).not.toBeNaN();
  });
});

describe('promotePriority', () => {
  it('returns a memory with the new priority and a recomputed expiresAt', async () => {
    const m = makeMemory({
      id: 'mem-x',
      priority: 'short_term',
      createdAt: '2026-06-01T00:00:00.000Z',
      expiresAt: '2026-06-04T00:00:00.000Z',
    });
    const result = await promotePriority(m, 'permanent');
    expect(result.priority).toBe('permanent');
    expect(result.expiresAt).toBeNull();
    expect(result.id).toBe('mem-x');
    // upsert was called with the patched memory
    expect(mockStorage.upsert).toHaveBeenCalledTimes(1);
    const upserted = (mockStorage.upsert as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(upserted.priority).toBe('permanent');
    expect(upserted.expiresAt).toBeNull();
  });

  it('bump priority from short_term → long_term re-extends expiresAt by 30 days', async () => {
    const m = makeMemory({ id: 'mem-y', priority: 'short_term', createdAt: '2026-06-01T00:00:00.000Z' });
    const result = await promotePriority(m, 'long_term');
    // from 2026-06-01 + 30d = 2026-07-01
    expect(result.expiresAt).toBe('2026-07-01T00:00:00.000Z');
  });
});
