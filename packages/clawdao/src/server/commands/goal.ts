/**
 * `goal_*` 命令的 **sidecar 原生实现** —— plan 076 W3（补齐浏览器形态缺口）。
 *
 * 12 条命令，契约逐字对齐 Rust `commands/goal.rs` + `goal_store.rs`
 * + `goal_accounting.rs`。
 *
 * ## ⭐ 命名规则（两套并存，别「顺手统一」）
 *
 * - **命令参数**：camelCase（Tauri v2 的规则 —— Rust 的 `session_id`
 *   在 JS 侧就是 `sessionId`）。
 * - **响应字段**：camelCase（Rust 的 `SessionGoal` / `GoalAccountingOutcome`
 *   都带 `#[serde(rename_all = "camelCase")]`）。
 * - **状态枚举值**：**snake_case**（Rust 的 `SessionGoalStatus` 带
 *   `#[serde(rename_all = "snake_case")]` ⇒ `usage_limited` / `budget_limited`）。
 *
 * ## ⭐ 表结构的事实来源
 *
 * `packages/clawdao/migrations/156~158_schema.sql` —— **共享 schema 的一部分**
 * （plan 076 W6 起 `.sql` 就是唯一事实来源）⇒ **本文件不改 schema**。
 *
 * ## ⭐ 外键：与 Rust 对齐（见 `../sqlite-fk.ts` 的说明）
 *
 * Rust 的 sqlx 默认**不开**外键 ⇒ 这里的写入也临时关掉，
 * 否则「给没有目标的 session 打延迟标记」「用 `goal.goalId` 建编排策略」
 * 「清目标」三件事会在浏览器形态下撞 `FOREIGN KEY constraint failed`。
 */

import { randomUUID } from 'crypto';

import { getMainDb } from '../db';
import { withoutForeignKeys } from '../sqlite-fk';

/* ------------------------------------------------------------------ 类型 */

/** Rust `SessionGoalStatus`（snake_case 枚举）。 */
export type SessionGoalStatus =
  | 'active'
  | 'paused'
  | 'blocked'
  | 'usage_limited'
  | 'budget_limited'
  | 'complete';

/** Rust `SessionGoal`（serde camelCase）。 */
export interface SessionGoal {
  sessionId: string;
  goalId: string;
  objective: string;
  status: SessionGoalStatus;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  /** epoch millis */
  createdAt: number;
  /** epoch millis */
  updatedAt: number;
}

/** Rust `GoalAccountingOutcome`（serde camelCase）。 */
export interface GoalAccountingOutcome {
  goal: SessionGoal;
  /** 本次计费是否触发了状态迁移（active → budget_limited） */
  statusChanged: boolean;
}

/** Rust `create_goal` 的入参（camelCase；`token_budget` 是 `Option<i64>`）。 */
export interface CreateGoalInput {
  sessionId: string;
  objective: string;
  tokenBudget?: number | null;
}

/* ------------------------------------------------------------- 内部工具 */

type Row = Record<string, string | number | null>;

/** objective 最大长度（与 §4.1 的 CHECK 约束一致）。 */
const OBJECTIVE_MAX_LEN = 4000;

const GOAL_STATUSES: readonly SessionGoalStatus[] = [
  'active',
  'paused',
  'blocked',
  'usage_limited',
  'budget_limited',
  'complete',
];

/** Rust `SessionGoalStatus::can_transition`：`complete` 是终态，且不许原地不动。 */
function canTransition(from: SessionGoalStatus, to: SessionGoalStatus): boolean {
  return from !== 'complete' && from !== to;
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

function num(value: unknown, fallback = 0): number {
  const n = optNum(value);
  return n === null ? fallback : n;
}

/** Rust `i64::saturating_add` 的等价物（不溢出回绕）。 */
function saturatingAdd(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isFinite(sum)) return Number.MAX_SAFE_INTEGER;
  return Math.min(sum, Number.MAX_SAFE_INTEGER);
}

/** Rust 用 `chars().count()` 数长度（Unicode 标量）⇒ 不能用 JS 的 `.length`。 */
function charCount(s: string): number {
  return [...s].length;
}

function assertGoalStatus(value: unknown): SessionGoalStatus {
  const s = str(value);
  if (!GOAL_STATUSES.includes(s as SessionGoalStatus)) {
    throw new Error(
      `unknown goal status: ${s} (expected one of ${GOAL_STATUSES.join(', ')})`,
    );
  }
  return s as SessionGoalStatus;
}

function toGoal(r: Row): SessionGoal {
  return {
    sessionId: str(r.session_id),
    goalId: str(r.goal_id),
    objective: str(r.objective),
    status: str(r.status, 'active') as SessionGoalStatus,
    tokenBudget: optNum(r.token_budget),
    tokensUsed: num(r.tokens_used),
    timeUsedSeconds: num(r.time_used_seconds),
    createdAt: num(r.created_at_ms),
    updatedAt: num(r.updated_at_ms),
  };
}

/** 读一行 `session_goals`（没有 ⇒ undefined）。 */
function getGoalRow(sessionId: string): Row | undefined {
  return getMainDb()
    .prepare('SELECT * FROM session_goals WHERE session_id = ?')
    .get(sessionId) as Row | undefined;
}

/** 写一行（外键临时关闭 —— 见文件头说明）。 */
function run(sql: string, ...params: unknown[]): void {
  withoutForeignKeys(() => {
    getMainDb()
      .prepare(sql)
      .run(...(params as never[]));
  });
}

/** 删掉 deferral 标记（Rust 侧手动做，因为 sqlx 不开外键、不级联）。 */
function clearDeferralRow(sessionId: string): void {
  getMainDb()
    .prepare('DELETE FROM goal_continuation_deferrals WHERE session_id = ?')
    .run(sessionId);
}

/** 用户侧全量状态迁移（带状态机守卫）。 */
function updateStatusUser(sessionId: string, status: SessionGoalStatus): SessionGoal {
  const current = getGoalRow(sessionId);
  if (!current) throw new Error('goal not found for session');
  const from = str(current.status, 'active') as SessionGoalStatus;
  if (!canTransition(from, status)) throw new Error('invalid goal status transition');
  const now = Date.now();
  run(
    'UPDATE session_goals SET status = ?, updated_at_ms = ? WHERE session_id = ?',
    status,
    now,
    sessionId,
  );
  const updated = getGoalRow(sessionId);
  if (!updated) throw new Error('goal not found for session');
  return toGoal(updated);
}

/** 校验 objective（trim 后非空 + 长度上限）。 */
function normalizeObjective(value: unknown): string {
  const objective = str(value).trim();
  if (objective.length === 0) throw new Error('objective must not be empty');
  if (charCount(objective) > OBJECTIVE_MAX_LEN) {
    throw new Error(`objective exceeds ${OBJECTIVE_MAX_LEN} characters`);
  }
  return objective;
}

/* ------------------------------------------------------------ 命令实现 */

/** `create_goal` —— 建一个目标。 */
export function goalCreate(args: Record<string, unknown>): SessionGoal {
  const sessionId = str(args.sessionId);
  const objective = normalizeObjective(args.objective);
  const tokenBudget: CreateGoalInput['tokenBudget'] = optNum(args.tokenBudget);

  const existing = getGoalRow(sessionId);
  if (existing) {
    if (str(existing.status) !== 'complete') {
      throw new Error('session already has an unfinished goal');
    }
    // 完成的 goal 可被替换 —— 先清掉旧行（连带 deferral）。
    clearDeferralRow(sessionId);
    run('DELETE FROM session_goals WHERE session_id = ?', sessionId);
  }

  const now = Date.now();
  const goal: SessionGoal = {
    sessionId,
    goalId: randomUUID(),
    objective,
    status: 'active',
    tokenBudget,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    createdAt: now,
    updatedAt: now,
  };
  run(
    'INSERT INTO session_goals ' +
      '(session_id, goal_id, objective, status, token_budget, ' +
      'tokens_used, time_used_seconds, created_at_ms, updated_at_ms) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    goal.sessionId,
    goal.goalId,
    goal.objective,
    goal.status,
    goal.tokenBudget,
    goal.tokensUsed,
    goal.timeUsedSeconds,
    goal.createdAt,
    goal.updatedAt,
  );
  return goal;
}

/** `get_goal` —— 读当前 session 的目标（没有 ⇒ null）。 */
export function goalGet(args: Record<string, unknown>): SessionGoal | null {
  const row = getGoalRow(str(args.sessionId));
  return row ? toGoal(row) : null;
}

/** `list_goals` —— 全量列表（`updated_at_ms DESC`）。 */
export function goalList(): SessionGoal[] {
  const rows = getMainDb()
    .prepare('SELECT * FROM session_goals ORDER BY updated_at_ms DESC')
    .all() as Row[];
  return rows.map(toGoal);
}

/** `update_goal` —— Agent 侧状态更新（仅 complete / blocked + goalId 校验）。 */
export function goalUpdate(args: Record<string, unknown>): SessionGoal {
  const sessionId = str(args.sessionId);
  const status = assertGoalStatus(args.status);
  const expectedGoalId = str(args.expectedGoalId);

  const current = getGoalRow(sessionId);
  if (!current) throw new Error('goal not found for session');
  if (str(current.goal_id) !== expectedGoalId) {
    throw new Error('expected_goal_id does not match stored goal_id');
  }
  if (status !== 'complete' && status !== 'blocked') {
    throw new Error('invalid goal status transition');
  }
  const from = str(current.status, 'active') as SessionGoalStatus;
  if (!canTransition(from, status)) throw new Error('invalid goal status transition');

  const now = Date.now();
  run(
    'UPDATE session_goals SET status = ?, updated_at_ms = ? WHERE session_id = ?',
    status,
    now,
    sessionId,
  );
  const updated = getGoalRow(sessionId);
  if (!updated) throw new Error('goal not found for session');
  return toGoal(updated);
}

/** `pause_goal` —— 用户侧暂停。 */
export function goalPause(args: Record<string, unknown>): SessionGoal {
  return updateStatusUser(str(args.sessionId), 'paused');
}

/** `resume_goal` —— 用户侧恢复（→ active）。 */
export function goalResume(args: Record<string, unknown>): SessionGoal {
  return updateStatusUser(str(args.sessionId), 'active');
}

/** `update_goal_objective` —— 用户侧修改 objective。 */
export function goalUpdateObjective(args: Record<string, unknown>): SessionGoal {
  const sessionId = str(args.sessionId);
  const objective = normalizeObjective(args.objective);
  if (!getGoalRow(sessionId)) throw new Error('goal not found for session');
  const now = Date.now();
  run(
    'UPDATE session_goals SET objective = ?, updated_at_ms = ? WHERE session_id = ?',
    objective,
    now,
    sessionId,
  );
  const updated = getGoalRow(sessionId);
  if (!updated) throw new Error('goal not found for session');
  return toGoal(updated);
}

/** `clear_goal` —— 清掉目标（连带 deferral 标记）。 */
export function goalClear(args: Record<string, unknown>): boolean {
  const sessionId = str(args.sessionId);
  clearDeferralRow(sessionId);
  // ⚠️ 必须关外键：`orchestration_strategies.goal_id` 引用着本表（NO ACTION）
  //   ⇒ 开着外键时删目标会被反向卡住（Rust 侧无外键 ⇒ 允许留孤儿行）。
  const result = withoutForeignKeys(() =>
    getMainDb().prepare('DELETE FROM session_goals WHERE session_id = ?').run(sessionId),
  );
  return Number(result.changes) > 0;
}

/** `account_goal_usage` —— 系统内部计费入口（token tracker 每轮调用）。 */
export function goalAccountUsage(args: Record<string, unknown>): GoalAccountingOutcome {
  const sessionId = str(args.sessionId);
  const tokenDelta = num(args.tokenDelta);
  const timeDeltaSeconds = num(args.timeDeltaSeconds);

  const current = getGoalRow(sessionId);
  if (!current) throw new Error('goal not found for session');

  let status = str(current.status, 'active') as SessionGoalStatus;
  let tokensUsed = num(current.tokens_used);
  let timeUsedSeconds = num(current.time_used_seconds);

  // ⚠️ 负增量忽略（计费只增不减）—— 与 Rust 的 `if delta > 0` 一致。
  if (tokenDelta > 0) tokensUsed = saturatingAdd(tokensUsed, tokenDelta);
  if (timeDeltaSeconds > 0) timeUsedSeconds = saturatingAdd(timeUsedSeconds, timeDeltaSeconds);

  // 预算超限判定：**仅 active 状态参与**；无预算永不超限；恰好达到预算也算超限。
  let statusChanged = false;
  if (status === 'active') {
    const budget = optNum(current.token_budget);
    if (budget !== null && tokensUsed >= budget) {
      status = 'budget_limited';
      statusChanged = true;
    }
  }

  const now = Date.now();
  run(
    'UPDATE session_goals SET status = ?, tokens_used = ?, time_used_seconds = ?, ' +
      'updated_at_ms = ? WHERE session_id = ?',
    status,
    tokensUsed,
    timeUsedSeconds,
    now,
    sessionId,
  );
  const updated = getGoalRow(sessionId);
  if (!updated) throw new Error('goal not found for session');
  return { goal: toGoal(updated), statusChanged };
}

/** `has_goal_deferral` —— 该 session 是否被打过「延续延迟」标记。 */
export function goalHasDeferral(args: Record<string, unknown>): boolean {
  const row = getMainDb()
    .prepare('SELECT 1 AS present FROM goal_continuation_deferrals WHERE session_id = ?')
    .get(str(args.sessionId));
  return row !== undefined;
}

/** `set_goal_deferral` —— 打「延续延迟」标记。 */
export function goalSetDeferral(args: Record<string, unknown>): void {
  const sessionId = str(args.sessionId);
  // ⚠️ 关外键：Rust 侧允许给「还没建目标」的 session 打标记。
  withoutForeignKeys(() => {
    getMainDb()
      .prepare('INSERT OR IGNORE INTO goal_continuation_deferrals (session_id) VALUES (?)')
      .run(sessionId);
  });
}

/** `clear_goal_deferral` —— 清掉「延续延迟」标记。 */
export function goalClearDeferral(args: Record<string, unknown>): void {
  getMainDb()
    .prepare('DELETE FROM goal_continuation_deferrals WHERE session_id = ?')
    .run(str(args.sessionId));
}
