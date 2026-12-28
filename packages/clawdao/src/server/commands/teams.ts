/**
 * 团队族 + 组织模板导入导出的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 覆盖 4 条命令：
 * `team_create` · `team_list` · `org_export_template` · `org_import_template`
 *
 * ## ⭐ 这条族此前**从未工作过**（两种形态都坏）
 *
 * Rust 侧**没有** `team_*` / `org_*_template` 命令 ⇒ 桌面端同样找不到实现。
 *
 * ## 契约（前端 `packages/web/src/orgs/org-manager.ts`）
 *
 * ```ts
 * invoke<Team>('team_create', { input: { orgId, name, description?, templateId?, employeeIds? } });
 * invoke<Team[]>('team_list', { orgId });
 * invoke<object>('org_export_template', { orgId });
 * invoke<Organization>('org_import_template', { data });
 * ```
 *
 * ⚠️ `Team` 的字段是 **camelCase**（`orgId` / `templateId` / `employeeIds` /
 *   `createdAt` / `updatedAt`）—— 数据库列是 snake_case，**转换只发生在这一层**。
 *
 * ## 存储：`teams` 表
 *
 * ⭐ `teams` 表**早就存在**（建表语句在共享 schema 里），但 Rust 侧从没用过，
 *   且**缺 `employee_ids` 列** ⇒ 2026-10-22 在 Rust 迁移里补了这一列
 *   （`ALTER TABLE teams ADD COLUMN employee_ids TEXT`，可空 ⇒ 旧库安全），
 *   那条 `ALTER` 现在就在共享 `.sql` 里（`packages/clawdao/migrations/`）
 *   ⇒ **schema 只有一份**（Rust 侧 DDL 已于 plan 076 W6 退役）。
 */

import { randomUUID } from 'crypto';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';
import { orgCreate, type OrgResponse } from './org';
import { employeeList } from './employee';

/* ------------------------------------------------------------------ 类型 */

/** 前端 `Team`（`packages/shared-types/src/v2/org.types.ts`）。 */
export interface Team {
  id: string;
  orgId: string;
  name: string;
  description?: string;
  templateId?: string;
  employeeIds: string[];
  createdAt: string;
  updatedAt: string;
}

/** 前端 `team_create` 的 `input`。 */
export interface CreateTeamInput {
  orgId: string;
  name: string;
  description?: string;
  templateId?: string;
  employeeIds?: string[];
}

/** `org_export_template` 的产物（一个可再导入的快照）。 */
export interface OrgTemplateExport {
  version: 1;
  exportedAt: string;
  org: {
    id: string;
    name: string;
    description?: string;
    logoUrl?: string;
  };
  employees: unknown[];
  teams: Team[];
}

/** 数据库行（snake_case）。 */
interface TeamRow {
  id: string;
  org_id: string;
  name: string;
  description: string | null;
  template_id: string | null;
  created_at: string;
  updated_at: string;
  employee_ids: string | null;
}

function toTeam(row: TeamRow): Team {
  return {
    id: row.id,
    orgId: row.org_id,
    name: row.name,
    description: row.description ?? undefined,
    templateId: row.template_id ?? undefined,
    // ⭐ `employee_ids` 存的是 JSON 数组字符串；坏数据 ⇒ 空数组（不许抛错）
    employeeIds: parseIds(row.employee_ids),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseIds(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------ 命令实现 */

/** `team_create` —— 建一个团队。 */
export function teamCreate(args: Record<string, unknown>): Team {
  const input = (args.input ?? {}) as CreateTeamInput;
  const orgId = String(input.orgId ?? '').trim();
  const name = String(input.name ?? '').trim();
  if (orgId.length === 0) {
    throw new Error('orgId 不能为空');
  }
  if (name.length === 0) {
    throw new Error('团队名不能为空');
  }
  const id = randomUUID();
  const ts = nowRfc3339();
  const employeeIds = Array.isArray(input.employeeIds)
    ? input.employeeIds.filter((x): x is string => typeof x === 'string')
    : [];
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO teams
         (id, org_id, name, description, template_id, created_at, updated_at, employee_ids)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      orgId,
      name,
      input.description ?? null,
      input.templateId ?? null,
      ts,
      ts,
      JSON.stringify(employeeIds),
    );
  return {
    id,
    orgId,
    name,
    description: input.description,
    templateId: input.templateId,
    employeeIds,
    createdAt: ts,
    updatedAt: ts,
  };
}

/** `team_list` —— 列出某个组织的团队。 */
export function teamList(args: Record<string, unknown>): Team[] {
  const orgId = String(args.orgId ?? '');
  const rows = getMainDb()
    .prepare(
      `SELECT id, org_id, name, description, template_id, created_at, updated_at, employee_ids
         FROM teams WHERE org_id = ? ORDER BY created_at DESC`,
    )
    .all(orgId) as unknown as TeamRow[];
  return rows.map(toTeam);
}

/**
 * `org_export_template` —— 导出一个组织快照（组织 + 员工 + 团队）。
 *
 * ⭐ 导出的是**数据**，不含 id 的复用 ⇒ 导入时**重新分配 id**
 *   （否则会覆盖同 id 的现有组织）。
 */
export function orgExportTemplate(args: Record<string, unknown>): OrgTemplateExport {
  const orgId = String(args.orgId ?? '');
  const orgRow = getMainDb()
    .prepare(
      `SELECT id, name, description, logo_url FROM organizations WHERE id = ?`,
    )
    .get(orgId) as unknown as
    | { id: string; name: string; description: string | null; logo_url: string | null }
    | undefined;
  if (!orgRow) {
    throw new Error(`组织不存在：${orgId}`);
  }
  return {
    version: 1,
    exportedAt: nowRfc3339(),
    org: {
      id: orgRow.id,
      name: orgRow.name,
      description: orgRow.description ?? undefined,
      logoUrl: orgRow.logo_url ?? undefined,
    },
    employees: employeeList({ orgId }),
    teams: teamList({ orgId }),
  };
}

/**
 * `org_import_template` —— 从一个快照**新建**组织。
 *
 * ⭐ 语义是「导入成**新**组织」而不是「覆盖现有组织」：
 *   前端 `OrgManager.importTemplate(data)` 返回一个 `Organization`
 *   ⇒ 调用方期待的是「导入完了，拿到新组织」。
 * ⇒ 组织 id 重新分配；员工与团队**暂不导入**（它们的字段映射依赖
 *   `employees` 表的 52 列，跨版本导入需要单独的映射表 —— 见 plan 076 §3.6 登记）。
 */
export function orgImportTemplate(args: Record<string, unknown>): OrgResponse {
  const data = (args.data ?? {}) as Partial<OrgTemplateExport> & {
    name?: string;
    org?: { name?: string; description?: string; logoUrl?: string };
  };
  const name = String(data.org?.name ?? data.name ?? '').trim();
  if (name.length === 0) {
    throw new Error('导入的数据缺少组织名');
  }
  return orgCreate({
    input: {
      name,
      description: data.org?.description ?? null,
      logoUrl: data.org?.logoUrl ?? null,
    },
  });
}
