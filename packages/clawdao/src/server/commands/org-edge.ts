/**
 * `org_edge_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/org_editor.rs`
 *
 * | 命令 | 说明 |
 * |---|---|
 * | `org_edge_create` | 建一条组织关系（`input: CreateOrgEdgeInput`） |
 * | `org_edge_list` | 按 `org_id` 列出（`created_at ASC`） |
 * | `org_edge_get` | 按 id 取一条（找不到 ⇒ 报错 `OrgEdge not found`） |
 * | `org_edge_update` | 改一条（**只能**改 edge_type / label / metadata） |
 * | `org_edge_delete` | 删一条 |
 *
 * ⭐ **字段名是 camelCase**（Rust 侧 `#[serde(rename_all = "camelCase")]`）。
 * ⭐ `metadata` 在**接口上是 JSON 值**、在**库里是 JSON 字符串**
 *   （Rust：`input.metadata.map(|v| v.to_string())`，读时 `serde_json::from_str`，
 *   **空串 ⇒ None**）。
 * ⭐ `org_edge_update` 用的是 `upsert`（不是 UPDATE）⇒ 整行覆盖。
 */

import { randomUUID } from 'crypto';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';

/**
 * Rust `CreateOrgEdgeInput`（**camelCase**）。
 *
 * ⭐ 权威来源是 `packages/shared-types/src/v2/org.types.ts` 的
 *   `CreateOrgEdgeInput`（前端类型与 Rust 的 `rename_all = "camelCase"` 一致）。
 */
export interface CreateOrgEdgeInput {
  orgId: string;
  sourceEmployeeId: string;
  targetEmployeeId: string;
  edgeType: string;
  label?: string | null;
  metadata?: unknown;
}

/** Rust `UpdateOrgEdgeInput`（**camelCase**）。 */
export interface UpdateOrgEdgeInput {
  id: string;
  edgeType?: string | null;
  label?: string | null;
  metadata?: unknown;
}

/** Rust `OrgEdgeResponse`（**camelCase**）。 */
export interface OrgEdgeResponse {
  id: string;
  orgId: string;
  sourceEmployeeId: string;
  targetEmployeeId: string;
  edgeType: string;
  label: string | null;
  metadata: unknown;
  createdAt: string;
  updatedAt: string;
}

function opt(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

function str(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

/** JSON 值 → 库里的字符串（`null` / `undefined` ⇒ NULL）。 */
function metadataToDb(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

/** 库里的字符串 → JSON 值（空串 ⇒ `null`，与 Rust 的 `and_then` 一致）。 */
function metadataFromDb(raw: string | null): unknown {
  if (raw === null || raw === undefined || raw === '') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function toResponse(r: Record<string, unknown>): OrgEdgeResponse {
  return {
    id: str(r.id),
    orgId: str(r.org_id),
    sourceEmployeeId: str(r.source_employee_id),
    targetEmployeeId: str(r.target_employee_id),
    edgeType: str(r.edge_type),
    label: opt(r.label),
    metadata: metadataFromDb(opt(r.metadata)),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

/** `org_edge_create` —— 建一条关系。 */
export function orgEdgeCreate(args: Record<string, unknown>): OrgEdgeResponse {
  const input = (args.input ?? {}) as CreateOrgEdgeInput;
  const id = randomUUID();
  const ts = nowRfc3339();
  const metadata = metadataToDb(input.metadata);
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO org_edges
         (id, org_id, source_employee_id, target_employee_id, edge_type, label, metadata,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      str(input.orgId),
      str(input.sourceEmployeeId),
      str(input.targetEmployeeId),
      str(input.edgeType),
      opt(input.label),
      metadata,
      ts,
      ts,
    );
  return {
    id,
    orgId: str(input.orgId),
    sourceEmployeeId: str(input.sourceEmployeeId),
    targetEmployeeId: str(input.targetEmployeeId),
    edgeType: str(input.edgeType),
    label: opt(input.label),
    metadata: metadataFromDb(metadata),
    createdAt: ts,
    updatedAt: ts,
  };
}

/** `org_edge_list` —— 按 org 列出（`created_at ASC`）。 */
export function orgEdgeList(args: Record<string, unknown>): OrgEdgeResponse[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM org_edges WHERE org_id = ? ORDER BY created_at ASC')
    .all(str(args.orgId)) as Array<Record<string, unknown>>;
  return rows.map(toResponse);
}

/** `org_edge_get` —— 按 id 取一条。 */
export function orgEdgeGet(args: Record<string, unknown>): OrgEdgeResponse {
  const row = getMainDb()
    .prepare('SELECT * FROM org_edges WHERE id = ?')
    .get(str(args.id)) as Record<string, unknown> | undefined;
  if (!row) throw new Error('OrgEdge not found');
  return toResponse(row);
}

/** `org_edge_update` —— 改一条（`upsert` ⇒ 整行覆盖）。 */
export function orgEdgeUpdate(args: Record<string, unknown>): OrgEdgeResponse {
  const input = (args.input ?? {}) as UpdateOrgEdgeInput;
  const id = str(input.id);
  const db = getMainDb();
  const existing = db.prepare('SELECT * FROM org_edges WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) throw new Error('OrgEdge not found');

  const ts = nowRfc3339();
  // ⭐ Rust 的 `.or(existing.x)`：没给就保留旧值。
  const edgeType =
    input.edgeType === undefined || input.edgeType === null
      ? str(existing.edge_type)
      : input.edgeType;
  const label =
    input.label === undefined || input.label === null ? opt(existing.label) : input.label;
  // ⭐ metadata 特殊：Rust 是 `input.metadata.map(to_string).or(existing.metadata)`
  //   ⇒ 给了就用新的（哪怕是空对象），没给才保留旧的。
  const metadata =
    input.metadata === undefined || input.metadata === null
      ? opt(existing.metadata)
      : metadataToDb(input.metadata);

  db.prepare(
    `INSERT OR REPLACE INTO org_edges
       (id, org_id, source_employee_id, target_employee_id, edge_type, label, metadata,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    str(existing.org_id),
    str(existing.source_employee_id),
    str(existing.target_employee_id),
    edgeType,
    label,
    metadata,
    str(existing.created_at),
    ts,
  );

  return {
    id,
    orgId: str(existing.org_id),
    sourceEmployeeId: str(existing.source_employee_id),
    targetEmployeeId: str(existing.target_employee_id),
    edgeType: edgeType,
    label: opt(label),
    metadata: metadataFromDb(opt(metadata)),
    createdAt: str(existing.created_at),
    updatedAt: ts,
  };
}

/** `org_edge_delete` —— 删一条。 */
export function orgEdgeDelete(args: Record<string, unknown>): void {
  getMainDb().prepare('DELETE FROM org_edges WHERE id = ?').run(str(args.id));
}
