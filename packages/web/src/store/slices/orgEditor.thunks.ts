import { createAsyncThunk } from '@reduxjs/toolkit';
import { invoke } from '@/services/tauri';
import type { OrgNode, OrgEdge } from '../../features/org-editor/types';

// 加载画布数据（从 Rust/SQLite）
export const loadCanvasData = createAsyncThunk(
  'orgEditor/loadCanvasData',
  async (orgId: string, { rejectWithValue }) => {
    try {
      const [nodesRaw, edgesRaw] = await Promise.all([
        invoke<any[]>('org_canvas_node_list', { orgId }),
        invoke<any[]>('org_canvas_edge_list', { orgId }),
      ]);

      // 转换 Rust 响应为 ReactFlow 格式
      const nodes: OrgNode[] = nodesRaw.map((r: any) => ({
        id: r.id,
        type: 'org',
        position: { x: r.positionX, y: r.positionY },
        data: {
          employeeId: r.employeeId || r.id,
          ...(r.dataJson || {}),
        },
      }));

      const edges: OrgEdge[] = edgesRaw.map((r: any) => ({
        id: r.id,
        source: r.sourceId,
        target: r.targetId,
        type: r.edgeType === 'hierarchy' ? 'hierarchy' : 'custom',
        data: { label: r.label },
      }));

      return { nodes, edges };
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to load canvas data');
    }
  }
);

// 保存画布数据到 Rust/SQLite
//
// ⚠️ v1.0.33（2026-10-12 用户实测「显示保存成功，但协作关系没保存」）：
//   原实现是**逐条 create**（节点一条条、边一条条 Promise.all），有两个致命缺陷：
//   1. **主键对不上**：`org_canvas_node_create` 在 Rust 侧 `let id = Uuid::new_v4()`
//      **丢弃客户端 id**，而边的 source_id/target_id 引用的正是客户端 id
//      （`emp-node-<employeeUuid>`）⇒ 边全部悬空，`node_list` 拼不出关系。
//      实测 DB：nodes.id 是裸 UUID，edges.source_id 是 `emp-node-*` ⇒ 全部对不上。
//   2. **纯追加**：用户删掉的关系删不掉；且每次保存多插一轮
//      （实测 5 节点 × 5 轮 = 25 行、4 边 × 5 轮 = 20 行）。
//
// ⇒ 现在改调 `org_canvas_save_all`：**按 org 清空 + 写入当前快照**，
//   且节点/边 id 原样透传。语义变成「画布上是什么样，库里就是什么样」。
export const saveCanvasData = createAsyncThunk(
  'orgEditor/saveCanvasData',
  async ({ orgId, nodes, edges }: { orgId: string; nodes: OrgNode[]; edges: OrgEdge[] }, { rejectWithValue }) => {
    try {
      const res = await invoke<{ nodeCount?: number; edgeCount?: number }>(
        'org_canvas_save_all',
        {
          input: {
            orgId,
            nodes: nodes.map((n) => ({
              // ⚠️ 必须原样传递：边的引用依赖它
              id: n.id,
              employeeId: n.data?.employeeId ?? null,
              positionX: n.position.x,
              positionY: n.position.y,
              dataJson: JSON.stringify(n.data ?? {}),
            })),
            edges: edges.map((e) => ({
              id: e.id,
              sourceId: e.source,
              targetId: e.target,
              edgeType: e.type === 'hierarchy' ? 'hierarchy' : (e.data?.edgeType ?? 'custom'),
              label: e.data?.label ?? null,
              dataJson: e.data ? JSON.stringify(e.data) : null,
            })),
          },
        },
      );
      return {
        orgId,
        savedAt: new Date().toISOString(),
        nodeCount: res?.nodeCount ?? nodes.length,
        edgeCount: res?.edgeCount ?? edges.length,
      };
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to save canvas data');
    }
  }
);

// 同步单个节点位置（拖拽结束后调用）
export const syncNodePosition = createAsyncThunk(
  'orgEditor/syncNodePosition',
  async ({ id, positionX, positionY }: { id: string; positionX: number; positionY: number }, { rejectWithValue }) => {
    try {
      await invoke('org_canvas_node_update', {
        input: { id, positionX, positionY },
      });
      return { id, positionX, positionY };
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to sync node position');
    }
  }
);