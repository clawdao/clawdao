/**
 * space-graph-view.test.tsx —— plan 166 W2-2 数据源测试 + **2026-12-06 sigma 渲染层重构**。
 *
 * sigma（WebGL）在 jsdom 里跑不起来 ⇒ 渲染组件 `SpaceGraphCanvas` 整个 mock 掉，
 * 这里守的是**容器真正负责的部分**（数据加载 / 状态机 / 如实提示 / 单一机制）：
 *
 * 1. 节点与边**真的交给渲染层**（数量对得上，孤立节点默认被过滤）；
 * 2. 交给渲染层的节点**带 path**（点开文档靠它，不是带前缀的 id）；
 * 3. ⭐ **记忆节点也进图**（画方块、不可点开的判定在渲染层按 kind 做）；
 * 4. **孤立节点**默认隐藏，可展开（计数如实）；
 * 5. **截断**要如实说（只画前 N 个 ≠ 画全了）；未解析链接数如实显示；
 * 6. 读取失败 ⇒ 显示错误 + 可重试，**不许白屏**；
 * 7. 空间里一个可索引文件都没有 ⇒ 说清楚，而不是画一张空图；
 * 8. 当前目录不是空间根 ⇒ 明说「图谱画的是空间根」；
 * 9. 渲染上限是 sidecar 允许的 2000（不再是旧 SVG 时代的 400）；
 * 10. 第一次打开补一次索引扫描（`ensureSpaceIndexed`），不是每次都扫；
 * 11. ⭐ **`syncedAt === null` ⇒ 先 `kg_sync` 再读一次**（否则把「还没同步」显示成「空间是空的」）；
 * 12. ⭐ 「刷新图谱」**强制**重建；「重新读取」只读不重建；
 * 13. ⭐ 单一机制：视图**不许**自己 `invoke`、不许出现第二个图数据源、
 *     **不许**再 import 已退场的 `graphLayout`（布局唯一实现 = FA2 worker）。
 *
 * 渲染组件内部的行为契约（点节点带 path、自环不进图、确定性初始位置）由
 * `services/space/__tests__/sigmaGraphModel.test.ts` 纯函数测试守住。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import SpaceGraphView, { GRAPH_RENDER_MAX_NODES } from '../SpaceGraphView';
import * as spaceLinks from '../../../services/space/spaceLinks';
import * as spaceKg from '../../../services/space/spaceKg';
import type { KgGraphResult, KgNode } from '../../../services/space/spaceKg';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

// ⭐ sigma 需要 WebGL context，jsdom 没有 ⇒ 渲染组件整个 mock（契约在 model 测试里守）。
//   不用 importOriginal：sigma 在模块顶层就会碰 WebGL2RenderingContext，jsdom 直接崩。
vi.mock('../SpaceGraphCanvas', () => ({
  default: vi.fn(() => null),
}));
import SpaceGraphCanvas from '../SpaceGraphCanvas';

const mockCanvas = vi.mocked(SpaceGraphCanvas);

vi.mock('../../../services/space/spaceLinks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/space/spaceLinks')>();
  return { ...actual, ensureSpaceIndexed: vi.fn() };
});
vi.mock('../../../services/space/spaceKg', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/space/spaceKg')>();
  return { ...actual, fetchKgGraph: vi.fn(), syncKg: vi.fn() };
});

const mockEnsure = vi.mocked(spaceLinks.ensureSpaceIndexed);
const mockGraph = vi.mocked(spaceKg.fetchKgGraph);
const mockSync = vi.mocked(spaceKg.syncKg);

const ROOT = '/ws/demo';

function node(over: Partial<KgNode> = {}): KgNode {
  return {
    id: 'file:a.md',
    kind: 'file',
    label: 'a.md',
    path: 'a.md',
    inDegree: 0,
    outDegree: 0,
    // ⭐ 默认造「有连边」的节点：图谱默认隐藏孤立节点，测试数据要跟默认行为一致。
    orphan: false,
    props: {},
    ...over,
  };
}

function graph(over: Partial<KgGraphResult> = {}): KgGraphResult {
  return {
    rootPath: ROOT,
    nodes: [node(), node({ id: 'file:b.md', label: 'b.md', path: 'b.md' })],
    edges: [
      { id: 'link:a.md->b.md', from: 'file:a.md', to: 'file:b.md', relation: 'wiki', weight: 1 },
    ],
    fileCount: 2,
    memoryCount: 0,
    unresolvedCount: 0,
    truncated: false,
    syncedAt: '2026-12-06T00:00:00+00:00',
    ...over,
  };
}

const SYNC_RESULT = {
  rootPath: ROOT,
  fileNodes: 2,
  memoryNodes: 0,
  edges: 1,
  skippedMemoryLinks: 0,
  syncedAt: '2026-12-06T00:00:00+00:00',
};

beforeEach(() => {
  vi.clearAllMocks();
  mockEnsure.mockResolvedValue(false);
  mockSync.mockResolvedValue(SYNC_RESULT);
});

describe('SpaceGraphView', () => {
  it('⭐ 节点与边真的交给渲染层（数量对得上）', async () => {
    mockGraph.mockResolvedValue(graph());
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(mockCanvas).toHaveBeenCalled());
    const props = mockCanvas.mock.calls[0][0];
    expect(props.nodes).toHaveLength(2);
    expect(props.edges).toHaveLength(1);
  });

  it('⭐ 交给渲染层的节点带 path（相对路径）；图内 id 仍带前缀', async () => {
    mockGraph.mockResolvedValue(graph());
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(mockCanvas).toHaveBeenCalled());
    const props = mockCanvas.mock.calls[0][0];
    expect(props.nodes.map((n) => n.path)).toEqual(['a.md', 'b.md']);
    expect(props.nodes.every((n) => n.id.startsWith('file:'))).toBe(true);
  });

  it('⭐ 记忆节点也进图（可画方块；不可点开的判定在渲染层按 kind 做）', async () => {
    mockGraph.mockResolvedValue(
      graph({
        nodes: [
          node({ id: 'file:a.md', outDegree: 1 }),
          node({
            id: 'memory:m1',
            kind: 'memory',
            label: 'A 的一条出处',
            path: null,
            outDegree: 1,
          }),
        ],
        edges: [
          {
            id: 'mem:m1->a.md',
            from: 'memory:m1',
            to: 'file:a.md',
            relation: 'memory-source',
            weight: 1,
          },
        ],
        fileCount: 1,
        memoryCount: 1,
      }),
    );
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(mockCanvas).toHaveBeenCalled());
    const props = mockCanvas.mock.calls[0][0];
    expect(props.nodes).toHaveLength(2);
    expect(props.nodes.find((n) => n.kind === 'memory')?.path).toBeNull();
    expect(screen.getByText('记忆 1')).toBeTruthy();
  });

  it('⭐ 请求的节点上限是 2000（sidecar 顶格，不再是旧 SVG 时代的 400）', async () => {
    mockGraph.mockResolvedValue(graph());
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(mockGraph).toHaveBeenCalled());
    expect(mockGraph).toHaveBeenCalledWith(GRAPH_RENDER_MAX_NODES);
    expect(GRAPH_RENDER_MAX_NODES).toBe(2000);
  });

  it('⭐ 第一次打开补一次索引扫描', async () => {
    mockGraph.mockResolvedValue(graph());
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(mockGraph).toHaveBeenCalled());
    expect(mockEnsure).toHaveBeenCalledTimes(1);
  });

  it('⭐ 孤立节点默认交给渲染层（2026-12-06 批注），手动隐藏后过滤', async () => {
    mockGraph.mockResolvedValue(
      graph({
        nodes: [
          node({ id: 'file:a.md', outDegree: 1 }),
          node({ id: 'file:lone.md', label: 'lone.md', path: 'lone.md', orphan: true }),
        ],
        // 加一条边让 a.md 不是孤立点，否则整图会被「没有可用连接」的空状态接住。
        edges: [{ id: 'link:a.md->b.md', from: 'file:a.md', to: 'file:b.md', relation: 'wiki', weight: 1 }],
        fileCount: 2,
      }),
    );
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(mockCanvas).toHaveBeenCalled());
    // ⭐ 默认显示孤立节点：两个节点都交给渲染层
    expect(mockCanvas.mock.calls[0][0].nodes).toHaveLength(2);
    expect(screen.getByText('孤立 1')).toBeTruthy();

    await userEvent.click(screen.getByTestId('graph-toggle-orphans'));
    await waitFor(() => expect(mockCanvas).toHaveBeenCalledTimes(2));
    expect(mockCanvas.mock.calls[1][0].nodes).toHaveLength(1);
  });

  it('⭐ 截断如实提示（只画前 N 个 ≠ 画全了）', async () => {
    mockGraph.mockResolvedValue(graph({ nodes: [node()], fileCount: 5000, truncated: true }));
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(screen.getByText(/只画了前 1 个节点/)).toBeTruthy());
    expect(screen.getByText(/共 5000 个文件/)).toBeTruthy();
  });

  it('未解析链接数如实显示', async () => {
    mockGraph.mockResolvedValue(graph({ unresolvedCount: 1 }));
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(screen.getByText(/未解析链接 1/)).toBeTruthy());
  });

  it('读取失败 ⇒ 显示错误 + 可重试，不白屏', async () => {
    mockGraph.mockRejectedValueOnce(new Error('boom'));
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(screen.getByText(/图谱读取失败：boom/)).toBeTruthy());
    mockGraph.mockResolvedValue(graph());
    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(screen.getByTestId('space-graph-view')).toBeTruthy());
  });

  it('⭐ 同步失败 ⇒ 显示错误，不白屏', async () => {
    mockGraph.mockResolvedValue(graph({ syncedAt: null, nodes: [], edges: [], fileCount: 0 }));
    mockSync.mockRejectedValueOnce(new Error('sync-boom'));
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(screen.getByText(/图谱读取失败：sync-boom/)).toBeTruthy());
  });

  it('空间里没有可索引文件 ⇒ 说清楚，不画空图', async () => {
    mockGraph.mockResolvedValue(graph({ nodes: [], edges: [], fileCount: 0 }));
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(screen.getByText(/还没有可索引的文件/)).toBeTruthy());
  });

  it('⭐ 当前目录不是空间根 ⇒ 明说图谱画的是空间根', async () => {
    mockGraph.mockResolvedValue(graph({ rootPath: '/ws/other' }));
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(screen.getByText(/图谱画的是/)).toBeTruthy());
    expect(screen.getByText(/\/ws\/other/)).toBeTruthy();
  });

  it('⭐ 全孤立 + 手动隐藏时给可展开的空状态，而不是一张看不懂的图', async () => {
    mockGraph.mockResolvedValue(
      graph({
        nodes: [
          node({ id: 'file:a.md', orphan: true }),
          node({ id: 'file:b.md', label: 'b.md', path: 'b.md', orphan: true }),
        ],
        edges: [],
        fileCount: 2,
      }),
    );
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    // ⭐ 默认显示孤立节点：全孤立也是正常渲染（知识库全貌），不是空状态
    await waitFor(() => expect(mockCanvas).toHaveBeenCalled());
    await userEvent.click(screen.getByTestId('graph-toggle-orphans'));
    await waitFor(() => expect(screen.getByText(/还没有可用的连接/)).toBeTruthy());
    expect(mockCanvas).toHaveBeenCalledTimes(1); // 隐藏后不重挂 canvas，只换空状态
    await userEvent.click(screen.getByRole('button', { name: '显示孤立节点' }));
    await waitFor(() => expect(screen.getByTestId('space-graph-view')).toBeTruthy());
    await waitFor(() => expect(mockCanvas).toHaveBeenCalledTimes(2));
  });

  /* ───────────── W2-2：数据源与同步 ───────────── */

  it('⭐ syncedAt === null ⇒ 先 kg_sync 再读一次（不许把「还没同步」显示成「空间是空的」）', async () => {
    mockGraph
      .mockResolvedValueOnce(graph({ syncedAt: null, nodes: [], edges: [], fileCount: 0 }))
      .mockResolvedValueOnce(graph());
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(mockCanvas).toHaveBeenCalled());
    expect(mockSync).toHaveBeenCalledTimes(1);
    expect(mockGraph).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/还没有可索引的文件/)).toBeNull();
  });

  it('⭐ 已同步过 ⇒ 首次打开不重建（只读）', async () => {
    mockGraph.mockResolvedValue(graph());
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('space-graph-view')).toBeTruthy());
    expect(mockSync).not.toHaveBeenCalled();
  });

  it('⭐ 「刷新图谱」强制重建（即使已同步过）', async () => {
    mockGraph.mockResolvedValue(graph());
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('space-graph-view')).toBeTruthy());
    await userEvent.click(screen.getByRole('button', { name: '刷新图谱' }));
    await waitFor(() => expect(mockSync).toHaveBeenCalledTimes(1));
  });

  it('⭐ 「重新读取」只读不重建', async () => {
    mockGraph.mockResolvedValue(graph());
    render(<SpaceGraphView rootPath={ROOT} onOpenFile={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('space-graph-view')).toBeTruthy());
    mockGraph.mockClear();
    await userEvent.click(screen.getByRole('button', { name: '重新读取' }));
    await waitFor(() => expect(mockGraph).toHaveBeenCalledTimes(1));
    expect(mockSync).not.toHaveBeenCalled();
  });

  /* ───────────── 2026-12-06：sigma 渲染层的单一机制守卫（读源码） ───────────── */

  it('⭐ 单一机制：视图不许自己 invoke，也不再有第二个图数据源', () => {
    const src = stripSourceComments(
      readFileSync(path.join(__dirname, '..', 'SpaceGraphView.tsx'), 'utf8'),
    );
    expect(src).not.toContain('invoke(');
    expect(src).not.toContain('fetchLinkGraph');
    // 数据源只有 kg_graph（经 spaceKg 唯一出口）
    expect(src).toContain('fetchKgGraph');
    expect(src).toContain('syncKg');
  });

  it('⭐ 单一机制：旧 graphLayout 已退场，布局唯一实现是 FA2 worker', () => {
    const viewSrc = stripSourceComments(
      readFileSync(path.join(__dirname, '..', 'SpaceGraphView.tsx'), 'utf8'),
    );
    const canvasSrc = stripSourceComments(
      readFileSync(path.join(__dirname, '..', 'SpaceGraphCanvas.tsx'), 'utf8'),
    );
    // 视图不许再 import 旧布局
    expect(viewSrc).not.toContain('graphLayout');
    expect(viewSrc).not.toContain('layoutGraph');
    // 渲染组件必须用 FA2 worker（不许把布局拉回主线程）
    expect(canvasSrc).toContain('graphology-layout-forceatlas2/worker');
    expect(canvasSrc).toContain('clickNode');
    expect(canvasSrc).not.toContain('invoke(');
    // 映射必须走唯一出口 sigmaGraphModel
    expect(canvasSrc).toContain('buildSigmaGraph');
  });
});
