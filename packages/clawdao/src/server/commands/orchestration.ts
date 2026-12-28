/**
 * `orchestration_*` 命令的 **sidecar 原生实现** —— plan 076 W3（补齐浏览器形态缺口）。
 *
 * 10 条命令，契约逐字对齐 Rust `commands/orchestration.rs`
 * + `orchestration_store.rs`。
 *
 * ## ⭐ 命名规则（两套并存，别「顺手统一」）
 *
 * - **命令参数**：camelCase（Tauri v2 的规则 —— Rust 的 `strategy_id`
 *   在 JS 侧就是 `strategyId`）。
 * - **响应字段**：camelCase（Rust 的 `OrchestrationStrategy` /
 *   `OrchestrationSubStrategy` / `StrategyWithSubs` 都带
 *   `#[serde(rename_all = "camelCase")]`）。
 * - **状态枚举值**：**snake_case**（`StrategyStatus` / `SubStrategyStatus`
 *   都带 `#[serde(rename_all = "snake_case")]` ⇒ `awaiting_ceo`）。
 *
 * ## ⭐ 表结构的事实来源
 *
 * `packages/clawdao/migrations/159~161_schema.sql` —— **共享 schema 的一部分**
 * （plan 076 W6 起 `.sql` 就是唯一事实来源）⇒ **本文件不改 schema**。
 *
 * ## ⭐ 外键：与 Rust 对齐（见 `../sqlite-fk.ts` 的说明）
 *
 * `orchestration_strategies.goal_id` 的外键指向 `session_goals(session_id)`，
 * 但**前端传的是 `goal.goalId`（UUID）** ⇒ 开着外键必然违约；
 * Rust 的 sqlx 默认不开外键 ⇒ 这里临时关掉（否则浏览器形态的 CEO 编排链路直接挂）。
 */

import { randomUUID } from 'crypto';

import { getMainDb } from '../db';
import { withoutForeignKeys } from '../sqlite-fk';

/* ------------------------------------------------------------------ 类型 */

/** Rust `StrategyStatus`（snake_case 枚举）。 */
export type StrategyStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'awaiting_ceo'
  | 'cancelled';

/** Rust `SubStrategyStatus`（snake_case 枚举）。 */
export type SubStrategyStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'retrying'
  | 'awaiting_ceo';

/** Rust `OrchestrationStrategy`（serde camelCase）。 */
export interface OrchestrationStrategy {
  id: string;
  goalId: string;
  mode: string;
  description: string;
  status: StrategyStatus;
  /** epoch millis */
  createdAt: number;
  /** epoch millis */
  updatedAt: number;
}

/** Rust `OrchestrationSubStrategy`（serde camelCase）。 */
export interface OrchestrationSubStrategy {
  id: string;
  strategyId: string;
  parentId: string | null;
  employeeId: string;
  employeeName: string;
  mode: string;
  taskDescription: string;
  inputContext: string | null;
  outputContext: string | null;
  outputKey: string | null;
  expectedOutput: string | null;
  status: SubStrategyStatus;
  retryPolicy: string;
  retryCount: number;
  /** epoch millis */
  startedAt: number | null;
  /** epoch millis */
  completedAt: number | null;
  errorMessage: string | null;
  timeoutMs: number;
  sortOrder: number;
  /** epoch millis */
  createdAt: number;
  /** epoch millis */
  updatedAt: number;
}

/** Rust `StrategyWithSubs`（serde camelCase）。 */
export interface StrategyWithSubs {
  strategy: OrchestrationStrategy;
  subStrategies: OrchestrationSubStrategy[];
}

/* ------------------------------------------------------------- 内部工具 */

type Row = Record<string, string | number | null>;

const STRATEGY_STATUSES: readonly StrategyStatus[] = [
  'pending',
  'running',
  'completed',
  'failed',
  'awaiting_ceo',
  'cancelled',
];

const SUB_STATUSES: readonly SubStrategyStatus[] = [
  'pending',
  'running',
  'completed',
  'failed',
  'skipped',
  'retrying',
  'awaiting_ceo',
];

/** `orchestration_strategies.mode` 的 CHECK 约束。 */
const STRATEGY_MODES: readonly string[] = ['serial', 'parallel', 'conditional'];

/** `orchestration_sub_strategies.mode` 的 CHECK 约束。 */
const SUB_MODES: readonly string[] = ['serial', 'parallel'];

/** `orchestration_sub_strategies.retry_policy` 的 CHECK 约束。 */
const RETRY_POLICIES: readonly string[] = [
  'none',
  'retry_once',
  'skip_on_fail',
  'escalate_to_ceo',
];

function str(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

function optStr(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return String(value);
}

function num(value: unknown, fallback = 0): number {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function assertStrategyStatus(value: unknown): StrategyStatus {
  const s = str(value);
  if (!STRATEGY_STATUSES.includes(s as StrategyStatus)) {
    throw new Error(
      `unknown strategy status: ${s} (expected one of ${STRATEGY_STATUSES.join(', ')})`,
    );
  }
  return s as StrategyStatus;
}

function assertSubStatus(value: unknown): SubStrategyStatus {
  const s = str(value);
  if (!SUB_STATUSES.includes(s as SubStrategyStatus)) {
    throw new Error(
      `unknown sub-strategy status: ${s} (expected one of ${SUB_STATUSES.join(', ')})`,
    );
  }
  return s as SubStrategyStatus;
}

function assertIn(value: unknown, allowed: readonly string[], label: string): string {
  const s = str(value);
  if (!allowed.includes(s)) {
    throw new Error(`invalid ${label}: ${s} (expected one of ${allowed.join(', ')})`);
  }
  return s;
}

function toStrategy(r: Row): OrchestrationStrategy {
  return {
    id: str(r.id),
    goalId: str(r.goal_id),
    mode: str(r.mode),
    description: str(r.description),
    status: str(r.status, 'pending') as StrategyStatus,
    createdAt: num(r.created_at_ms),
    updatedAt: num(r.updated_at_ms),
  };
}

function toSub(r: Row): OrchestrationSubStrategy {
  return {
    id: str(r.id),
    strategyId: str(r.strategy_id),
    parentId: optStr(r.parent_id),
    employeeId: str(r.employee_id),
    employeeName: str(r.employee_name),
    mode: str(r.mode, 'serial'),
    taskDescription: str(r.task_description),
    inputContext: optStr(r.input_context),
    outputContext: optStr(r.output_context),
    outputKey: optStr(r.output_key),
    expectedOutput: optStr(r.expected_output),
    status: str(r.status, 'pending') as SubStrategyStatus,
    retryPolicy: str(r.retry_policy, 'retry_once'),
    retryCount: num(r.retry_count),
    startedAt: r.started_at_ms === null ? null : num(r.started_at_ms),
    completedAt: r.completed_at_ms === null ? null : num(r.completed_at_ms),
    errorMessage: optStr(r.error_message),
    timeoutMs: num(r.timeout_ms, 300000),
    sortOrder: num(r.sort_order),
    createdAt: num(r.created_at_ms),
    updatedAt: num(r.updated_at_ms),
  };
}

/** 写一行（外键临时关闭 —— 见文件头说明）。 */
function run(sql: string, ...params: unknown[]): void {
  withoutForeignKeys(() => {
    getMainDb()
      .prepare(sql)
      .run(...(params as never[]));
  });
}

function getStrategyRow(strategyId: string): Row | undefined {
  return getMainDb()
    .prepare('SELECT * FROM orchestration_strategies WHERE id = ?')
    .get(strategyId) as Row | undefined;
}

function getSubRow(subId: string): Row | undefined {
  return getMainDb()
    .prepare('SELECT * FROM orchestration_sub_strategies WHERE id = ?')
    .get(subId) as Row | undefined;
}

/** 取子策略；没有 ⇒ 抛 Rust 侧同名的错误。 */
function requireSub(subId: string): OrchestrationSubStrategy {
  const row = getSubRow(subId);
  if (!row) throw new Error('orchestration strategy not found');
  return toSub(row);
}

/* ------------------------------------------------------------ 命令实现 */

/** `create_orchestration_strategy` —— 建一个策略（初始 status=pending）。 */
export function orchestrationCreateStrategy(
  args: Record<string, unknown>,
): OrchestrationStrategy {
  const goalId = str(args.goalId);
  const mode = assertIn(args.mode, STRATEGY_MODES, 'orchestration mode');
  const description = str(args.description);
  const now = Date.now();
  const strategy: OrchestrationStrategy = {
    id: randomUUID(),
    goalId,
    mode,
    description,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  };
  run(
    'INSERT INTO orchestration_strategies ' +
      '(id, goal_id, mode, description, status, created_at_ms, updated_at_ms) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?)',
    strategy.id,
    strategy.goalId,
    strategy.mode,
    strategy.description,
    strategy.status,
    strategy.createdAt,
    strategy.updatedAt,
  );
  return strategy;
}

/** `create_orchestration_sub_strategy` —— 建一个子策略。 */
export function orchestrationCreateSubStrategy(
  args: Record<string, unknown>,
): OrchestrationSubStrategy {
  const strategyId = str(args.strategyId);
  const parentId = optStr(args.parentId);
  const employeeId = str(args.employeeId);
  const employeeName = str(args.employeeName);
  const mode = assertIn(args.mode, SUB_MODES, 'sub-strategy mode');
  const taskDescription = str(args.taskDescription);
  const outputKey = optStr(args.outputKey);
  const retryPolicy = assertIn(args.retryPolicy, RETRY_POLICIES, 'retry policy');
  const timeoutMs = num(args.timeoutMs, 300000);
  const sortOrder = num(args.sortOrder);
  const now = Date.now();

  const sub: OrchestrationSubStrategy = {
    id: randomUUID(),
    strategyId,
    parentId,
    employeeId,
    employeeName,
    mode,
    taskDescription,
    inputContext: null,
    outputContext: null,
    outputKey,
    expectedOutput: null,
    status: 'pending',
    retryPolicy,
    retryCount: 0,
    startedAt: null,
    completedAt: null,
    errorMessage: null,
    timeoutMs,
    sortOrder,
    createdAt: now,
    updatedAt: now,
  };
  run(
    'INSERT INTO orchestration_sub_strategies ' +
      '(id, strategy_id, parent_id, employee_id, employee_name, mode, ' +
      'task_description, output_key, retry_policy, timeout_ms, sort_order, ' +
      'status, retry_count, created_at_ms, updated_at_ms) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)',
    sub.id,
    sub.strategyId,
    sub.parentId,
    sub.employeeId,
    sub.employeeName,
    sub.mode,
    sub.taskDescription,
    sub.outputKey,
    sub.retryPolicy,
    sub.timeoutMs,
    sub.sortOrder,
    sub.status,
    sub.createdAt,
    sub.updatedAt,
  );
  return sub;
}

/** `get_orchestration_strategy` —— 取策略 + 它的子策略（没有 ⇒ null）。 */
export function orchestrationGetStrategy(
  args: Record<string, unknown>,
): StrategyWithSubs | null {
  const strategyId = str(args.strategyId);
  const row = getStrategyRow(strategyId);
  if (!row) return null;
  const subs = getMainDb()
    .prepare(
      'SELECT * FROM orchestration_sub_strategies WHERE strategy_id = ? ORDER BY sort_order ASC',
    )
    .all(strategyId) as Row[];
  return { strategy: toStrategy(row), subStrategies: subs.map(toSub) };
}

/** `list_orchestration_strategies` —— 列某个 goal 的策略（`created_at_ms DESC`）。 */
export function orchestrationListStrategies(
  args: Record<string, unknown>,
): OrchestrationStrategy[] {
  const rows = getMainDb()
    .prepare(
      'SELECT * FROM orchestration_strategies WHERE goal_id = ? ORDER BY created_at_ms DESC',
    )
    .all(str(args.goalId)) as Row[];
  return rows.map(toStrategy);
}

/** `update_orchestration_strategy_status` —— 改策略状态。 */
export function orchestrationUpdateStrategyStatus(
  args: Record<string, unknown>,
): OrchestrationStrategy {
  const strategyId = str(args.strategyId);
  const status = assertStrategyStatus(args.status);
  const now = Date.now();
  run(
    'UPDATE orchestration_strategies SET status = ?, updated_at_ms = ? WHERE id = ?',
    status,
    now,
    strategyId,
  );
  const row = getStrategyRow(strategyId);
  if (!row) throw new Error('orchestration strategy not found');
  return toStrategy(row);
}

/** `mark_orchestration_sub_running` —— 子策略开始执行。 */
export function orchestrationMarkSubRunning(
  args: Record<string, unknown>,
): OrchestrationSubStrategy {
  const subId = str(args.subId);
  const now = Date.now();
  run(
    'UPDATE orchestration_sub_strategies ' +
      "SET status = 'running', started_at_ms = ?, updated_at_ms = ? WHERE id = ?",
    now,
    now,
    subId,
  );
  return requireSub(subId);
}

/** `mark_orchestration_sub_completed` —— 子策略完成（写 output_context）。 */
export function orchestrationMarkSubCompleted(
  args: Record<string, unknown>,
): OrchestrationSubStrategy {
  const subId = str(args.subId);
  const outputContext = optStr(args.outputContext);
  const now = Date.now();
  run(
    'UPDATE orchestration_sub_strategies ' +
      "SET status = 'completed', output_context = ?, completed_at_ms = ?, updated_at_ms = ? " +
      'WHERE id = ?',
    outputContext,
    now,
    now,
    subId,
  );
  return requireSub(subId);
}

/** `mark_orchestration_sub_failed` —— 子策略失败（retry_count + 1）。 */
export function orchestrationMarkSubFailed(
  args: Record<string, unknown>,
): OrchestrationSubStrategy {
  const subId = str(args.subId);
  const errorMessage = str(args.errorMessage);
  const now = Date.now();
  run(
    'UPDATE orchestration_sub_strategies ' +
      "SET status = 'failed', error_message = ?, retry_count = retry_count + 1, " +
      'updated_at_ms = ? WHERE id = ?',
    errorMessage,
    now,
    subId,
  );
  return requireSub(subId);
}

/** `set_orchestration_sub_status` —— 子策略状态直写（retrying / skipped / awaiting_ceo…）。 */
export function orchestrationSetSubStatus(
  args: Record<string, unknown>,
): OrchestrationSubStrategy {
  const subId = str(args.subId);
  const status = assertSubStatus(args.status);
  const now = Date.now();
  run(
    'UPDATE orchestration_sub_strategies SET status = ?, updated_at_ms = ? WHERE id = ?',
    status,
    now,
    subId,
  );
  return requireSub(subId);
}

/** `set_orchestration_sub_input_context` —— 写子策略的 input_context（pipeline 上下文路由）。 */
export function orchestrationSetSubInputContext(
  args: Record<string, unknown>,
): void {
  const subId = str(args.subId);
  const inputContext = str(args.inputContext);
  const now = Date.now();
  run(
    'UPDATE orchestration_sub_strategies SET input_context = ?, updated_at_ms = ? WHERE id = ?',
    inputContext,
    now,
    subId,
  );
}
