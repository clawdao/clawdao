/**
 * services/memory/__tests__/storage-kblink.test.ts — Layer 1.
 *
 * Locks the memory_kb_links wire shape + the batched listForMemories
 * contract (review fix #12) that swapped the MemoryTab N+1 loop with a
 * single IPC call.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockInvoke = vi.fn();
vi.mock('../../tauri', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

import { memoryStorage } from '../storage';
import { sampleKbLink, sampleKbLinkRecord } from './fixtures/memories';

beforeEach(() => mockInvoke.mockReset());

describe('memoryStorage.upsertKbLink', () => {
  it('passes a snake_case record to mklink_upsert', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await memoryStorage.upsertKbLink(sampleKbLink);
    expect(mockInvoke).toHaveBeenCalledWith(
      'mklink_upsert',
      { link: expect.objectContaining({ memory_id: 'mem-001', kb_id: 'kb-tech-stack' }) },
    );
  });
});

describe('memoryStorage.listKbLinksForMemory', () => {
  it('returns mapped domain links', async () => {
    mockInvoke.mockResolvedValue([sampleKbLinkRecord]);
    const links = await memoryStorage.listKbLinksForMemory('mem-001');
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ memoryId: 'mem-001', kbId: 'kb-tech-stack', relationship: 'reference' });
  });
});

describe('memoryStorage.listKbLinksForMemories — batched', () => {
  it('short-circuits empty input without invoking', async () => {
    expect(await memoryStorage.listKbLinksForMemories([])).toEqual({});
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('passes the id array to mklink_list_for_memories', async () => {
    mockInvoke.mockResolvedValue([]);
    await memoryStorage.listKbLinksForMemories(['a', 'b', 'c']);
    expect(mockInvoke).toHaveBeenCalledWith('mklink_list_for_memories', { memoryIds: ['a', 'b', 'c'] });
  });

  it('groups the flat result by memoryId', async () => {
    const linkA1 = { ...sampleKbLinkRecord, memory_id: 'mem-A', doc_id: 'd1' };
    const linkA2 = { ...sampleKbLinkRecord, memory_id: 'mem-A', doc_id: 'd2' };
    const linkB = { ...sampleKbLinkRecord, memory_id: 'mem-B', doc_id: 'd3' };
    mockInvoke.mockResolvedValue([linkA1, linkA2, linkB]);
    const grouped = await memoryStorage.listKbLinksForMemories(['mem-A', 'mem-B']);
    expect(Object.keys(grouped).sort()).toEqual(['mem-A', 'mem-B']);
    expect(grouped['mem-A']).toHaveLength(2);
    expect(grouped['mem-B']).toHaveLength(1);
  });

  it('handles memories with zero links by omitting the key', async () => {
    mockInvoke.mockResolvedValue([]); // no rows for any of these IDs
    const grouped = await memoryStorage.listKbLinksForMemories(['mem-X', 'mem-Y']);
    expect(grouped).toEqual({});
  });
});

describe('memoryStorage.listKbLinksForKb', () => {
  it('forwards the kbId', async () => {
    mockInvoke.mockResolvedValue([]);
    await memoryStorage.listKbLinksForKb('kb-tech-stack');
    expect(mockInvoke).toHaveBeenCalledWith('mklink_list_for_kb', { kbId: 'kb-tech-stack' });
  });
});

describe('memoryStorage.deleteKbLinksForMemory', () => {
  it('forwards the memoryId', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await memoryStorage.deleteKbLinksForMemory('mem-001');
    expect(mockInvoke).toHaveBeenCalledWith('mklink_delete_for_memory', { memoryId: 'mem-001' });
  });
});
