/**
 * `employee_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 这是整个仓里**字段最多**的一个族（employees 表 52 列）
 *
 * ## ⭐ 三处必须逐字照搬的语义
 *
 * 1. **新建时的默认值**（Rust `input.x.or(Some("".to_string()))` 等）：
 *    - 普通字符串 ⇒ 没传就存 **空串**（不是 NULL）
 *    - JSON 字段 ⇒ 没传就存 **"[]"**（数组类）/ **"{}"**（对象类）
 *    - `status` ⇒ 固定 `"created"`；`embedding_model` 之类另有默认值
 * 2. **更新时的合并规则**（`input.x.or(existing.x)`）：
 *    - 没传（`null` / 缺省）⇒ **保留旧值**
 *    - `tool_access` 传了**空串** ⇒ 也算「没传」（`.filter(|s| !s.is_empty())`）
 *    - ⚠️ `is_fallback` / `can_delegate` / `can_escalate` 传 `false` 是
 *      **显式取值** ⇒ 必须保留（`Option::or` 取第一个 `Some`，`false` 也是 `Some`）
 * 3. **读回时 JSON 列要解析成值**（`parse_opt`：空串 ⇒ `null`，解析失败 ⇒ `null`）
 *
 * ⭐ 字段命名：**record 是 snake_case，接口是 camelCase**
 *   （`EmployeeResponse` 带 `#[serde(rename_all = "camelCase")]`）。
 */

import { randomUUID } from 'crypto';
import { existsSync, rmSync } from 'fs';
import { join } from 'path';

import { getMainDb } from '../db';
import { parseOptJson } from '../json-utils';
import { getClawdaoAppDataDir } from '../paths';
import { nowRfc3339 } from '../time';

/* ------------------------------------------------------------------ 类型 */

/** Rust `CreateEmployeeInput`（camelCase）。 */
export interface CreateEmployeeInput {
  name: string;
  title?: string | null;
  role: string;
  department?: string | null;
  orgId: string;
  agentId?: string | null;
  avatarType: string;
  avatarModelUrl?: string | null;
  avatarModelFilePath?: string | null;
  avatarParams?: unknown;
  voiceProvider?: string | null;
  voiceId?: string | null;
  ttsSpeed?: number | null;
  ttsPitch?: number | null;
  sttProvider?: string | null;
  modelProvider?: string | null;
  modelName?: string | null;
  systemPrompt?: string | null;
  personality?: string | null;
  capabilities?: unknown;
  knowledgeBaseIds?: unknown;
  stageId?: string | null;
  channels?: unknown;
  bio?: string | null;
  greeting?: string | null;
  description?: string | null;
  tags?: unknown;
  exampleDialogs?: string | null;
  firstMessage?: string | null;
  creatorNotes?: string | null;
  temperature?: number | null;
  maxTokens?: number | null;
  extensions?: unknown;
  roleTitle?: string | null;
  roleGoal?: string | null;
  roleBackstory?: string | null;
  icon?: string | null;
  color?: string | null;
  category?: string | null;
  skills?: unknown;
  tools?: unknown;
  mcpServers?: unknown;
  identityMode?: string | null;
  memoryMode?: string | null;
  isFallback?: boolean | null;
  toolAccess?: string | null;
  canDelegate?: boolean | null;
  canEscalate?: boolean | null;
  /** v1.0.32 / plan 071 W3 —— 员工的「已安装应用关联」（只存引用）。 */
  appLinks?: unknown;
  /** v1.0.32 / plan 071 W3 —— 并发闸门（053 §3.4 的真值来源）。 */
  maxConcurrentTasks?: number | null;
  /** v1.0.32 / plan 071 W3 —— 满了能不能排队。 */
  canRequestScaling?: boolean | null;
}

/** Rust `UpdateEmployeeInput`（camelCase）。 */
export interface UpdateEmployeeInput extends Partial<CreateEmployeeInput> {
  id: string;
  status?: string | null;
}

/** Rust `EmployeeResponse`（camelCase）。 */
export interface EmployeeResponse {
  id: string;
  name: string;
  title: string | null;
  role: string;
  department: string | null;
  orgId: string;
  status: string;
  agentId: string | null;
  avatarType: string;
  avatarModelUrl: string | null;
  avatarModelFilePath: string | null;
  avatarParams: unknown;
  voiceProvider: string | null;
  voiceId: string | null;
  ttsSpeed: number | null;
  ttsPitch: number | null;
  sttProvider: string | null;
  modelProvider: string | null;
  modelName: string | null;
  systemPrompt: string | null;
  personality: string | null;
  capabilities: unknown;
  knowledgeBaseIds: unknown;
  stageId: string | null;
  channels: unknown;
  bio: string | null;
  greeting: string | null;
  description: string | null;
  tags: unknown;
  exampleDialogs: string | null;
  firstMessage: string | null;
  creatorNotes: string | null;
  temperature: number | null;
  maxTokens: number | null;
  extensions: unknown;
  roleTitle: string | null;
  roleGoal: string | null;
  roleBackstory: string | null;
  icon: string | null;
  color: string | null;
  category: string | null;
  skills: unknown;
  tools: unknown;
  mcpServers: unknown;
  identityMode: string | null;
  memoryMode: string | null;
  isFallback: boolean | null;
  toolAccess: string | null;
  canDelegate: boolean | null;
  canEscalate: boolean | null;
  /** v1.0.32 / plan 071 W3 —— 已安装应用关联（plan 052 D-4，此前**根本读不到**）。 */
  appLinks: unknown;
  /** v1.0.32 / plan 071 W3 —— 并发闸门。 */
  maxConcurrentTasks: number | null;
  /** v1.0.32 / plan 071 W3 —— 满了能不能排队。 */
  canRequestScaling: boolean | null;
  createdAt: string;
  updatedAt: string;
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

function optBool(value: unknown): boolean | null {
  if (value === undefined || value === null) return null;
  return value !== 0 && value !== '0' && value !== false;
}

/** JSON 值 → 库里的字符串（`null` / `undefined` ⇒ NULL）。 */
function jsonToDb(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

/** SQLite 能绑的值类型（node:sqlite 的 `SQLInputValue`）。 */
type SqlValue = string | number | bigint | null | Uint8Array;

/** 库里的一行（snake_case）。 */
type Row = Record<string, SqlValue>;

function toResponse(r: Row): EmployeeResponse {
  return {
    id: str(r.id),
    name: str(r.name),
    title: opt(r.title),
    role: str(r.role),
    department: opt(r.department),
    orgId: str(r.org_id),
    status: str(r.status),
    agentId: opt(r.agent_id),
    avatarType: str(r.avatar_type),
    avatarModelUrl: opt(r.avatar_model_url),
    avatarModelFilePath: opt(r.avatar_model_file_path),
    avatarParams: parseOptJson(r.avatar_params),
    voiceProvider: opt(r.voice_provider),
    voiceId: opt(r.voice_id),
    ttsSpeed: optNum(r.tts_speed),
    ttsPitch: optNum(r.tts_pitch),
    sttProvider: opt(r.stt_provider),
    modelProvider: opt(r.model_provider),
    modelName: opt(r.model_name),
    systemPrompt: opt(r.system_prompt),
    personality: opt(r.personality),
    capabilities: parseOptJson(r.capabilities),
    knowledgeBaseIds: parseOptJson(r.knowledge_base_ids),
    stageId: opt(r.stage_id),
    channels: parseOptJson(r.channels),
    bio: opt(r.bio),
    greeting: opt(r.greeting),
    description: opt(r.description),
    tags: parseOptJson(r.tags),
    exampleDialogs: opt(r.example_dialogs),
    firstMessage: opt(r.first_message),
    creatorNotes: opt(r.creator_notes),
    temperature: optNum(r.temperature),
    maxTokens: optNum(r.max_tokens),
    extensions: parseOptJson(r.extensions),
    roleTitle: opt(r.role_title),
    roleGoal: opt(r.role_goal),
    roleBackstory: opt(r.role_backstory),
    icon: opt(r.icon),
    color: opt(r.color),
    category: opt(r.category),
    skills: parseOptJson(r.skills),
    tools: parseOptJson(r.tools),
    mcpServers: parseOptJson(r.mcp_servers),
    identityMode: opt(r.identity_mode),
    memoryMode: opt(r.memory_mode),
    isFallback: optBool(r.is_fallback),
    toolAccess: opt(r.tool_access),
    canDelegate: optBool(r.can_delegate),
    canEscalate: optBool(r.can_escalate),
    // ⭐ v1.0.32 / plan 071 W3 —— 这三列**新增于 165_schema.sql**。
    //   此前 `appLinks` 在 UI 与传参里都有、但侧写**完全没有读写**
    //   ⇒ 勾了不落库 ⇒ 「员工常驻哪个应用」存不住 ⇒ 派工带不了 cwd。
    appLinks: parseOptJson(r.app_links),
    maxConcurrentTasks: optNum(r.max_concurrent_tasks),
    canRequestScaling: optBool(r.can_request_scaling),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

/** Rust `json_val_to_string`（JSON 值 ⇒ 字符串）。 */
function jsonValToString(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return null;
  }
}

/** 没传 ⇒ 空串（Rust 的 `.or(Some("".to_string()))`）。 */
function orEmpty(v: unknown): string {
  return v === undefined || v === null ? '' : String(v);
}

/** boolean ⇒ SQLite 的 0/1（Rust 侧 `bool` 列就是 INTEGER）。 */
function boolToDb(v: boolean | null | undefined): number | null {
  if (v === undefined || v === null) return null;
  return v ? 1 : 0;
}

/** 没传 ⇒ "[]"（JSON 数组类字段的默认值）。 */
function orEmptyArray(v: unknown): string {
  return jsonValToString(v) ?? '[]';
}

/** 没传 ⇒ "{}"（JSON 对象类字段的默认值）。 */
function orEmptyObject(v: unknown): string {
  return jsonValToString(v) ?? '{}';
}

/* ------------------------------------------------------------ 命令实现 */

/**
 * `employee_create` —— 建一个数字员工。
 *
 * ⭐ 52 个列（**不含** `promoted_at` ⇒ 走列默认值 NULL）。
 */
export function employeeCreate(args: Record<string, unknown>): EmployeeResponse {
  const input = (args.input ?? {}) as CreateEmployeeInput;
  const id = randomUUID();
  const now = nowRfc3339();

  // ⭐ 新建员工的**默认模型绑定 = 跟随 CEO**（两列空串、不存快照）。
  //   这里是服务端真值：不管入口是 redux thunk、裸 invoke、CEO 的
  //   `create_employee` 工具还是组织模板，没指定引擎就落两个空串。
  //   ⚠「有模型名、没引擎」是半吊子 pin（跟不了 CEO 也解析不到模型）
  //   ⇒ 引擎为空时模型名一律清掉。
  const modelProvider = str(input.modelProvider).trim();
  const modelName = modelProvider ? str(input.modelName) : '';

  const row: Row = {
    id,
    name: str(input.name),
    title: orEmpty(input.title),
    role: str(input.role),
    department: orEmpty(input.department),
    org_id: str(input.orgId),
    status: 'created',
    agent_id: opt(input.agentId),
    avatar_type: str(input.avatarType),
    avatar_model_url: orEmpty(input.avatarModelUrl),
    avatar_model_file_path: orEmpty(input.avatarModelFilePath),
    avatar_params: orEmptyObject(input.avatarParams),
    voice_provider: orEmpty(input.voiceProvider),
    voice_id: orEmpty(input.voiceId),
    tts_speed: optNum(input.ttsSpeed),
    tts_pitch: optNum(input.ttsPitch),
    stt_provider: orEmpty(input.sttProvider),
    model_provider: modelProvider,
    model_name: modelName,
    system_prompt: orEmpty(input.systemPrompt),
    personality: orEmpty(input.personality),
    capabilities: orEmptyArray(input.capabilities),
    knowledge_base_ids: orEmptyArray(input.knowledgeBaseIds),
    stage_id: orEmpty(input.stageId),
    channels: orEmptyArray(input.channels),
    bio: orEmpty(input.bio),
    greeting: orEmpty(input.greeting),
    description: orEmpty(input.description),
    tags: orEmptyArray(input.tags),
    example_dialogs: orEmpty(input.exampleDialogs),
    first_message: orEmpty(input.firstMessage),
    creator_notes: orEmpty(input.creatorNotes),
    temperature: optNum(input.temperature),
    max_tokens: optNum(input.maxTokens),
    extensions: orEmptyObject(input.extensions),
    role_title: opt(input.roleTitle),
    role_goal: opt(input.roleGoal),
    role_backstory: opt(input.roleBackstory),
    icon: opt(input.icon),
    color: opt(input.color),
    category: opt(input.category),
    skills: opt(jsonValToString(input.skills)),
    tools: opt(jsonValToString(input.tools)),
    mcp_servers: opt(jsonValToString(input.mcpServers)),
    identity_mode: opt(input.identityMode),
    memory_mode: opt(input.memoryMode),
    // ⭐ Rust 侧 insert 有兜底（`unwrap_or(false)` / `unwrap_or("readwrite")`）
    //   —— 这两列是 NOT NULL ⇒ 绑 null 会撞约束（Rust 源码注释里写了同一个坑）。
    is_fallback:
      input.isFallback === undefined || input.isFallback === null ? 0 : input.isFallback ? 1 : 0,
    tool_access:
      input.toolAccess === undefined || input.toolAccess === null
        ? 'readwrite'
        : String(input.toolAccess),
    can_delegate: input.canDelegate === undefined || input.canDelegate === null ? null : input.canDelegate ? 1 : 0,
    can_escalate: input.canEscalate === undefined || input.canEscalate === null ? null : input.canEscalate ? 1 : 0,
    // ⭐ v1.0.32 / plan 071 W3 —— 三个新列（165_schema.sql）。
    // ⚠️ v1.0.34：与其它数组列（capabilities / channels / tags …）**对齐** ——
    //   数组列的默认值是 `'[]'`，而 app_links 曾用 `opt(...)` ⇒ 缺省落 NULL
    //   ⇒ 同一张表里两种写法（老员工 '[]' / 新建员工 NULL）⇒ 读侧要写两套判据。
    app_links: orEmptyArray(input.appLinks),
    max_concurrent_tasks: optNum(input.maxConcurrentTasks),
    can_request_scaling:
      input.canRequestScaling === undefined || input.canRequestScaling === null
        ? null
        : input.canRequestScaling
          ? 1
          : 0,
    created_at: now,
    updated_at: now,
  };

  // ⭐⭐ 用**列数组**生成 SQL 与参数 ⇒ 列数与占位符数**结构上不可能不一致**。
  //   （第一版手写占位符 ⇒ 47 个 `?` 对 52 列 ⇒ 运行时才炸。）
  const columns = [
    'id', 'name', 'title', 'role', 'department', 'org_id', 'status',
    'avatar_type', 'avatar_model_url', 'avatar_model_file_path', 'avatar_params',
    'voice_provider', 'voice_id', 'tts_speed', 'tts_pitch', 'stt_provider',
    'model_provider', 'model_name', 'system_prompt', 'personality',
    'capabilities', 'knowledge_base_ids', 'stage_id', 'channels',
    'bio', 'greeting', 'description', 'tags', 'example_dialogs', 'first_message',
    'creator_notes', 'temperature', 'max_tokens', 'extensions',
    'agent_id',
    'role_title', 'role_goal', 'role_backstory', 'icon', 'color', 'category',
    'skills', 'tools', 'mcp_servers', 'identity_mode', 'memory_mode',
    'is_fallback', 'tool_access', 'can_delegate', 'can_escalate',
    'app_links', 'max_concurrent_tasks', 'can_request_scaling',
    'created_at', 'updated_at',
  ];
  getMainDb()
    .prepare(
      `INSERT INTO employees (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    )
    .run(...(columns.map((c) => row[c] ?? null) as never[]));

  return toResponse(row);
}

/** `employee_list` —— 按 org 列出（`created_at DESC`）。 */
export function employeeList(args: Record<string, unknown>): EmployeeResponse[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM employees WHERE org_id = ? ORDER BY created_at DESC')
    .all(str(args.orgId)) as Row[];
  return rows.map(toResponse);
}

/**
 * 列出**全部**员工（不限组织，`created_at DESC`）。
 *
 * ⭐ 给 `airi_bus_list_agents` 用 —— 总线上的 agent 是**跨组织**的
 *   （前端 `RuntimeMonitor` 看的是全局运行时，不是某一个组织的）。
 * ⭐ 不做成 `employee_list` 的参数分支：那条命令的语义是「按 org 列」
 *   （Rust 侧也是这么实现的），改它会**悄悄改变既有契约**。
 */
export function listAllEmployees(): EmployeeResponse[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM employees ORDER BY created_at DESC')
    .all() as Row[];
  return rows.map(toResponse);
}

/** `employee_get` —— 按 id 取一个（找不到 ⇒ 报错）。 */
export function employeeGet(args: Record<string, unknown>): EmployeeResponse {
  const row = getMainDb()
    .prepare('SELECT * FROM employees WHERE id = ?')
    .get(str(args.id)) as Row | undefined;
  if (!row) throw new Error('Employee not found');
  return toResponse(row);
}

/**
 * `employee_update` —— 改一个员工。
 *
 * ⭐ 合并规则见文件头的第 2 条；`org_id` / `created_at` **不可改**。
 */
export function employeeUpdate(args: Record<string, unknown>): EmployeeResponse {
  const input = (args.input ?? {}) as UpdateEmployeeInput;
  const id = str(input.id);
  const db = getMainDb();

  const existing = db.prepare('SELECT * FROM employees WHERE id = ?').get(id) as Row | undefined;
  if (!existing) throw new Error('Employee not found');

  const now = nowRfc3339();

  /** 普通可空字段：没传 ⇒ 保留旧值。 */
  const keep = (v: unknown, old: unknown): string | null =>
    v === undefined || v === null ? opt(old) : String(v);
  /** 必填字符串：没传 ⇒ 保留旧值。 */
  const keepStr = (v: unknown, old: unknown): string =>
    v === undefined || v === null ? str(old) : String(v);
  /** JSON 字段：没传 ⇒ 保留旧值（`merge_json_field`）。 */
  const keepJson = (v: unknown, old: unknown): string | null =>
    v === undefined || v === null ? opt(old) : jsonValToString(v);

  const row: Row = {
    id,
    name: keepStr(input.name, existing.name),
    title: keep(input.title, existing.title),
    role: keepStr(input.role, existing.role),
    department: keep(input.department, existing.department),
    org_id: str(existing.org_id),
    status: keepStr(input.status, existing.status),
    agent_id: keep(input.agentId, existing.agent_id),
    avatar_type: keepStr(input.avatarType, existing.avatar_type),
    avatar_model_url: keep(input.avatarModelUrl, existing.avatar_model_url),
    avatar_model_file_path: keep(input.avatarModelFilePath, existing.avatar_model_file_path),
    avatar_params: keepJson(input.avatarParams, existing.avatar_params),
    voice_provider: keep(input.voiceProvider, existing.voice_provider),
    voice_id: keep(input.voiceId, existing.voice_id),
    tts_speed: input.ttsSpeed === undefined || input.ttsSpeed === null ? optNum(existing.tts_speed) : optNum(input.ttsSpeed),
    tts_pitch: input.ttsPitch === undefined || input.ttsPitch === null ? optNum(existing.tts_pitch) : optNum(input.ttsPitch),
    stt_provider: keep(input.sttProvider, existing.stt_provider),
    model_provider: keep(input.modelProvider, existing.model_provider),
    model_name: keep(input.modelName, existing.model_name),
    system_prompt: keep(input.systemPrompt, existing.system_prompt),
    personality: keep(input.personality, existing.personality),
    capabilities: keepJson(input.capabilities, existing.capabilities),
    knowledge_base_ids: keepJson(input.knowledgeBaseIds, existing.knowledge_base_ids),
    stage_id: keep(input.stageId, existing.stage_id),
    channels: keepJson(input.channels, existing.channels),
    bio: keep(input.bio, existing.bio),
    greeting: keep(input.greeting, existing.greeting),
    description: keep(input.description, existing.description),
    tags: keepJson(input.tags, existing.tags),
    example_dialogs: keep(input.exampleDialogs, existing.example_dialogs),
    first_message: keep(input.firstMessage, existing.first_message),
    creator_notes: keep(input.creatorNotes, existing.creator_notes),
    temperature: input.temperature === undefined || input.temperature === null ? optNum(existing.temperature) : optNum(input.temperature),
    max_tokens: input.maxTokens === undefined || input.maxTokens === null ? optNum(existing.max_tokens) : optNum(input.maxTokens),
    extensions: keepJson(input.extensions, existing.extensions),
    role_title: keep(input.roleTitle, existing.role_title),
    role_goal: keep(input.roleGoal, existing.role_goal),
    role_backstory: keep(input.roleBackstory, existing.role_backstory),
    icon: keep(input.icon, existing.icon),
    color: keep(input.color, existing.color),
    category: keep(input.category, existing.category),
    skills: keepJson(input.skills, existing.skills),
    tools: keepJson(input.tools, existing.tools),
    mcp_servers: keepJson(input.mcpServers, existing.mcp_servers),
    identity_mode: keep(input.identityMode, existing.identity_mode),
    memory_mode: keep(input.memoryMode, existing.memory_mode),
    // ⚠️ 这三个是「显式 false 也要生效」⇒ `??`（不是 `||`）保留 false。
    is_fallback: boolToDb(
      input.isFallback === undefined || input.isFallback === null
        ? optBool(existing.is_fallback)
        : input.isFallback,
    ),
    // ⭐ `tool_access` 传**空串**也算「没传」（Rust 的 `.filter(|s| !s.is_empty())`）。
    tool_access:
      input.toolAccess === undefined || input.toolAccess === null || input.toolAccess === ''
        ? opt(existing.tool_access)
        : String(input.toolAccess),
    can_delegate: boolToDb(
      input.canDelegate === undefined || input.canDelegate === null
        ? optBool(existing.can_delegate)
        : input.canDelegate,
    ),
    can_escalate: boolToDb(
      input.canEscalate === undefined || input.canEscalate === null
        ? optBool(existing.can_escalate)
        : input.canEscalate,
    ),
    // ⭐ v1.0.32 / plan 071 W3 —— 三个新列（165_schema.sql）。
    //   `appLinks` 走 keepJson ⇒ 没传就保留旧值（前端全字段覆盖时才不会被清空）。
    app_links: keepJson(input.appLinks, existing.app_links),
    max_concurrent_tasks:
      input.maxConcurrentTasks === undefined || input.maxConcurrentTasks === null
        ? optNum(existing.max_concurrent_tasks)
        : optNum(input.maxConcurrentTasks),
    can_request_scaling: boolToDb(
      input.canRequestScaling === undefined || input.canRequestScaling === null
        ? optBool(existing.can_request_scaling)
        : input.canRequestScaling,
    ),
    created_at: str(existing.created_at),
    updated_at: now,
  };

  db.prepare(
    `UPDATE employees SET
        name = ?, title = ?, role = ?, department = ?, status = ?,
        avatar_type = ?, avatar_model_url = ?, avatar_model_file_path = ?, avatar_params = ?,
        voice_provider = ?, voice_id = ?, tts_speed = ?, tts_pitch = ?, stt_provider = ?,
        model_provider = ?, model_name = ?, system_prompt = ?, personality = ?,
        capabilities = ?, knowledge_base_ids = ?, stage_id = ?, channels = ?,
        bio = ?, greeting = ?, description = ?, tags = ?,
        example_dialogs = ?, first_message = ?, creator_notes = ?,
        temperature = ?, max_tokens = ?, extensions = ?, agent_id = ?,
        role_title = ?, role_goal = ?, role_backstory = ?, icon = ?, color = ?, category = ?,
        skills = ?, tools = ?, mcp_servers = ?, identity_mode = ?, memory_mode = ?,
        is_fallback = ?, tool_access = ?,
        can_delegate = ?, can_escalate = ?,
        app_links = ?, max_concurrent_tasks = ?, can_request_scaling = ?,
        updated_at = ?
      WHERE id = ?`,
  ).run(
    row.name,
    row.title,
    row.role,
    row.department,
    row.status,
    row.avatar_type,
    row.avatar_model_url,
    row.avatar_model_file_path,
    row.avatar_params,
    row.voice_provider,
    row.voice_id,
    row.tts_speed,
    row.tts_pitch,
    row.stt_provider,
    row.model_provider,
    row.model_name,
    row.system_prompt,
    row.personality,
    row.capabilities,
    row.knowledge_base_ids,
    row.stage_id,
    row.channels,
    row.bio,
    row.greeting,
    row.description,
    row.tags,
    row.example_dialogs,
    row.first_message,
    row.creator_notes,
    row.temperature,
    row.max_tokens,
    row.extensions,
    row.agent_id,
    row.role_title,
    row.role_goal,
    row.role_backstory,
    row.icon,
    row.color,
    row.category,
    row.skills,
    row.tools,
    row.mcp_servers,
    row.identity_mode,
    row.memory_mode,
    // ⚠️ 这两列是 NOT NULL ⇒ 绑 None 会撞约束（Rust 侧同样兜底成默认值）。
    row.is_fallback === null ? 0 : row.is_fallback ? 1 : 0,
    row.tool_access === null ? 'readwrite' : row.tool_access,
    row.can_delegate === null ? null : row.can_delegate ? 1 : 0,
    row.can_escalate === null ? null : row.can_escalate ? 1 : 0,
    // ⭐ v1.0.32 / plan 071 W3 —— 三个新列（顺序必须与上面的 SET 一致）。
    row.app_links,
    row.max_concurrent_tasks,
    row.can_request_scaling === null ? null : row.can_request_scaling ? 1 : 0,
    row.updated_at,
    row.id,
  );

  return toResponse(row);
}

/**
 * `employee_delete` —— 删一个员工。
 *
 * ⭐ 连带清理：org_members / turns / stage 里的引用 + 磁盘上的 positions 文件。
 */
export function employeeDelete(args: Record<string, unknown>): void {
  const id = str(args.id);
  const db = getMainDb();

  const r = db.prepare('DELETE FROM employees WHERE id = ?').run(id);
  if (Number(r.changes ?? 0) === 0) {
    throw new Error(`Employee not found or already deleted: id=${id}`);
  }

  // 连带清理（Rust 侧前两个是「忽略错误」的）
  try {
    db.prepare('DELETE FROM org_members WHERE employee_id = ?').run(id);
  } catch {
    /* best effort */
  }
  try {
    db.prepare('DELETE FROM turns WHERE employee_id = ?').run(id);
  } catch {
    /* best effort */
  }
  removeEmployeeFromStage(id);

  // 磁盘上的 positions 文件（Rust：`app_data_dir/stage/positions/<id>.json`）
  const posFile = join(getClawdaoAppDataDir(), 'stage', 'positions', `${id}.json`);
  if (existsSync(posFile)) {
    try {
      rmSync(posFile);
    } catch {
      /* best effort */
    }
  }
}

/**
 * 从 stage 里摘掉这个员工（`employee_ids` 数组 + `employee_positions` 对象）。
 */
function removeEmployeeFromStage(employeeId: string): void {
  const db = getMainDb();
  const stage = db.prepare('SELECT * FROM stages LIMIT 1').get() as Row | undefined;
  if (!stage) return;

  let ids: string[] = [];
  try {
    const parsed = stage.employee_ids ? JSON.parse(String(stage.employee_ids)) : [];
    if (Array.isArray(parsed)) ids = parsed.map(String);
  } catch {
    ids = [];
  }
  ids = ids.filter((x) => x !== employeeId);

  let positions: Record<string, unknown> = {};
  try {
    const parsed = stage.employee_positions ? JSON.parse(String(stage.employee_positions)) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      positions = parsed as Record<string, unknown>;
    }
  } catch {
    positions = {};
  }
  delete positions[employeeId];

  db.prepare(
    `UPDATE stages SET employee_ids = ?, employee_positions = ?, updated_at = ? WHERE id = ?`,
  ).run(
    JSON.stringify(ids),
    JSON.stringify(positions),
    nowRfc3339(),
    str(stage.id),
  );
}

/** `employee_start` —— 把状态置为 `working`。 */
export function employeeStart(args: Record<string, unknown>): void {
  updateEmployeeStatus(str(args.id), 'working');
}

/** `employee_stop` —— 把状态置为 `idle`。 */
export function employeeStop(args: Record<string, unknown>): void {
  updateEmployeeStatus(str(args.id), 'idle');
}

function updateEmployeeStatus(id: string, status: string): void {
  getMainDb()
    .prepare('UPDATE employees SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(status, id);
}
