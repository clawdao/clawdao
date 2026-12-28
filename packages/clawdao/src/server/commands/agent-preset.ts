/**
 * `agent_preset_*` 与 `gpu_vram_info` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/agent_preset.rs` + `commands/gpu.rs`
 *
 * ⭐ 字段命名：**camelCase**（Rust 侧三个 struct 都带 `rename_all = "camelCase"`）。
 *
 * ⭐ `skills` / `tools` / `mcp_servers` 在**接口上是字符串数组**、
 *   在**库里是 JSON 字符串**（Rust：`to_json_str` 写、`parse_str_vec` 读，
 *   **空串 ⇒ None**、解析失败 ⇒ None）。
 *
 * ⭐ `list_agent_presets` 的排序**分两种**：
 *   - 给了 `category` ⇒ `ORDER BY created_at ASC`
 *   - 没给 ⇒ `ORDER BY is_built_in DESC, created_at ASC`（内置模板排前面）
 */

import { randomUUID } from 'crypto';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';

/* ------------------------------------------------------------------ 类型 */

/** Rust `CreateAgentPresetInput`（camelCase）。 */
export interface CreateAgentPresetInput {
  name: string;
  description?: string | null;
  category: string;
  icon: string;
  color: string;
  roleTitle?: string | null;
  roleGoal?: string | null;
  roleBackstory?: string | null;
  skills?: string[] | null;
  tools?: string[] | null;
  mcpServers?: string[] | null;
  systemPrompt?: string | null;
  personality?: string | null;
  identityMode?: string | null;
  memoryMode?: string | null;
  temperature?: number | null;
  maxTokens?: number | null;
  isBuiltIn: boolean;
}

/** Rust `UpdateAgentPresetInput`（camelCase）。 */
export interface UpdateAgentPresetInput extends Partial<CreateAgentPresetInput> {
  id: string;
}

/** Rust `AgentPresetResponse`（camelCase）。 */
export interface AgentPresetResponse {
  id: string;
  name: string;
  description: string | null;
  category: string;
  icon: string;
  color: string;
  roleTitle: string | null;
  roleGoal: string | null;
  roleBackstory: string | null;
  skills: string[] | null;
  tools: string[] | null;
  mcpServers: string[] | null;
  systemPrompt: string | null;
  personality: string | null;
  identityMode: string | null;
  memoryMode: string | null;
  temperature: number | null;
  maxTokens: number | null;
  isBuiltIn: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Rust `GpuVramInfo`（camelCase；但字段本身都是单词 ⇒ 形状相同）。 */
export interface GpuVramInfo {
  total: number;
  available: number;
  used: number;
}

/* ------------------------------------------------------------- 内部工具 */

function opt(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

function str(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

function optNum(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

type Row = Record<string, string | number | null>;

/** Rust `to_json_str`：`Option<Vec<String>>` ⇒ JSON 字符串（None ⇒ NULL）。 */
function toJsonStr(v: string[] | null | undefined): string | null {
  if (v === undefined || v === null) return null;
  return JSON.stringify(v);
}

/** Rust `parse_str_vec`：**空串 ⇒ None**，解析失败 ⇒ None。 */
function parseStrVec(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw);
  if (s.length === 0) return null;
  try {
    const parsed = JSON.parse(s);
    return Array.isArray(parsed) ? (parsed as string[]) : null;
  } catch {
    return null;
  }
}

function toResponse(r: Row): AgentPresetResponse {
  return {
    id: str(r.id),
    name: str(r.name),
    description: opt(r.description),
    category: str(r.category),
    icon: str(r.icon),
    color: str(r.color),
    roleTitle: opt(r.role_title),
    roleGoal: opt(r.role_goal),
    roleBackstory: opt(r.role_backstory),
    skills: parseStrVec(r.skills),
    tools: parseStrVec(r.tools),
    mcpServers: parseStrVec(r.mcp_servers),
    systemPrompt: opt(r.system_prompt),
    personality: opt(r.personality),
    identityMode: opt(r.identity_mode),
    memoryMode: opt(r.memory_mode),
    temperature: optNum(r.temperature),
    maxTokens: optNum(r.max_tokens),
    isBuiltIn: Number(r.is_built_in ?? 0) !== 0,
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

const PRESET_COLUMNS = [
  'id',
  'name',
  'description',
  'category',
  'icon',
  'color',
  'role_title',
  'role_goal',
  'role_backstory',
  'skills',
  'tools',
  'mcp_servers',
  'system_prompt',
  'personality',
  'identity_mode',
  'memory_mode',
  'temperature',
  'max_tokens',
  'is_built_in',
  'created_at',
  'updated_at',
];

function upsertPreset(row: Row): void {
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO agent_presets (${PRESET_COLUMNS.join(', ')}) ` +
        `VALUES (${PRESET_COLUMNS.map(() => '?').join(', ')})`,
    )
    .run(...(PRESET_COLUMNS.map((c) => row[c] ?? null) as never[]));
}

/* ------------------------------------------------------------ 命令实现 */

/** `agent_preset_create` —— 建一个模板。 */
export function agentPresetCreate(args: Record<string, unknown>): AgentPresetResponse {
  const input = args.input;
  if (!input || typeof input !== 'object') throw new Error('missing field input');
  const typed = input as CreateAgentPresetInput;
  const id = randomUUID();
  const now = nowRfc3339();

  const row: Row = {
    id,
    name: str(typed.name),
    description: opt(typed.description),
    category: str(typed.category),
    icon: str(typed.icon),
    color: str(typed.color),
    role_title: opt(typed.roleTitle),
    role_goal: opt(typed.roleGoal),
    role_backstory: opt(typed.roleBackstory),
    skills: toJsonStr(typed.skills),
    tools: toJsonStr(typed.tools),
    mcp_servers: toJsonStr(typed.mcpServers),
    system_prompt: opt(typed.systemPrompt),
    personality: opt(typed.personality),
    identity_mode: opt(typed.identityMode),
    memory_mode: opt(typed.memoryMode),
    temperature: optNum(typed.temperature),
    max_tokens: optNum(typed.maxTokens),
    is_built_in: typed.isBuiltIn ? 1 : 0,
    created_at: now,
    updated_at: now,
  };
  upsertPreset(row);
  return toResponse(row);
}

/** `agent_preset_list` —— 列出模板（给了 category 只列该分类）。 */
export function agentPresetList(args: Record<string, unknown>): AgentPresetResponse[] {
  const category = opt(args.category);
  const db = getMainDb();
  const rows = (
    category
      ? db
          .prepare('SELECT * FROM agent_presets WHERE category = ? ORDER BY created_at ASC')
          .all(category)
      : db
          .prepare('SELECT * FROM agent_presets ORDER BY is_built_in DESC, created_at ASC')
          .all()
  ) as Row[];
  return rows.map(toResponse);
}

/** `agent_preset_get` —— 按 id 取一个。 */
export function agentPresetGet(args: Record<string, unknown>): AgentPresetResponse {
  const row = getMainDb()
    .prepare('SELECT * FROM agent_presets WHERE id = ?')
    .get(str(args.id)) as Row | undefined;
  if (!row) throw new Error('AgentPreset not found');
  return toResponse(row);
}

/** `agent_preset_update` —— 改一个（没传的字段保留旧值）。 */
export function agentPresetUpdate(args: Record<string, unknown>): AgentPresetResponse {
  const input = args.input;
  if (!input || typeof input !== 'object') throw new Error('missing field input');
  const typed = input as UpdateAgentPresetInput;
  const id = str(typed.id);
  const db = getMainDb();
  const existing = db.prepare('SELECT * FROM agent_presets WHERE id = ?').get(id) as
    | Row
    | undefined;
  if (!existing) throw new Error('AgentPreset not found');

  const now = nowRfc3339();
  const row: Row = {
    id,
    name: typed.name ?? str(existing.name),
    description:
      typed.description === undefined || typed.description === null
        ? opt(existing.description)
        : String(typed.description),
    category: typed.category ?? str(existing.category),
    icon: typed.icon ?? str(existing.icon),
    color: typed.color ?? str(existing.color),
    role_title:
      typed.roleTitle === undefined || typed.roleTitle === null
        ? opt(existing.role_title)
        : String(typed.roleTitle),
    role_goal:
      typed.roleGoal === undefined || typed.roleGoal === null
        ? opt(existing.role_goal)
        : String(typed.roleGoal),
    role_backstory:
      typed.roleBackstory === undefined || typed.roleBackstory === null
        ? opt(existing.role_backstory)
        : String(typed.roleBackstory),
    // ⭐ 数组类字段：`Some(v)` ⇒ 用新的；`None` ⇒ 保留旧的（Rust 的 `.or(existing)`）。
    skills: toJsonStr(typed.skills) ?? opt(existing.skills),
    tools: toJsonStr(typed.tools) ?? opt(existing.tools),
    mcp_servers: toJsonStr(typed.mcpServers) ?? opt(existing.mcp_servers),
    system_prompt:
      typed.systemPrompt === undefined || typed.systemPrompt === null
        ? opt(existing.system_prompt)
        : String(typed.systemPrompt),
    personality:
      typed.personality === undefined || typed.personality === null
        ? opt(existing.personality)
        : String(typed.personality),
    identity_mode:
      typed.identityMode === undefined || typed.identityMode === null
        ? opt(existing.identity_mode)
        : String(typed.identityMode),
    memory_mode:
      typed.memoryMode === undefined || typed.memoryMode === null
        ? opt(existing.memory_mode)
        : String(typed.memoryMode),
    temperature:
      typed.temperature === undefined || typed.temperature === null
        ? optNum(existing.temperature)
        : optNum(typed.temperature),
    max_tokens:
      typed.maxTokens === undefined || typed.maxTokens === null
        ? optNum(existing.max_tokens)
        : optNum(typed.maxTokens),
    is_built_in:
      typed.isBuiltIn === undefined || typed.isBuiltIn === null
        ? Number(existing.is_built_in ?? 0)
        : typed.isBuiltIn
          ? 1
          : 0,
    created_at: str(existing.created_at),
    updated_at: now,
  };
  upsertPreset(row);
  return toResponse(row);
}

/** `agent_preset_delete` —— 删一个。 */
export function agentPresetDelete(args: Record<string, unknown>): void {
  getMainDb().prepare('DELETE FROM agent_presets WHERE id = ?').run(str(args.id));
}

/**
 * `gpu_vram_info` —— GPU 显存信息。
 *
 * ⭐ Rust 侧**恒返回 `None`**（v1 不做平台探测：macOS 走 IOKit、
 *   Windows 走 DXGI、Linux 走 nvidia 驱动 —— 都「Deferred」）。
 *   ⇒ 这里逐字照搬：返回 `null`。
 */
export function gpuVramInfo(): GpuVramInfo | null {
  return null;
}
