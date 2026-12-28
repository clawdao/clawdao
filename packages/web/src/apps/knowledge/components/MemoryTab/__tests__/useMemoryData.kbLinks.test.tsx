/**
 * useMemoryData —— KB 链接读取路径守卫。
 *
 * 真机事故：KB 链接 Tab 恒为 0。后端 mklink_* 全通，但读取端用
 * `kbSourceIds.length > 0` 预筛候选记忆，导致「有链接行、镜像字段为空」
 * 的链接永远不可见。这里钉住：所有现存记忆都要参与批量查询。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const { mockManager, mockStorage } = vi.hoisted(() => ({
  mockManager: {
    init: vi.fn(async () => {}),
    listAll: vi.fn(async () => []),
    getScratchpad: vi.fn(async () => null),
    stats: vi.fn(async () => ({
      totalMemories: 0,
      totalEpisodes: 0,
      byType: {},
      byPriority: {},
    })),
  },
  mockStorage: {
    listAllEpisodes: vi.fn(async () => []),
    getScratchpad: vi.fn(async () => null),
    listKbLinksForMemories: vi.fn(async () => ({})),
  },
}));

vi.mock('../../../../../services/memory/manager', () => ({ memoryManager: mockManager }));
vi.mock('../../../../../services/memory/storage', () => ({ memoryStorage: mockStorage }));

import { useMemoryData } from '../useMemoryData';
import { sampleMemory } from '../../../../../services/memory/__tests__/fixtures/memories';
import type { MemoryKBLink } from '../../../../../services/memory/types';

const link: MemoryKBLink = {
  memoryId: 'mem-001',
  kbId: 'kb-1',
  docId: 'react-guide.md',
  chunkIds: [],
  relationship: 'reference',
  summary: 'React 指南',
  lastVerifiedAt: '2026-11-30T00:00:00.000Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  mockManager.listAll.mockResolvedValue([{ ...sampleMemory, kbSourceIds: [] }]);
  mockManager.stats.mockResolvedValue({
    totalMemories: 1,
    totalEpisodes: 0,
    byType: {},
    byPriority: {},
  });
  mockStorage.listKbLinksForMemories.mockResolvedValue({ 'mem-001': [link] });
});

describe('useMemoryData KB 链接读取', () => {
  it('即使记忆的 kbSourceIds 为空，也查询并显示已存在的链接', async () => {
    const { result } = renderHook(() => useMemoryData());
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(mockStorage.listKbLinksForMemories).toHaveBeenCalledWith(['mem-001']);
    expect(result.current.kbLinks).toEqual([link]);
  });
});
