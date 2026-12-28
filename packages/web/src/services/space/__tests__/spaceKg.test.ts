/**
 * spaceKg.test.ts —— plan 166 W2-2 **持久化图谱在渲染进程的唯一出口**守卫。
 *
 * 它守的是三件事：
 *
 * 1. **返回值必须校验**（React #31 的教训）：形状不对就抛错，让调用方显示错误而不是白屏；
 *    ⭐ `kind` 既不是 `file` 也不是 `memory` ⇒ **抛错**（不悄悄当成 file —— 那会把契约漂移
 *    变成「看起来正常的错数据」）；
 * 2. **参数键逐个显式写出**（`{ maxNodes }`）—— 含展开的调用点会被 sidecar 的
 *    命令参数契约守卫当成 `opaqueSites` 跳过对账，等于不查；
 * 3. **`syncedAt: null` 与 `path: null` 如实透传**（视图靠它们决定「先同步」与「记忆节点不可点开」）。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

vi.mock('../../tauri', () => ({ invoke: vi.fn() }));

import { invoke } from '../../tauri';
import { fetchKgGraph, fetchKgStatus, syncKg } from '../spaceKg';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const mockInvoke = vi.mocked(invoke);

function okGraph(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    rootPath: '/ws/demo',
    nodes: [
      {
        id: 'file:a.md',
        kind: 'file',
        label: 'a.md',
        path: 'a.md',
        inDegree: 0,
        outDegree: 1,
        orphan: false,
        props: { unresolvedCount: 0 },
      },
      {
        id: 'memory:m1',
        kind: 'memory',
        label: '关于 A 的记忆',
        path: null,
        inDegree: 0,
        outDegree: 1,
        orphan: false,
        props: {},
      },
    ],
    edges: [{ id: 'mem:m1->a.md', from: 'memory:m1', to: 'file:a.md', relation: 'memory-source', weight: 1 }],
    fileCount: 1,
    memoryCount: 1,
    unresolvedCount: 0,
    truncated: false,
    syncedAt: '2026-12-06T00:00:00+00:00',
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('spaceKg', () => {
  it('⭐ 参数键显式写出（maxNodes / 无参时空对象）', async () => {
    mockInvoke.mockResolvedValue(okGraph());
    await fetchKgGraph(400);
    expect(mockInvoke).toHaveBeenCalledWith('kg_graph', { maxNodes: 400 });

    mockInvoke.mockClear();
    await fetchKgGraph();
    expect(mockInvoke).toHaveBeenCalledWith('kg_graph', {});

    mockInvoke.mockClear();
    mockInvoke.mockResolvedValue({
      rootPath: '/ws/demo',
      fileNodes: 1,
      memoryNodes: 1,
      edges: 1,
      skippedMemoryLinks: 0,
      syncedAt: '2026-12-06T00:00:00+00:00',
    });
    await syncKg();
    expect(mockInvoke).toHaveBeenCalledWith('kg_sync', {});
  });

  it('⭐ 参数键逐个显式写出（不许用展开 —— 否则 sidecar 契约守卫会把调用点当 opaque 跳过对账）', () => {
    const src = stripSourceComments(
      readFileSync(path.join(__dirname, '..', 'spaceKg.ts'), 'utf8'),
    );
    const calls = src.match(/invoke<unknown>\([^)]*\)/g) ?? [];
    expect(calls.length).toBe(3); // kg_graph / kg_sync / kg_status
    for (const c of calls) expect(c).not.toContain('...');
  });

  it('⭐ 形状如实透传（含 path: null 与 syncedAt: null）', async () => {
    mockInvoke.mockResolvedValue(okGraph({ syncedAt: null }));
    const g = await fetchKgGraph(10);
    expect(g.syncedAt).toBeNull(); // 「还没同步」不许被吞成空串
    expect(g.nodes[1]!.kind).toBe('memory');
    expect(g.nodes[1]!.path).toBeNull();
    expect(g.nodes[0]!.path).toBe('a.md');
    expect(g.fileCount).toBe(1);
    expect(g.memoryCount).toBe(1);
    expect(g.edges[0]!.relation).toBe('memory-source');
  });

  it('⭐ 返回非对象 ⇒ 抛错（不许把 undefined 塞进 state）', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await expect(fetchKgGraph(10)).rejects.toThrow(/kg_graph returned a non-object value/);
  });

  it('⭐ nodes 不是数组 ⇒ 抛错', async () => {
    mockInvoke.mockResolvedValue(okGraph({ nodes: 'nope' }));
    await expect(fetchKgGraph(10)).rejects.toThrow(/kg_graph returned an invalid nodes field/);
  });

  it('⭐ 未知 kind ⇒ 抛错（不悄悄当成 file）', async () => {
    const g = okGraph();
    (g.nodes as Array<Record<string, unknown>>)[0]!.kind = 'entity';
    mockInvoke.mockResolvedValue(g);
    await expect(fetchKgGraph(10)).rejects.toThrow(/invalid kind field \(entity\)/);
  });

  it('⭐ rootPath 不是字符串 ⇒ 抛错', async () => {
    mockInvoke.mockResolvedValue(okGraph({ rootPath: 42 }));
    await expect(fetchKgGraph(10)).rejects.toThrow(/kg_graph returned an invalid rootPath field/);
  });

  it('kg_sync 形状不对 ⇒ 抛错（syncedAt 必须存在）', async () => {
    mockInvoke.mockResolvedValue({ rootPath: '/ws/demo' });
    await expect(syncKg()).rejects.toThrow(/kg_sync returned an invalid syncedAt field/);
  });

  it('kg_status 如实回报规模与 syncedAt', async () => {
    mockInvoke.mockResolvedValue({
      rootPath: '/ws/demo',
      nodes: 3,
      edges: 2,
      fileNodes: 2,
      memoryNodes: 1,
      syncedAt: null,
    });
    const s = await fetchKgStatus();
    expect(mockInvoke).toHaveBeenCalledWith('kg_status', {});
    expect(s.nodes).toBe(3);
    expect(s.fileNodes).toBe(2);
    expect(s.memoryNodes).toBe(1);
    expect(s.syncedAt).toBeNull();
  });
});
