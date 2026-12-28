/**
 * `template_*` 族命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 覆盖 4 条命令：`template_list` · `template_create` ·
 * `template_update` · `template_delete`
 *
 * ## ⭐ 这条族此前**从未工作过**（两种形态都坏）
 *
 * Rust 侧**没有** `template_*` 命令 ⇒ 桌面端 `invoke()` 同样找不到实现
 * ⇒ 前端 `features/preset-library/` 这个「组织模板库」一直是空的。
 *
 * ⚠️ **文件名不是 `templates.ts`** —— 那个名字已经被「员工模板」占用
 *   （`employeeTemplateWrite` / `employeeTemplateRead` / `localTemplateList`）。
 *   ⭐ 同名文件会**互相覆盖** ⇒ 2026-10-22 真的踩过一次
 *   （覆盖后 registry 里 `employee_template_write` 的 handler 变成 undefined）。
 *
 * ## 契约（前端 `features/preset-library/types.ts`）
 *
 * ```ts
 * interface Template {
 *   id: string; name: string; description?: string;
 *   type: 'agent' | 'organization' | 'mixed';
 *   sourcePresetId?: string; sourceAgentId?: string;
 *   configuration: Record<string, unknown>;
 *   isBuiltIn: boolean; tags: string[]; usageCount: number;
 *   createdAt: string; updatedAt: string;
 * }
 * ```
 *
 * ⚠️ 字段是 **camelCase** —— 没有 Rust 实现可比对 ⇒ **前端类型就是权威**。
 *
 * ## 存储
 *
 * `~/.clawdao/templates.json`（原子写）⇒ 见 `src/json-store.ts` 的理由。
 */

import { randomUUID } from 'crypto';
import { join } from 'path';

import { readJsonArray, writeJsonArray } from '../json-store';
import { getClawdaoConfigHome } from '../paths';
import { nowRfc3339 } from '../time';

/* ------------------------------------------------------------------ 类型 */

/** 前端 `Template`。 */
export interface Template {
  id: string;
  name: string;
  description?: string;
  type: 'agent' | 'organization' | 'mixed';
  sourcePresetId?: string;
  sourceAgentId?: string;
  configuration: Record<string, unknown>;
  isBuiltIn: boolean;
  tags: string[];
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

/** 前端 `CreateTemplateInput`。 */
export interface CreateTemplateInput {
  name: string;
  description?: string;
  type: Template['type'];
  sourcePresetId?: string;
  sourceAgentId?: string;
  configuration: Record<string, unknown>;
  tags?: string[];
}

/** 前端 `UpdateTemplateInput` 的 `updates` 部分。 */
export type UpdateTemplateFields = Partial<Omit<Template, 'id' | 'createdAt'>>;

/** 模板存储文件（测试可覆盖，避免污染真实 `~/.clawdao`）。 */
let storeOverride: string | null = null;

function storePath(): string {
  return storeOverride ?? join(getClawdaoConfigHome(), 'templates.json');
}

/** 测试用：换存储位置。 */
export function __setTemplateStorePathForTests(p: string | null): void {
  storeOverride = p;
}

/* ------------------------------------------------------------ 命令实现 */

/** `template_list` —— 列出全部模板。 */
export function templateList(): Template[] {
  return readJsonArray<Template>(storePath());
}

/** `template_create` —— 新建一个模板。 */
export function templateCreate(args: Record<string, unknown>): Template {
  const input = (args.input ?? {}) as CreateTemplateInput;
  const name = String(input.name ?? '').trim();
  if (name.length === 0) {
    throw new Error('模板名不能为空');
  }
  const type = input.type ?? 'mixed';
  if (type !== 'agent' && type !== 'organization' && type !== 'mixed') {
    throw new Error(`模板类型非法：${String(input.type)}`);
  }
  const now = nowRfc3339();
  const tpl: Template = {
    id: randomUUID(),
    name,
    description: input.description,
    type,
    sourcePresetId: input.sourcePresetId,
    sourceAgentId: input.sourceAgentId,
    configuration: input.configuration ?? {},
    // ⭐ 新建的永远不是内置模板（内置的只能由安装流程写入）
    isBuiltIn: false,
    tags: Array.isArray(input.tags) ? [...input.tags] : [],
    usageCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  const all = readJsonArray<Template>(storePath());
  all.push(tpl);
  writeJsonArray(storePath(), all);
  return tpl;
}

/** `template_update` —— 更新一个模板。 */
export function templateUpdate(args: Record<string, unknown>): Template {
  const id = String(args.id ?? '');
  const updates = (args.updates ?? {}) as UpdateTemplateFields;
  const all = readJsonArray<Template>(storePath());
  const idx = all.findIndex((t) => t.id === id);
  if (idx === -1) {
    throw new Error(`模板不存在：${id}`);
  }
  const prev = all[idx];
  const next: Template = {
    ...prev,
    ...updates,
    // ⭐ 这两个字段**不许**被 updates 改掉（id 是主键、createdAt 是事实）
    id: prev.id,
    createdAt: prev.createdAt,
    isBuiltIn: updates.isBuiltIn ?? prev.isBuiltIn,
    tags: Array.isArray(updates.tags) ? [...updates.tags] : prev.tags,
    configuration: updates.configuration ?? prev.configuration,
    updatedAt: nowRfc3339(),
  };
  all[idx] = next;
  writeJsonArray(storePath(), all);
  return next;
}

/** `template_delete` —— 删一个模板。 */
export function templateDelete(args: Record<string, unknown>): void {
  const id = String(args.id ?? '');
  const all = readJsonArray<Template>(storePath());
  const idx = all.findIndex((t) => t.id === id);
  if (idx === -1) {
    // 幂等：删不存在的模板**不算错误**（前端 `deleteTemplate` 依赖这点）
    return;
  }
  all.splice(idx, 1);
  writeJsonArray(storePath(), all);
}
