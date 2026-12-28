/**
 * roundtrip.test.ts — 组织编排「保存 → 重开」的**读侧映射**闭环守卫
 *
 * v1.0.33 / plan 052 §0.2.4（2026-10-12 用户实测，本轮真根因）
 *
 * ⭐ 用户症状：连线 → 保存 → 提示成功 → 重开画布**关系全没了**。
 *   实测 DB 里边**确实在**，问题出在**读回来之后没接上**：
 *   `loadCanvasData` 把 DB 的 `sourceId/targetId` 映射成 ReactFlow 的
 *   `source/target` 时，若两侧 id 对不上（写侧自造 UUID / 映射写错），
 *   画布就会「有节点、没有线」。
 *
 * ⇒ 守卫必须验证**往返**（写入什么、读出的边能不能落在节点上），
 *   而不是「代码路径被执行了」这种无效断言。
 *   反向判据：把任一边端点改成节点 id 中不存在的值 ⇒ 本文件立刻变红。
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { loadCanvasData } from '../../../../store/slices/orgEditor.slice';

const DISPATCH = ((action: any) => action) as any;

describe('画布保存→重开 往返（plan 052 §0.2.4）', () => {
  it('重开时要把 r.sourceId/targetId 映射成 ReactFlow 的 source/target，且端点必须落在节点上', async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    (invoke as any).mockImplementation((cmd: string) => {
      if (cmd === 'org_canvas_node_list') {
        return Promise.resolve([
          { id: 'emp-node-1', employeeId: 'e1', positionX: 0, positionY: 0, dataJson: { name: 'A' } },
          { id: 'emp-node-2', employeeId: 'e2', positionX: 100, positionY: 0, dataJson: { name: 'B' } },
        ]);
      }
      if (cmd === 'org_canvas_edge_list') {
        return Promise.resolve([
          { id: 'ed1', sourceId: 'emp-node-1', targetId: 'emp-node-2', edgeType: 'hierarchy', label: null },
        ]);
      }
      return Promise.resolve(null);
    });
    const res: any = await loadCanvasData('org1')(DISPATCH, undefined as any, undefined as any);
    expect(res.payload.nodes).toHaveLength(2);
    expect(res.payload.edges).toHaveLength(1);
    const e = res.payload.edges[0];
    // ⭐ 边引用的 id 必须能在 nodes.id 里找到，否则画布连不出线
    const ids = new Set(res.payload.nodes.map((n: any) => n.id));
    expect(ids.has(e.source), `edge.source=${e.source} 不在节点 id 里`).toBe(true);
    expect(ids.has(e.target), `edge.target=${e.target} 不在节点 id 里`).toBe(true);
  });

  it('节点 data 要保留 employeeId（详情面板靠它查真实员工）', async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    (invoke as any).mockImplementation((cmd: string) => {
      if (cmd === 'org_canvas_node_list') {
        return Promise.resolve([
          { id: 'emp-node-1', employeeId: 'REAL-EMP-1', positionX: 0, positionY: 0, dataJson: { name: 'A' } },
        ]);
      }
      return Promise.resolve([]);
    });
    const res: any = await loadCanvasData('org1')(DISPATCH, undefined as any, undefined as any);
    expect(res.payload.nodes[0].data.employeeId).toBe('REAL-EMP-1');
  });
});
