/**
 * services/memory/__tests__/storage-scratchpad.test.ts — Layer 1.
 *
 * Locks the scratchpad_v2 Tauri shape, especially the GLOBAL sentinel
 * handling that bridges TS-side null ↔ wire-side `__global__`. This is
 * the most footgun-prone storage facet (review fix #18).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockInvoke = vi.fn();
vi.mock('../../tauri', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

import { memoryStorage } from '../storage';
import { sampleScratchpad, sampleScratchpadRecord } from './fixtures/memories';
import { GLOBAL_SCOPE_OWNER_SENTINEL } from '../storage/converters';

beforeEach(() => mockInvoke.mockReset());

describe('memoryStorage.upsertScratchpad — GLOBAL sentinel', () => {
  it('writes scope_owner=__global__ for global scratchpad', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await memoryStorage.upsertScratchpad(sampleScratchpad);
    expect(mockInvoke).toHaveBeenCalledWith(
      'scratchpad_upsert',
      { scratchpad: expect.objectContaining({ scope: 'global', scope_owner: GLOBAL_SCOPE_OWNER_SENTINEL }) },
    );
  });

  it('preserves agent scope_owner unchanged', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await memoryStorage.upsertScratchpad({ ...sampleScratchpad, scope: 'agent', scopeOwner: 'alice' });
    expect(mockInvoke).toHaveBeenCalledWith(
      'scratchpad_upsert',
      { scratchpad: expect.objectContaining({ scope: 'agent', scope_owner: 'alice' }) },
    );
  });
});

describe('memoryStorage.getScratchpad — GLOBAL sentinel', () => {
  it('queries with scope_owner=__global__ when scope=global, regardless of caller arg', async () => {
    mockInvoke.mockResolvedValue(null);
    await memoryStorage.getScratchpad('global', null);
    expect(mockInvoke).toHaveBeenCalledWith('scratchpad_get', {
      scope: 'global',
      scopeOwner: GLOBAL_SCOPE_OWNER_SENTINEL,
    });
  });

  it('also rewrites a stray null arg to sentinel when scope=global', async () => {
    mockInvoke.mockResolvedValue(null);
    await memoryStorage.getScratchpad('global', null);
    const args = mockInvoke.mock.calls[0][1] as { scopeOwner: string };
    expect(args.scopeOwner).toBe(GLOBAL_SCOPE_OWNER_SENTINEL);
  });

  it('passes through scopeOwner unchanged for agent scope', async () => {
    mockInvoke.mockResolvedValue(null);
    await memoryStorage.getScratchpad('agent', 'alice');
    expect(mockInvoke).toHaveBeenCalledWith('scratchpad_get', {
      scope: 'agent',
      scopeOwner: 'alice',
    });
  });

  it('returns null when Tauri returns null', async () => {
    mockInvoke.mockResolvedValue(null);
    expect(await memoryStorage.getScratchpad('global', null)).toBeNull();
  });

  it('maps wire scope_owner sentinel back to null in domain', async () => {
    mockInvoke.mockResolvedValue(sampleScratchpadRecord);
    const result = await memoryStorage.getScratchpad('global', null);
    expect(result?.scopeOwner).toBeNull();
  });
});
