/**
 * v1.0.26 — Todo List（任务清单）共享类型（plan 30 §4）。
 *
 * 与 Codex `update_plan` 工具协议对齐：
 *   - 步骤三态 pending / in_progress / completed
 *   - 至多一个 in_progress
 *   - 不做 SQLite 持久化，随会话消息流存在（决策 TDL-2）
 */

/** 步骤状态 */
export type StepStatus = 'pending' | 'in_progress' | 'completed';

/** 单一步骤 */
export interface PlanItem {
  /** 步骤描述（支持 Markdown，如文件路径可点击） */
  step: string;
  status: StepStatus;
}

/** update_plan 工具参数 */
export interface UpdatePlanArgs {
  /** 可选的整体进展说明 */
  explanation?: string;
  plan: PlanItem[];
}
