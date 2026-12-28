/**
 * v1.0.26 — Goal System 共享类型（plan 29 §4.3）。
 *
 * 与 Rust `goal_store::SessionGoal`（serde camelCase）1:1 对齐。
 * 前端所有 Goal 相关模块（GoalService / GoalContinuation / goalSlice / UI）
 * 统一从这里 import，避免各自声明漂移。
 */

/** Goal 生命周期状态（6 态，与 Rust `SessionGoalStatus` snake_case 对齐） */
export type SessionGoalStatus =
  | 'active'
  | 'paused'
  | 'blocked'
  | 'usage_limited'
  | 'budget_limited'
  | 'complete';

/** session_goals 表一行的完整投影 */
export interface SessionGoal {
  sessionId: string;
  goalId: string;
  objective: string;
  status: SessionGoalStatus;
  /** token 预算；null/undefined 表示无上限 */
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  /** epoch millis */
  createdAt: number;
  updatedAt: number;
}

/** IPC `account_goal_usage` 返回结构（与 Rust GoalAccountingOutcome 对齐） */
export interface GoalAccountingOutcome {
  goal: SessionGoal;
  /** 本次计费是否触发了状态迁移（active → budget_limited） */
  statusChanged: boolean;
}

// Vite/esbuild returns empty content when a .ts file is 100% types, breaking
// ESM imports downstream. This runtime marker keeps the file as a valid
// ES module — same workaround as services/llm/types.ts.
export const __TYPES_MODULE_MARKER = true;
