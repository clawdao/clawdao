/**
 * `scheduled_task_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/scheduled_task.rs`
 *
 * 10 条命令：create / list / list_all / get / update / delete / toggle /
 * list_executions / trigger / record_execution。
 *
 * ## ⭐ 这个族带**真实业务逻辑**（不是纯 CRUD）
 *
 * - `validate_trigger_config` —— 触发器配置校验（once / interval / cron）
 * - `calculate_next_run` —— 算下次执行时间
 *   - `once`：本地时间解析（`YYYY-MM-DD HH:MM:SS` / `HH:MM` / RFC3339），
 *     **已过就不排期**（None）
 *   - `interval`：`now + intervalSeconds`
 *   - `cron`：⭐ **5 字段 cron 按用户本地时区解释**（分 时 日 月 周），
 *     最终转成 UTC 存库
 * - `parse_field` —— cron 单字段解析（通配 / 单值 / 步长 / 区间 / 列表，见函数注释）
 *
 * ⚠️ cron 的**本地时区语义**是 Rust 侧刻意改过的（注释里写了：UTC 下算
 * “0 9 * * 1-5” 对 UTC+8 用户会变成 17:00）⇒ 这边必须**同样按本地时区**算。
 *
 * ⭐ 时间戳一律用 `time.ts` 的 `toRfc3339`（与 chrono **同形**）⇒ 两边
 *   `ORDER BY created_at` 的字符串排序一致。
 */

import { randomUUID } from 'crypto';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';
import {
  calculateNextRun,
  validateTriggerConfig,
  type TriggerConfig,
} from './scheduled-task-trigger';

/* ------------------------------------------------------------------ 类型 */

/**
 * ⭐ v1.0.35 / plan 133 —— 定时任务的「**执行参数**」。
 *
 * ## 它是什么
 *
 * 与会话输入框的 `ChatRuntimePrefs`（web 侧 `services/chat/types.ts`）**逐字段同构**：
 * 能力（技能）/ 思考深度 / 浏览器操控 / 始终授权。
 * ⇒ 会话输入框与定时任务因此共用**同一份执行语义**（单一机制，coding-standards §10）。
 *
 * ## 为什么必须有它（真机取证 2026-11-19）
 *
 * 定时任务走派工路（`taskQueue` → `employeeAdapter` → sidecar prompt），
 * 而这条路**从不带**这些参数 ⇒ 审批门按「交互回合」处理 ⇒ `bash` / `write` / `edit`
 * 每次等满 60s 等一个没人能点的弹窗 ⇒ 3 次超时熔断 ⇒ 任务停在「授权超时」。
 * （本机 `task_executions.result` 原文：「连续两次授权超时（各 60 秒）」。）
 *
 * ## 字段语义（与 sidecar 的 prompt 载荷一一对应）
 *
 * | 字段 | 含义 | 下游 |
 * |---|---|---|
 * | `capabilityIds` | 选中的技能 / MCP server id（工具白名单） | `setActiveToolsByName` |
 * | `thinkingLevel` | 思考深度档位 | `setThinkingLevel` |
 * | `allowBrowser` | 是否允许 browser-* 工具 | 工具剥离 |
 * | `allowComputerUse` | 是否允许 computer_use_* 桌面工具（缺省 false） | 工具剥离 |
 * | `alwaysApprove` | 跳过审批门（无人值守场景的**唯一**出路） | approval-gate |
 */
export interface RuntimePrefs {
  /** 能力（技能 / MCP server）白名单 id。 */
  capabilityIds?: string[];
  /** 思考深度：`off|minimal|low|medium|high|xhigh|max`。 */
  thinkingLevel?: string;
  /** 是否允许 browser-* 工具。 */
  allowBrowser?: boolean;
  /** 是否允许 computer_use_* 桌面工具（缺省 false，无人值守默认不操作桌面）。 */
  allowComputerUse?: boolean;
  /** 始终授权：true = 跳过审批弹窗（定时任务的默认）。 */
  alwaysApprove?: boolean;
}

const THINKING_LEVELS = new Set([
  'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max',
]);

/**
 * 把任意来源（DB JSON 串 / 命令入参）**净化**成 {@link RuntimePrefs}。
 *
 * ⚠️ 为什么必须净化（而不是 `JSON.parse` 完直接用）：
 *   这一列是**用户可写的 JSON** ⇒ 不做净化就等于把任意形状的键值灌进 prompt 载荷。
 *   ⇒ 未知键**丢弃**、类型不符**丢弃**、思考档位**白名单校验**。
 *
 * ⚠️ 存量行（老任务）没有这一列 ⇒ 默认 `'{}'` ⇒ 净化后是 `{}` ⇒ **旧行为不变**
 *   （不授权 / 不限能力）⇒ 老任务不会被悄悄放大权限。
 */
export function sanitizeRuntimePrefs(raw: unknown): RuntimePrefs {
  if (raw === undefined || raw === null) return {};
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (s.length === 0) return {};
    try {
      obj = JSON.parse(s);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};

  const src = obj as Record<string, unknown>;
  const out: RuntimePrefs = {};

  if (Array.isArray(src.capabilityIds)) {
    const ids = src.capabilityIds
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.trim())
      .filter((v) => v.length > 0);
    if (ids.length > 0) out.capabilityIds = ids;
  }

  if (typeof src.thinkingLevel === 'string' && THINKING_LEVELS.has(src.thinkingLevel)) {
    out.thinkingLevel = src.thinkingLevel;
  }

  if (typeof src.allowBrowser === 'boolean') out.allowBrowser = src.allowBrowser;
  if (typeof src.allowComputerUse === 'boolean') out.allowComputerUse = src.allowComputerUse;
  if (typeof src.alwaysApprove === 'boolean') out.alwaysApprove = src.alwaysApprove;

  return out;
}

/** Rust `CreateScheduledTaskInput`（camelCase）。 */
export interface CreateScheduledTaskInput {
  orgId: string;
  name: string;
  content: string;
  triggerType: string;
  triggerConfig: TriggerConfig;
  assigneeId?: string | null;
  priority?: string | null;
  /** ⭐ v1.0.35 / plan 133 —— 执行参数（授权 / 能力 / 思考 / 浏览器）。 */
  runtimePrefs?: RuntimePrefs | null;
}

/** Rust `UpdateScheduledTaskInput`（camelCase）。 */
export interface UpdateScheduledTaskInput {
  id: string;
  name?: string | null;
  content?: string | null;
  triggerType?: string | null;
  triggerConfig?: TriggerConfig | null;
  assigneeId?: string | null;
  priority?: string | null;
  enabled?: boolean | null;
  /** ⭐ v1.0.35 / plan 133 —— 执行参数（`undefined` = 不改）。 */
  runtimePrefs?: RuntimePrefs | null;
}

/** Rust `ScheduledTaskResponse`（camelCase）。 */
export interface ScheduledTaskResponse {
  id: string;
  orgId: string;
  name: string;
  content: string;
  triggerType: string;
  triggerConfig: TriggerConfig;
  assigneeId: string | null;
  priority: string;
  enabled: boolean;
  status: string;
  lastRun: string | null;
  nextRun: string | null;
  runCount: number;
  failCount: number;
  /** ⭐ v1.0.35 / plan 133 —— 执行参数（授权 / 能力 / 思考 / 浏览器）。 */
  runtimePrefs: RuntimePrefs;
  createdAt: string;
  updatedAt: string;
}

/** Rust `TaskExecutionResponse`（camelCase）。 */
export interface TaskExecutionResponse {
  id: string;
  taskId: string;
  startedAt: string;
  finishedAt: string | null;
  status: string;
  result: string | null;
  error: string | null;
  durationSeconds: number | null;
  /** ⭐ v1.0.35 / plan 122 W7 —— 入队时刻 / 等待秒数（编排器度量「等了多久」）。 */
  queuedAt?: string | null;
  waitSeconds?: number | null;
  /**
   * ⭐ v1.0.35 / plan 134 —— **这次执行用的会话 key**（可寻址到那次员工会话）。
   *
   * ⚠️ 存量行是 `null` ⇒ 界面上**不显示**「查看会话」按钮
   *   （而不是显示一个点了没反应的东西 —— 静默失败比报错贵）。
   */
  sessionKey?: string | null;
}

/* ------------------------------------------------------------- 内部工具 */

function opt(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

function num(value: unknown, fallback = 0): number {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function optNum(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 库里的一行（snake_case）。 */
type Row = Record<string, string | number | null>;

/** Rust `parse_trigger_config`：JSON 串解析失败 ⇒ 默认（空）配置。 */
function parseTriggerConfig(raw: unknown): TriggerConfig {
  if (raw === undefined || raw === null) return {};
  const s = String(raw);
  if (s.length === 0) return {};
  try {
    const parsed = JSON.parse(s);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as TriggerConfig;
    }
  } catch {
    /* 解析失败 ⇒ default */
  }
  return {};
}

/** Rust `ScheduledTaskRecord → ScheduledTaskResponse`。 */
function toResponse(r: Row): ScheduledTaskResponse {
  return {
    id: String(r.id ?? ''),
    orgId: String(r.org_id ?? ''),
    name: String(r.name ?? ''),
    content: String(r.content ?? ''),
    triggerType: String(r.trigger_type ?? ''),
    triggerConfig: parseTriggerConfig(r.trigger_config),
    assigneeId: opt(r.assignee_id),
    priority: String(r.priority ?? ''),
    enabled: Number(r.enabled ?? 0) !== 0,
    status: String(r.status ?? ''),
    lastRun: opt(r.last_run),
    nextRun: opt(r.next_run),
    runCount: num(r.run_count),
    failCount: num(r.fail_count),
    runtimePrefs: sanitizeRuntimePrefs(r.runtime_prefs),
    createdAt: String(r.created_at ?? ''),
    updatedAt: String(r.updated_at ?? ''),
  };
}

function toExecution(r: Row): TaskExecutionResponse {
  return {
    id: String(r.id ?? ''),
    taskId: String(r.task_id ?? ''),
    startedAt: String(r.started_at ?? ''),
    finishedAt: opt(r.finished_at),
    status: String(r.status ?? ''),
    result: opt(r.result),
    error: opt(r.error),
    durationSeconds: optNum(r.duration_seconds),
    queuedAt: opt(r.queued_at),
    waitSeconds: optNum(r.wait_seconds),
    // ⭐ v1.0.35 / plan 134 —— 会话寻址（存量行没有 ⇒ null）。
    sessionKey: opt(r.session_key),
  };
}

/* ------------------------------------------------------------ 命令实现 */

const TASK_COLUMNS = [
  'id',
  'org_id',
  'name',
  'content',
  'trigger_type',
  'trigger_config',
  'assignee_id',
  'priority',
  'enabled',
  'status',
  'last_run',
  'next_run',
  'run_count',
  'fail_count',
  // ⭐ v1.0.35 / plan 133 —— 执行参数（授权 / 能力 / 思考 / 浏览器）。
  'runtime_prefs',
  'created_at',
  'updated_at',
];

/** `scheduled_task_create` —— 建一个定时任务（**先校验触发器**）。 */
export function scheduledTaskCreate(args: Record<string, unknown>): ScheduledTaskResponse {
  // ⭐ 缺 `input` ⇒ **报错**（Rust 侧 serde 会报 "missing field input"）。
  //   ⭐ 不能用空对象兜底：前端有一处调用传的是 `{ task: {...} }`（形状完全不对）⇒
  //   兜底会**静默创建一条全空的垃圾任务**（比报错糟得多）。
  const input = args.input;
  if (!input || typeof input !== 'object') {
    throw new Error('missing field input');
  }
  const typed = input as CreateScheduledTaskInput;
  const id = randomUUID();
  const now = nowRfc3339();
  const triggerConfigJson = JSON.stringify(typed.triggerConfig ?? {});

  // ⭐ 校验失败 ⇒ 精确报错（Rust v1.0.34 起不再「静默插一条 next_run=NULL 的行」）。
  const invalid = validateTriggerConfig(String(typed.triggerType ?? ''), typed.triggerConfig ?? {});
  if (invalid) throw new Error(`定时任务配置无效: ${invalid}`);

  const nextRun = calculateNextRun(String(typed.triggerType ?? ''), typed.triggerConfig ?? {});

  const row: Row = {
    id,
    org_id: String(typed.orgId ?? ''),
    name: String(typed.name ?? ''),
    content: String(typed.content ?? ''),
    trigger_type: String(typed.triggerType ?? ''),
    trigger_config: triggerConfigJson,
    assignee_id: opt(typed.assigneeId),
    priority: typed.priority ?? 'normal',
    enabled: 1,
    status: 'active',
    last_run: null,
    next_run: nextRun,
    run_count: 0,
    fail_count: 0,
    // ⭐ v1.0.35 / plan 133 —— 执行参数随任务**一起**落库
    //   （否则定时任务永远不知道「要不要审批 / 带哪些技能」⇒ 必然审批超时）。
    runtime_prefs: JSON.stringify(sanitizeRuntimePrefs(typed.runtimePrefs)),
    created_at: now,
    updated_at: now,
  };
  upsertTask(row);
  return toResponse(row);
}

/** 写库（`INSERT OR REPLACE`）。 */
function upsertTask(row: Row): void {
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO scheduled_tasks (${TASK_COLUMNS.join(', ')}) ` +
        `VALUES (${TASK_COLUMNS.map(() => '?').join(', ')})`,
    )
    .run(...(TASK_COLUMNS.map((c) => row[c] ?? null) as never[]));
}

/** `scheduled_task_list` —— 按 org 列出（不给 org ⇒ 全部）。 */
export function scheduledTaskList(args: Record<string, unknown>): ScheduledTaskResponse[] {
  const orgId = opt(args.orgId);
  const db = getMainDb();
  const rows = (
    orgId
      ? db
          .prepare('SELECT * FROM scheduled_tasks WHERE org_id = ? ORDER BY created_at DESC')
          .all(orgId)
      : db.prepare('SELECT * FROM scheduled_tasks ORDER BY created_at DESC').all()
  ) as Row[];
  return rows.map(toResponse);
}

/** `scheduled_task_list_all` —— 全部 org 的任务。 */
export function scheduledTaskListAll(): ScheduledTaskResponse[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM scheduled_tasks ORDER BY created_at DESC')
    .all() as Row[];
  return rows.map(toResponse);
}

/** `scheduled_task_get` —— 按 id 取一个。 */
export function scheduledTaskGet(args: Record<string, unknown>): ScheduledTaskResponse {
  const row = getMainDb()
    .prepare('SELECT * FROM scheduled_tasks WHERE id = ?')
    .get(String(args.id ?? '')) as Row | undefined;
  if (!row) throw new Error('ScheduledTask not found');
  return toResponse(row);
}

/** `scheduled_task_update` —— 改一个任务（**同样要校验触发器**）。 */
export function scheduledTaskUpdate(args: Record<string, unknown>): ScheduledTaskResponse {
  const input = args.input;
  if (!input || typeof input !== 'object') {
    throw new Error('missing field input');
  }
  const typed = input as UpdateScheduledTaskInput;
  const id = String(typed.id ?? '');
  const db = getMainDb();
  const existing = db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id) as
    | Row
    | undefined;
  if (!existing) throw new Error('ScheduledTask not found');

  const now = nowRfc3339();
  const triggerType = typed.triggerType ?? String(existing.trigger_type ?? '');
  const triggerConfig =
    typed.triggerConfig === undefined || typed.triggerConfig === null
      ? parseTriggerConfig(existing.trigger_config)
      : typed.triggerConfig;

  const invalid = validateTriggerConfig(triggerType, triggerConfig);
  if (invalid) throw new Error(`定时任务配置无效: ${invalid}`);

  const nextRun = calculateNextRun(triggerType, triggerConfig);

  const row: Row = {
    id,
    org_id: String(existing.org_id ?? ''),
    name: typed.name ?? String(existing.name ?? ''),
    content: typed.content ?? String(existing.content ?? ''),
    trigger_type: triggerType,
    trigger_config: JSON.stringify(triggerConfig),
    assignee_id:
      typed.assigneeId === undefined || typed.assigneeId === null
        ? opt(existing.assignee_id)
        : String(typed.assigneeId),
    priority: typed.priority ?? String(existing.priority ?? ''),
    enabled:
      typed.enabled === undefined || typed.enabled === null
        ? Number(existing.enabled ?? 0)
        : typed.enabled
          ? 1
          : 0,
    status: String(existing.status ?? ''),
    last_run: opt(existing.last_run),
    next_run: nextRun ?? opt(existing.next_run),
    run_count: num(existing.run_count),
    fail_count: num(existing.fail_count),
    // ⭐ v1.0.35 / plan 133 —— 执行参数：
    //   `undefined` = **不改**（沿用库里那份）；`null` = **清空**（回到旧行为）。
    //   ⚠️ 区分这两者很重要：前端「编辑任务」表单没碰这个字段时**不该**把已有配置抹掉。
    runtime_prefs:
      typed.runtimePrefs === undefined
        ? JSON.stringify(sanitizeRuntimePrefs(existing.runtime_prefs))
        : JSON.stringify(sanitizeRuntimePrefs(typed.runtimePrefs)),
    created_at: String(existing.created_at ?? ''),
    updated_at: now,
  };
  upsertTask(row);
  return toResponse(row);
}

/** `scheduled_task_delete` —— 删一个任务（**连带删执行记录**）。 */
export function scheduledTaskDelete(args: Record<string, unknown>): void {
  const id = String(args.id ?? '');
  const db = getMainDb();
  db.prepare('DELETE FROM task_executions WHERE task_id = ?').run(id);
  db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(id);
}

/** `scheduled_task_toggle` —— 启用/停用。 */
export function scheduledTaskToggle(args: Record<string, unknown>): ScheduledTaskResponse {
  const id = String(args.id ?? '');
  const enabled = args.enabled ? 1 : 0;
  const now = nowRfc3339();
  getMainDb()
    .prepare('UPDATE scheduled_tasks SET enabled = ?, updated_at = ? WHERE id = ?')
    .run(enabled, now, id);
  const row = getMainDb().prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id) as
    | Row
    | undefined;
  if (!row) throw new Error('ScheduledTask not found');
  return toResponse(row);
}

/** `scheduled_task_list_executions` —— 执行记录（默认 50 条）。 */
export function scheduledTaskListExecutions(
  args: Record<string, unknown>,
): TaskExecutionResponse[] {
  const limit = args.limit === undefined || args.limit === null ? 50 : num(args.limit);
  const rows = getMainDb()
    .prepare(
      'SELECT * FROM task_executions WHERE task_id = ? ORDER BY started_at DESC LIMIT ?',
    )
    .all(String(args.taskId ?? ''), limit) as Row[];
  return rows.map(toExecution);
}

/** `scheduled_task_trigger` —— 把 next_run 设成现在（让调度器立刻捡起来）。 */
export function scheduledTaskTrigger(args: Record<string, unknown>): ScheduledTaskResponse {
  const id = String(args.id ?? '');
  const now = nowRfc3339();
  getMainDb()
    .prepare('UPDATE scheduled_tasks SET next_run = ?, updated_at = ? WHERE id = ?')
    .run(now, now, id);
  const row = getMainDb().prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id) as
    | Row
    | undefined;
  if (!row) throw new Error('ScheduledTask not found');
  return toResponse(row);
}

/**
 * 时间戳 → 毫秒；非法/缺失 ⇒ `null`（**不抛**：执行历史不该因为一个坏时间戳写不进去）。
 */
function timestampMs(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const ms = new Date(String(value)).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 时间戳字符串 → **合法才返回**（非法一律 `null`，等价于「没传」）。
 *
 * ⭐ 为什么不能只判空：`startedAt: 'not-a-date'` 非空但不可解析 ⇒ 若原样落库，
 * `task_executions.started_at` 变成垃圾值、`ORDER BY started_at` 也乱序
 * ⇒ 坏输入必须当「没传」，走 `now` 兜底。
 */
function optionalTimestampString(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value);
  const ms = new Date(text).getTime();
  return Number.isFinite(ms) ? text : null;
}

/** 两个时刻之间的秒数（截到毫秒精度；负值夹 0 ⇒ 时钟回拨不会写出负耗时）。 */
function secondsBetween(startedAt: unknown, finishedAt: unknown): number | null {
  const start = timestampMs(startedAt);
  const finish = timestampMs(finishedAt);
  if (start === null || finish === null) return null;
  return Math.max(0, Math.round(((finish - start) / 1000) * 1000) / 1000);
}

/**
 * `scheduled_task_record_execution` —— 记一次执行结果。
 *
 * ⭐ 步骤（照搬 Rust）：
 * 1. 建执行记录
 * 2. `run_count + 1`，更新 `last_run` / `next_run`
 * 3. `once` 类型 ⇒ 状态置 `completed`（不会再触发）
 *
 * ⭐⭐ v1.0.35 / plan 122 W7 —— **修「`duration_seconds` 恒为 0」既有 bug**
 * （方案 §10.7 末段）：旧实现把 `started_at` 与 `finished_at` 都写成同一个 `now`
 * ⇒ 即使前端传了真实耗时，两列也永远相等。
 * ⇒ 现在接受真实 `startedAt` / `finishedAt`（前端传），缺省才用 `now`；
 *    `durationSeconds` 缺失时**由两个时间戳算**，不是默认 0。
 * ⇒ 同时落 `queued_at` / `wait_seconds`（「等了多久」首次可度量）。
 *
 * @param args `{ taskId, execId, status, result?, error?, startedAt?, finishedAt?,
 *               durationSeconds?, queuedAt?, waitSeconds?, sessionKey? }`
 */
export function scheduledTaskRecordExecution(
  args: Record<string, unknown>,
): ScheduledTaskResponse {
  const taskId = String(args.taskId ?? '');
  const db = getMainDb();
  const now = nowRfc3339();

  const task = db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(taskId) as
    | Row
    | undefined;
  if (!task) throw new Error(`ScheduledTask not found: ${taskId}`);

  // ⭐ 真实时刻优先；缺省回落 `now`（与旧行为兼容，但**不再**把两者写成同一个值）。
  //   ⚠️ 这些键是**可选**的（前端老版本不传）：显式判 undefined ⇒ 契约守卫能机器读出
  //   「可选」而不是「sidecar 读了前端永远不传的键」。
  const startedAt = (args.startedAt !== undefined
    ? optionalTimestampString(args.startedAt)
    : null) ?? now;
  const finishedAt = (args.finishedAt !== undefined
    ? optionalTimestampString(args.finishedAt)
    : null) ?? now;
  const queuedAt = args.queuedAt !== undefined ? optionalTimestampString(args.queuedAt) : null;
  // ⭐ 耗时口径：显式传入优先；否则**从真实时间戳算**；都拿不到才 null。
  const durationSeconds =
    optNum(args.durationSeconds) ?? secondsBetween(startedAt, finishedAt);
  // ⭐ 等待时长：显式传入优先；否则由 queuedAt → startedAt 算。
  const explicitWait = args.waitSeconds !== undefined ? optNum(args.waitSeconds) : null;
  const waitSeconds =
    explicitWait ?? (queuedAt ? secondsBetween(queuedAt, startedAt) : null);

  db.prepare(
    `INSERT OR REPLACE INTO task_executions
       (id, task_id, started_at, finished_at, status, result, error,
        duration_seconds, queued_at, wait_seconds, session_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    String(args.execId ?? ''),
    taskId,
    startedAt,
    finishedAt,
    String(args.status ?? ''),
    opt(args.result),
    opt(args.error),
    durationSeconds,
    queuedAt,
    waitSeconds,
    // ⭐ v1.0.35 / plan 134 —— **当次真的用的**会话 key（事实自带寻址，不靠推导）。
    //   缺省 ⇒ null（老前端 / 非定时任务）⇒ 界面不显示「查看会话」。
    opt(args.sessionKey),
  );

  const newRunCount = num(task.run_count) + 1;
  const triggerConfig = parseTriggerConfig(task.trigger_config);
  const computedNextRun = calculateNextRun(String(task.trigger_type ?? ''), triggerConfig);
  const updatedAt = nowRfc3339();

  // ⭐⭐ v1.0.36 / plan 138 —— **`next_run` 只在「已过期」时才推进**。
  //
  // 为什么：新路径下 `next_run` 在**触发那一刻**就推进好了
  // （cron-service 的「触发即推进」⇒ 运行期间界面看到的是真正的下一次）
  // ⇒ 这里再**无条件**重算，等于把同一个排期算两次（跨过 cron 边界时两次结果
  // 不同 ⇒ 排期漂移）。
  //
  // ⇒ 规则（自愈式）：
  // - DB 的 `next_run` 已是**未来** ⇒ 原样保留（触发时算好的那个）；
  // - 仍是**过期值**（老数据 / 被人手工改过 / 触发时没推进成功）⇒ 推进一次。
  const existingNextRunMs = timestampMs(task.next_run);
  const keepNextRun = existingNextRunMs !== null && existingNextRunMs > Date.now();
  const nextRun = keepNextRun ? opt(task.next_run) : computedNextRun;

  db.prepare(
    'UPDATE scheduled_tasks SET run_count = ?, last_run = ?, next_run = ?, updated_at = ? WHERE id = ?',
  ).run(newRunCount, now, nextRun, updatedAt, taskId);

  // ⭐ once 类型 ⇒ 标记完成（否则会一直触发）
  if (String(task.trigger_type ?? '') === 'once') {
    db.prepare('UPDATE scheduled_tasks SET status = ?, updated_at = ? WHERE id = ?').run(
      'completed',
      updatedAt,
      taskId,
    );
  }

  const record = db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(taskId) as
    | Row
    | undefined;
  if (!record) throw new Error('ScheduledTask not found after update');
  return toResponse(record);
}
