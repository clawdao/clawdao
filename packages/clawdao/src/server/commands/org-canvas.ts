/**
 * `org_canvas_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 11 条命令：节点的 create/list/get/update/delete、边的 create/list/get/update/delete、
 * 以及 `save_all`（整张画布的快照保存）。
 *
 * ## ⭐⭐ 最要紧的一条语义：**客户端 id 必须原样保留**
 *
 * 2026-10-12 用户实测「显示保存成功，但协作关系没保存」——
 * 服务端原本 `let id = Uuid::new_v4()` **丢弃了客户端给的 id**，
 * 而 `org_canvas_edges.source_id/target_id` 引用的是**客户端 id**
 * （形如 `emp-node-<employeeUuid>`）⇒ 边全部**悬空**，
 * `node_list` 也拼不出任何关系。
 * 且因为 id 每次都新生成 + `INSERT OR REPLACE`，同一批节点每保存一次
 * 就**多插一轮**（实测 5 节点 × 5 轮 = 25 行）。
 *
 * ⇒ 这里：客户端给了 id 就**原样用**；没给（或空串）才生成。
 * ⇒ 且 `save_all` 是**「先删该 org 的旧边与旧节点、再写当前快照」** ⇒ 幂等。
 */

import { randomUUID } from 'crypto';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';

/* ------------------------------------------------------------------ 类型 */

/** Rust `OrgCanvasNodeResponse`（camelCase）。 */
export interface OrgCanvasNodeResponse {
  id: string;
  orgId: string;
  employeeId: string | null;
  positionX: number;
  positionY: number;
  dataJson: unknown;
  createdAt: string;
  updatedAt: string;
}

/** Rust `OrgCanvasEdgeResponse`（camelCase）。 */
export interface OrgCanvasEdgeResponse {
  id: string;
  orgId: string;
  sourceId: string;
  targetId: string;
  edgeType: string;
  label: string | null;
  dataJson: unknown;
  createdAt: string;
  updatedAt: string;
}

/** Rust `OrgCanvasSaveAllResponse`（camelCase）。 */
export interface OrgCanvasSaveAllResponse {
  nodeCount: number;
  edgeCount: number;
}

type Row = Record<string, string | number | null>;

/* ------------------------------------------------------------- 内部工具 */

function opt(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

function num(value: unknown, fallback = 0): number {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** `data_json` 在库里是**字符串**、在接口上是 JSON 值（空串 ⇒ null）。 */
function dataJsonFromDb(raw: unknown): unknown {
  if (raw === undefined || raw === null) return null;
  const s = String(raw);
  if (s.length === 0) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function toNode(r: Row): OrgCanvasNodeResponse {
  return {
    id: String(r.id ?? ''),
    orgId: String(r.org_id ?? ''),
    employeeId: opt(r.employee_id),
    positionX: num(r.position_x),
    positionY: num(r.position_y),
    dataJson: dataJsonFromDb(r.data_json),
    createdAt: String(r.created_at ?? ''),
    updatedAt: String(r.updated_at ?? ''),
  };
}

function toEdge(r: Row): OrgCanvasEdgeResponse {
  return {
    id: String(r.id ?? ''),
    orgId: String(r.org_id ?? ''),
    sourceId: String(r.source_id ?? ''),
    targetId: String(r.target_id ?? ''),
    edgeType: String(r.edge_type ?? ''),
    label: opt(r.label),
    dataJson: dataJsonFromDb(r.data_json),
    createdAt: String(r.created_at ?? ''),
    updatedAt: String(r.updated_at ?? ''),
  };
}

const NODE_COLUMNS = [
  'id',
  'org_id',
  'employee_id',
  'position_x',
  'position_y',
  'data_json',
  'created_at',
  'updated_at',
];

const EDGE_COLUMNS = [
  'id',
  'org_id',
  'source_id',
  'target_id',
  'edge_type',
  'label',
  'data_json',
  'created_at',
  'updated_at',
];

function upsertNode(row: Row): void {
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO org_canvas_nodes (${NODE_COLUMNS.join(', ')}) ` +
        `VALUES (${NODE_COLUMNS.map(() => '?').join(', ')})`,
    )
    .run(...(NODE_COLUMNS.map((c) => row[c] ?? null) as never[]));
}

function upsertEdge(row: Row): void {
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO org_canvas_edges (${EDGE_COLUMNS.join(', ')}) ` +
        `VALUES (${EDGE_COLUMNS.map(() => '?').join(', ')})`,
    )
    .run(...(EDGE_COLUMNS.map((c) => row[c] ?? null) as never[]));
}

/** ⭐ 客户端 id 原样保留；空 / 缺省才生成。 */
function resolveId(id: unknown): string {
  const s = typeof id === 'string' ? id : '';
  return s.length > 0 ? s : randomUUID();
}

/* ----------------------------------------------------------- 节点命令 */

/** `org_canvas_node_create` —— 建一个节点。 */
export function orgCanvasNodeCreate(args: Record<string, unknown>): OrgCanvasNodeResponse {
  const input = (args.input ?? args) as Record<string, unknown>;
  const now = nowRfc3339();
  const row: Row = {
    id: resolveId(input.id),
    org_id: String(input.orgId ?? ''),
    employee_id: opt(input.employeeId),
    position_x: num(input.positionX),
    position_y: num(input.positionY),
    data_json: opt(input.dataJson),
    created_at: now,
    updated_at: now,
  };
  upsertNode(row);
  return toNode(row);
}

/** `org_canvas_node_list` —— 列出某 org 的节点（`created_at ASC`）。 */
export function orgCanvasNodeList(args: Record<string, unknown>): OrgCanvasNodeResponse[] {
  const orgId = String(args.orgId ?? '');
  const rows = getMainDb()
    .prepare('SELECT * FROM org_canvas_nodes WHERE org_id = ? ORDER BY created_at ASC')
    .all(orgId) as Row[];
  return rows.map(toNode);
}

/** `org_canvas_node_get` —— 按 id 取一个节点。 */
export function orgCanvasNodeGet(args: Record<string, unknown>): OrgCanvasNodeResponse {
  const row = getMainDb()
    .prepare('SELECT * FROM org_canvas_nodes WHERE id = ?')
    .get(String(args.id ?? '')) as Row | undefined;
  if (!row) throw new Error('OrgCanvasNode not found');
  return toNode(row);
}

/** `org_canvas_node_update` —— 改一个节点（没传的字段保留旧值）。 */
export function orgCanvasNodeUpdate(args: Record<string, unknown>): OrgCanvasNodeResponse {
  const input = (args.input ?? args) as Record<string, unknown>;
  const id = String(input.id ?? '');
  const db = getMainDb();
  const existing = db.prepare('SELECT * FROM org_canvas_nodes WHERE id = ?').get(id) as
    | Row
    | undefined;
  if (!existing) throw new Error('OrgCanvasNode not found');

  const row: Row = {
    id,
    org_id: String(existing.org_id ?? ''),
    employee_id:
      input.employeeId === undefined || input.employeeId === null
        ? opt(existing.employee_id)
        : String(input.employeeId),
    position_x:
      input.positionX === undefined || input.positionX === null
        ? num(existing.position_x)
        : num(input.positionX),
    position_y:
      input.positionY === undefined || input.positionY === null
        ? num(existing.position_y)
        : num(input.positionY),
    data_json:
      input.dataJson === undefined || input.dataJson === null
        ? opt(existing.data_json)
        : String(input.dataJson),
    created_at: String(existing.created_at ?? ''),
    updated_at: nowRfc3339(),
  };
  upsertNode(row);
  return toNode(row);
}

/** `org_canvas_node_delete` —— 删一个节点。 */
export function orgCanvasNodeDelete(args: Record<string, unknown>): void {
  getMainDb().prepare('DELETE FROM org_canvas_nodes WHERE id = ?').run(String(args.id ?? ''));
}

/* ------------------------------------------------------------- 边命令 */

/** `org_canvas_edge_create` —— 建一条边。 */
export function orgCanvasEdgeCreate(args: Record<string, unknown>): OrgCanvasEdgeResponse {
  const input = (args.input ?? args) as Record<string, unknown>;
  const now = nowRfc3339();
  const row: Row = {
    id: resolveId(input.id),
    org_id: String(input.orgId ?? ''),
    source_id: String(input.sourceId ?? ''),
    target_id: String(input.targetId ?? ''),
    edge_type:
      input.edgeType === undefined || input.edgeType === null
        ? 'hierarchy'
        : String(input.edgeType),
    label: opt(input.label),
    data_json: opt(input.dataJson),
    created_at: now,
    updated_at: now,
  };
  upsertEdge(row);
  return toEdge(row);
}

/** `org_canvas_edge_list` —— 列出某 org 的边（`created_at ASC`）。 */
export function orgCanvasEdgeList(args: Record<string, unknown>): OrgCanvasEdgeResponse[] {
  const orgId = String(args.orgId ?? '');
  const rows = getMainDb()
    .prepare('SELECT * FROM org_canvas_edges WHERE org_id = ? ORDER BY created_at ASC')
    .all(orgId) as Row[];
  return rows.map(toEdge);
}

/** `org_canvas_edge_get` —— 按 id 取一条边。 */
export function orgCanvasEdgeGet(args: Record<string, unknown>): OrgCanvasEdgeResponse {
  const row = getMainDb()
    .prepare('SELECT * FROM org_canvas_edges WHERE id = ?')
    .get(String(args.id ?? '')) as Row | undefined;
  if (!row) throw new Error('OrgCanvasEdge not found');
  return toEdge(row);
}

/** `org_canvas_edge_update` —— 改一条边（没传的字段保留旧值）。 */
export function orgCanvasEdgeUpdate(args: Record<string, unknown>): OrgCanvasEdgeResponse {
  const input = (args.input ?? args) as Record<string, unknown>;
  const id = String(input.id ?? '');
  const db = getMainDb();
  const existing = db.prepare('SELECT * FROM org_canvas_edges WHERE id = ?').get(id) as
    | Row
    | undefined;
  if (!existing) throw new Error('OrgCanvasEdge not found');

  const row: Row = {
    id,
    org_id: String(existing.org_id ?? ''),
    source_id: String(existing.source_id ?? ''),
    target_id: String(existing.target_id ?? ''),
    edge_type:
      input.edgeType === undefined || input.edgeType === null
        ? String(existing.edge_type ?? '')
        : String(input.edgeType),
    label:
      input.label === undefined || input.label === null ? opt(existing.label) : String(input.label),
    data_json:
      input.dataJson === undefined || input.dataJson === null
        ? opt(existing.data_json)
        : String(input.dataJson),
    created_at: String(existing.created_at ?? ''),
    updated_at: nowRfc3339(),
  };
  upsertEdge(row);
  return toEdge(row);
}

/** `org_canvas_edge_delete` —— 删一条边。 */
export function orgCanvasEdgeDelete(args: Record<string, unknown>): void {
  getMainDb().prepare('DELETE FROM org_canvas_edges WHERE id = ?').run(String(args.id ?? ''));
}

/* ---------------------------------------------------------- save_all */

/**
 * `org_canvas_save_all` —— 保存整张画布的**快照**。
 *
 * ⭐ 语义：**先删该 org 的旧边与旧节点，再写当前快照** ⇒ 幂等
 *   （不会因为反复保存而累积重复行 —— 那正是原 bug 的另一半）。
 */
export function orgCanvasSaveAll(args: Record<string, unknown>): OrgCanvasSaveAllResponse {
  const input = (args.input ?? args) as Record<string, unknown>;
  const orgId = String(input.orgId ?? '');
  const nodes = Array.isArray(input.nodes) ? (input.nodes as Array<Record<string, unknown>>) : [];
  const edges = Array.isArray(input.edges) ? (input.edges as Array<Record<string, unknown>>) : [];
  const now = nowRfc3339();
  const db = getMainDb();

  // 先删旧数据（⭐ 边先删：边引用节点）
  db.prepare('DELETE FROM org_canvas_edges WHERE org_id = ?').run(orgId);
  db.prepare('DELETE FROM org_canvas_nodes WHERE org_id = ?').run(orgId);

  for (const node of nodes) {
    upsertNode({
      id: resolveId(node.id),
      org_id: orgId,
      employee_id: opt(node.employeeId),
      position_x: num(node.positionX),
      position_y: num(node.positionY),
      data_json: opt(node.dataJson),
      created_at: now,
      updated_at: now,
    });
  }
  for (const edge of edges) {
    upsertEdge({
      id: resolveId(edge.id),
      org_id: orgId,
      source_id: String(edge.sourceId ?? ''),
      target_id: String(edge.targetId ?? ''),
      edge_type:
        edge.edgeType === undefined || edge.edgeType === null
          ? 'hierarchy'
          : String(edge.edgeType),
      label: opt(edge.label),
      data_json: opt(edge.dataJson),
      created_at: now,
      updated_at: now,
    });
  }

  return { nodeCount: nodes.length, edgeCount: edges.length };
}
