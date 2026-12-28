/**
 * managed-issues/employee.ts —— ⭐ **承接单执行员工**的唯一解析口
 * （2026-12-11 · 用户批注：「期望指定给某个员工」）。
 *
 * ## 为什么要有它
 *
 * 旧实现（`boot.ts`）**只看环境变量**、兜底 `'issue-fixer'`：
 *   `CLAWDAO_MANAGED_EMPLOYEE_ID` → `CLAWDAO_ISSUE_AGENT_EMPLOYEE_ID` → `'issue-fixer'`
 * ⇒ 服务端 `auto_manage.assigneeId`（用户在「发现 › 反馈」里指定的执行人）**完全不生效**
 *   ⇒ 界面上写着「指派给张三」，实际跑的是 `issue-fixer`（**静默错配**，与定时任务
 *   plan 134 修掉的是同一类 bug）。
 *
 * ## 口径（优先级从高到低，**不猜**）
 *
 * 1. `managed_issues.assignee_id` —— 本机执行侧登记的指定人（enqueue 时带进来）；
 * 2. 服务端 `auto_manage.assigneeId` 快照 —— 用户在托管时指定的人；
 * 3. 环境变量 `CLAWDAO_MANAGED_EMPLOYEE_ID`；
 * 4. 环境变量 `CLAWDAO_ISSUE_AGENT_EMPLOYEE_ID`；
 * 5. `'issue-fixer'`（历史兜底，保证存量单继续跑）。
 *
 * ⚠️ 全空/全空白一律当「没指定」继续往下走，**不**把空串当 id 用。
 *
 * @module server/managed-issues/employee
 */

/** 兜底执行人（历史行为，存量单靠它继续跑）。 */
export const DEFAULT_MANAGED_EMPLOYEE_ID = 'issue-fixer';

export interface ManagedEmployeeInput {
  /** `managed_issues.assignee_id`（本机执行侧登记）。 */
  assigneeId?: string | null;
  /** 服务端 `auto_manage` 快照（**展示缓存**，这里只读 `assigneeId` 键）。 */
  autoManage?: Record<string, unknown> | null;
  /** 环境变量（默认 `process.env`；测试注入）。 */
  env?: Record<string, string | undefined>;
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 解析承接单的执行员工 id（**唯一实现**）。 */
export function resolveManagedEmployeeId(input: ManagedEmployeeInput = {}): string {
  const env = input.env ?? process.env;
  const fromRow = clean(input.assigneeId);
  if (fromRow) return fromRow;
  const fromAutoManage = clean(input.autoManage?.assigneeId);
  if (fromAutoManage) return fromAutoManage;
  const fromEnv = clean(env.CLAWDAO_MANAGED_EMPLOYEE_ID) || clean(env.CLAWDAO_ISSUE_AGENT_EMPLOYEE_ID);
  if (fromEnv) return fromEnv;
  return DEFAULT_MANAGED_EMPLOYEE_ID;
}

/**
 * ⭐ 每次执行的**会话 id**（与定时任务同一模型：**一次执行一个会话**）。
 *
 * 旧实现是固定的 `managed-<publicNo>` ⇒ 同一条单重跑 N 次都写进同一个会话
 * ⇒ 执行历史里「点第 2 次」看到的却是 1~2 次累积的内容（与 plan 133 的问题同款）。
 * 现在带 `execId` ⇒ 每次执行独立会话，历史与对话一一对应。
 */
export function managedSessionIdOf(publicNo: string, execId: string): string {
  return `managed-${publicNo}-${execId}`;
}
