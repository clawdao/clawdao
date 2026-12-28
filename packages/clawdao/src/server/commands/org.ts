/**
 * `org_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/org.rs`
 *
 * | 命令 | Rust | sidecar |
 * |---|---|---|
 * | `org_create` | `input: CreateOrgInput` → `OrgResponse` | 同 |
 * | `org_get` | `id: String` → `OrgResponse`（找不到 ⇒ 报错） | 同 |
 * | `org_list` | → `Vec<OrgResponse>`（`ORDER BY created_at DESC`） | 同 |
 * | `org_update` | `input: UpdateOrgInput` → `OrgResponse` | 同 |
 * | `org_delete` | `id: String` → `()` | 同 |
 *
 * ⭐ **字段名是 camelCase**（Rust 侧 `#[serde(rename_all = "camelCase")]`）
 *   —— 数据库列是 snake_case，**转换只发生在这一层**。
 *
 * ⭐ **「没给就保留原值」的语义**（`org_update`）：
 *   Rust 是 `input.description.or(existing.description)`
 *   ⇒ `null` / `undefined` / 缺省 ⇒ **保留数据库里的旧值**。
 *   ⭐ 这与「显式清空」不同 —— 前端想清空一个字段得传别的手段
 *   （这是 Rust 侧既有的语义，本实现**逐字照搬**，不擅自改进）。
 */

import { randomUUID } from 'crypto';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';

/** Rust `CreateOrgInput` 的逐字镜像（camelCase）。 */
export interface CreateOrgInput {
  name: string;
  description?: string | null;
  logoUrl?: string | null;
}

/** Rust `UpdateOrgInput` 的逐字镜像（camelCase）。 */
export interface UpdateOrgInput {
  id: string;
  name?: string | null;
  description?: string | null;
  logoUrl?: string | null;
}

/** Rust `OrgResponse` 的逐字镜像（camelCase）。 */
export interface OrgResponse {
  id: string;
  name: string;
  description: string | null;
  logoUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 数据库行（snake_case）。 */
interface OrgRow {
  id: string;
  name: string;
  description: string | null;
  logo_url: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * ⭐ `node:sqlite` **不接受 `undefined`**（只接受 null / number / string /
 *   bigint / Uint8Array）⇒ 传 `undefined` 会抛错。
 *   而 Rust 的 `Option<String>` 序列化后可能是 `null` **或**字段缺省
 *   ⇒ 这里统一把 `undefined` 归一成 `null`。
 */
function nullable(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

/** 当前时间（RFC3339）。 */
function now(): string {
  return nowRfc3339();
}

function toResponse(row: OrgRow): OrgResponse {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    logoUrl: row.logo_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** `org_create` —— 插入一条组织（Rust 用 `INSERT OR REPLACE`）。 */
export function orgCreate(args: Record<string, unknown>): OrgResponse {
  const input = (args.input ?? {}) as CreateOrgInput;
  if (typeof input.name !== 'string' || input.name.length === 0) {
    throw new Error('name 不能为空');
  }
  const id = randomUUID();
  const ts = now();
  const db = getMainDb();
  db.prepare(
    `INSERT OR REPLACE INTO organizations
       (id, name, description, logo_url, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, input.name, nullable(input.description), nullable(input.logoUrl), ts, ts);

  return {
    id,
    name: input.name,
    description: nullable(input.description),
    logoUrl: nullable(input.logoUrl),
    createdAt: ts,
    updatedAt: ts,
  };
}

/** `org_get` —— 按 id 取一条（找不到 ⇒ 报错，与 Rust 一致）。 */
export function orgGet(args: Record<string, unknown>): OrgResponse {
  const id = String(args.id ?? '');
  const row = getMainDb()
    .prepare(
      `SELECT id, name, description, logo_url, created_at, updated_at
         FROM organizations WHERE id = ?`,
    )
    .get(id) as unknown as OrgRow | undefined;
  if (!row) throw new Error('Organization not found');
  return toResponse(row);
}

/** `org_list` —— 全部组织（`created_at DESC`）。 */
export function orgList(): OrgResponse[] {
  const rows = getMainDb()
    .prepare(
      `SELECT id, name, description, logo_url, created_at, updated_at
         FROM organizations ORDER BY created_at DESC`,
    )
    .all() as unknown as OrgRow[];
  return rows.map(toResponse);
}

/** `org_delete` —— 删一条（删不存在的行**不报错**，与 Rust 一致）。 */
export function orgDelete(args: Record<string, unknown>): void {
  const id = String(args.id ?? '');
  getMainDb().prepare('DELETE FROM organizations WHERE id = ?').run(id);
}

/** `org_update` —— 改一条（找不到 ⇒ 报错，与 Rust 一致）。 */
export function orgUpdate(args: Record<string, unknown>): OrgResponse {
  const input = (args.input ?? {}) as UpdateOrgInput;
  const id = String(input.id ?? '');
  const db = getMainDb();

  const existing = db
    .prepare(
      `SELECT id, name, description, logo_url, created_at, updated_at
         FROM organizations WHERE id = ?`,
    )
    .get(id) as unknown as OrgRow | undefined;
  if (!existing) throw new Error('Organization not found');

  const ts = now();
  // ⭐ Rust 的 `.or(existing.x)` 语义：没给（null / undefined）就保留旧值。
  const name = input.name === undefined || input.name === null ? existing.name : input.name;
  const description =
    input.description === undefined || input.description === null
      ? existing.description
      : input.description;
  const logoUrl =
    input.logoUrl === undefined || input.logoUrl === null ? existing.logo_url : input.logoUrl;

  db.prepare(
    `UPDATE organizations SET
       name = ?, description = ?, logo_url = ?, updated_at = ?
     WHERE id = ?`,
  ).run(name, description, logoUrl, ts, id);

  return {
    id,
    name,
    description: nullable(description),
    logoUrl: nullable(logoUrl),
    createdAt: existing.created_at,
    updatedAt: ts,
  };
}
