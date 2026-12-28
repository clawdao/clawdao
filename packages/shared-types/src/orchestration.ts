/**
 * v1.0.26 — 数字员工编排（Employee Orchestration）共享类型（plan 31 §4.2）。
 *
 * 与 Rust orchestration_store 的 serde camelCase 投影 1:1 对齐。
 */

export type OrchestrationMode = 'serial' | 'parallel' | 'conditional';

export type StrategyStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'awaiting_ceo'
  | 'cancelled';

export type SubStrategyStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'retrying'
  | 'awaiting_ceo';

export type RetryPolicy = 'none' | 'retry_once' | 'skip_on_fail' | 'escalate_to_ceo';

export interface OrchestrationStrategy {
  id: string;
  goalId: string;
  mode: OrchestrationMode;
  description: string;
  status: StrategyStatus;
  createdAt: number;
  updatedAt: number;
}

export interface OrchestrationSubStrategy {
  id: string;
  strategyId: string;
  /**
   * 依赖的前驱子策略（serial 依赖链）。
   *
   * v1.0.33 / plan 053 §3.9：扩成 `string | string[]` ——
   * 用户要的「C 可能把 A 和 B 的结果一起执行」在单值 `parentId` 下**不成立**：
   * 单键只能挂一个前驱。
   *
   * ⚠️ **向后兼容**：单值仍然是合法写法，老数据 / 老 JSONL 不用迁。
   * `resolveInputContexts()` 把两种形态统一归一成数组。
   *
   * ⚠️ **顺序即语义**：数组按**声明顺序**求值与拼接，本轮**不做拓扑排序**。
   * 线性链（A→B→C）是当前唯一真实场景；带分叉乱序的 DAG 留 v1.0.34。
   *
   * @see docs/plans/v1/v1.0.32/53-ceo-orchestration-real.md §0.2.2
   */
  parentId?: string | string[] | null;
  employeeId: string;
  employeeName: string;
  mode: 'serial' | 'parallel';
  taskDescription: string;
  inputContext?: string | null;
  outputContext?: string | null;
  outputKey?: string | null;
  expectedOutput?: string | null;
  status: SubStrategyStatus;
  retryPolicy: RetryPolicy;
  retryCount: number;
  startedAt?: number | null;
  completedAt?: number | null;
  errorMessage?: string | null;
  timeoutMs: number;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

// ── 编排上下文（运行期，不落库） ──────────────────

export interface PipelineContext {
  runId: string;
  goalId: string;
  originalUserRequest: string;
  artifacts: Record<string, PipelineArtifact>;
  currentStep: string;
  errors: PipelineError[];
}

export interface PipelineArtifact {
  employeeId: string;
  /** 产出所属的子策略 ID（serial 链 parentId 查找用） */
  subId?: string;
  output: string;
  timestamp: number;
  mimeType?: string;
  filePath?: string;
}

export interface PipelineError {
  stepId: string;
  error: string;
  action: 'retry' | 'skip' | 'escalated';
}
