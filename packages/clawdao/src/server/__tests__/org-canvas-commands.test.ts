/**
 * plan 076 W3 —— **组织画布族**（org_canvas_*）的守卫。
 *
 * ⭐ 它守的是原 bug 的核心（2026-10-12 用户实测「显示保存成功，但协作关系没保存」）：
 * 1. ⭐ **客户端 id 必须原样保留** —— 边的 source/target 引用它；
 *    服务端自己生成 id ⇒ 边全部悬空 ⇒ 关系拼不出来。
 * 2. ⭐ **反复保存要幂等** —— save_all 是「先删该 org 的旧数据、再写当前快照」
 *    ⇒ 5 节点 × 5 轮 = **5 行**，不是 25 行。
 * 3. 字段命名：接口 camelCase / 库里 snake_case。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import {
  orgCanvasSaveAll,
  orgCanvasNodeList,
  orgCanvasNodeGet,
  orgCanvasNodeCreate,
  orgCanvasNodeUpdate,
  orgCanvasNodeDelete,
  orgCanvasEdgeList,
  orgCanvasEdgeCreate,
  orgCanvasEdgeUpdate,
  orgCanvasEdgeDelete,
} from '../commands/org-canvas';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

/** 一批带**客户端 id** 的节点与边。 */
const snapshot = () => ({
  orgId: 'org-1',
  nodes: [
    { id: 'emp-node-1', employeeId: 'e1', positionX: 10, positionY: 20, dataJson: '{"k":1}' },
    { id: 'emp-node-2', employeeId: 'e2', positionX: 30, positionY: 40, dataJson: null },
  ],
  edges: [
    { id: 'edge-1', sourceId: 'emp-node-1', targetId: 'emp-node-2', edgeType: 'hierarchy', label: 'L', dataJson: null },
  ],
});

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-canvas-'));
  process.env.CLAWDAO_APP_DATA_DIR = dir;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(process.env.CLAWDAO_APP_DATA_DIR!, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

describe('org_canvas_save_all', () => {
  test('⭐ 客户端 id 原样保留（边才能引用到节点）', () => {
    const r = orgCanvasSaveAll({ input: snapshot() });
    expect(r.nodeCount).toBe(2);
    expect(r.edgeCount).toBe(1);

    const nodes = orgCanvasNodeList({ orgId: 'org-1' });
    expect(nodes.map((n) => n.id).sort()).toEqual(['emp-node-1', 'emp-node-2']);

    // ⭐ 边的 source/target 指向客户端 id ⇒ 关系不悬空
    const edges = orgCanvasEdgeList({ orgId: 'org-1' });
    expect(edges.length).toBe(1);
    expect(edges[0].sourceId).toBe('emp-node-1');
    expect(edges[0].targetId).toBe('emp-node-2');
    // 节点确实存在 ⇒ 关系拼得出来
    const ids = new Set(nodes.map((n) => n.id));
    expect(ids.has(edges[0].sourceId)).toBe(true);
  });

  test('⭐ 反复保存**幂等**（不累积重复行）', () => {
    for (let i = 0; i < 5; i++) {
      orgCanvasSaveAll({ input: snapshot() });
    }
    expect(orgCanvasNodeList({ orgId: 'org-1' }).length).toBe(2);
    expect(orgCanvasEdgeList({ orgId: 'org-1' }).length).toBe(1);
  });

  test('没给 id ⇒ 服务端生成一个', () => {
    orgCanvasSaveAll({
      input: {
        orgId: 'org-2',
        nodes: [{ employeeId: 'e1', positionX: 1, positionY: 2 }],
        edges: [],
      },
    });
    const nodes = orgCanvasNodeList({ orgId: 'org-2' });
    expect(nodes.length).toBe(1);
    expect(nodes[0].id.length).toBeGreaterThan(10);
  });

  test('⭐ 别的 org 的数据不受影响', () => {
    orgCanvasSaveAll({ input: snapshot() });
    orgCanvasSaveAll({
      input: { orgId: 'org-2', nodes: [{ id: 'n2', positionX: 0, positionY: 0 }], edges: [] },
    });
    expect(orgCanvasNodeList({ orgId: 'org-1' }).length).toBe(2);
    expect(orgCanvasNodeList({ orgId: 'org-2' }).length).toBe(1);
  });
});

describe('org_canvas 节点 / 边 CRUD', () => {
  test('节点 create → get → update → delete', () => {
    const created = orgCanvasNodeCreate({
      input: { id: 'n1', orgId: 'org-1', employeeId: 'e1', positionX: 5, positionY: 6, dataJson: '{"a":1}' },
    });
    expect(created.id).toBe('n1');
    expect(created.orgId).toBe('org-1');
    expect(created.positionX).toBe(5);
    expect(created.dataJson).toEqual({ a: 1 });

    const got = orgCanvasNodeGet({ id: 'n1' });
    expect(got.employeeId).toBe('e1');

    // ⭐ update：没传的字段保留旧值
    const updated = orgCanvasNodeUpdate({ input: { id: 'n1', positionX: 99 } });
    expect(updated.positionX).toBe(99);
    expect(updated.positionY).toBe(6);
    expect(updated.employeeId).toBe('e1');

    orgCanvasNodeDelete({ id: 'n1' });
    expect(() => orgCanvasNodeGet({ id: 'n1' })).toThrow('OrgCanvasNode not found');
  });

  test('边 create → update → delete；edge_type 缺省为 hierarchy', () => {
    const created = orgCanvasEdgeCreate({
      input: { id: 'ed1', orgId: 'org-1', sourceId: 'a', targetId: 'b' },
    });
    expect(created.edgeType).toBe('hierarchy');
    expect(created.sourceId).toBe('a');

    const updated = orgCanvasEdgeUpdate({ input: { id: 'ed1', label: '新标签' } });
    expect(updated.label).toBe('新标签');
    expect(updated.edgeType).toBe('hierarchy'); // 没传 ⇒ 保留

    orgCanvasEdgeDelete({ id: 'ed1' });
    expect(orgCanvasEdgeList({ orgId: 'org-1' }).length).toBe(0);
  });

  test('⭐ 字段命名：接口 camelCase / 库里 snake_case', () => {
    orgCanvasSaveAll({ input: snapshot() });
    const row = getMainDb()
      .prepare('SELECT * FROM org_canvas_nodes WHERE id = ?')
      .get('emp-node-1') as any;
    expect(row.org_id).toBe('org-1');
    expect(row.position_x).toBe(10);
    expect(row.data_json).toBe('{"k":1}');
    // 接口侧是驼峰
    const node = orgCanvasNodeGet({ id: 'emp-node-1' });
    expect(node).toHaveProperty('orgId');
    expect(node).toHaveProperty('positionX');
    expect(node).toHaveProperty('dataJson');
    expect(node).toHaveProperty('createdAt');
  });
});
