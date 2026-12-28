/**
 * planSteering — Plan 044 (W2): shared plan progress/use-rule texts.
 *
 * Single source of the two user/LLM-facing plan texts:
 *   1. `buildPlanSummary(plan)`      → 「Total steps: N, Completed: M, Current」 line
 *      + checkbox list (moved here from GoalSteering; no duplication).
 *   2. `planProgressPrompt(plan)`    → continuation/steering injection used by
 *      goal turns (GoalSteering), non-goal CEO/Employee turns and the guard.
 *   3. `buildPlanUseRules()`         → the plan-first rule text injected into
 *      CEO/Employee system prompts (Plan 044 R1: >2 expected tool calls must
 *      open with update_plan).
 *   4. `needsPlanReminder(...)`      → pure guard for "ran N tools with no plan".
 *
 * Dependency direction: goal → plan. `services/plan` never imports
 * `services/goal`, so generic sessions can depend on this module without
 * dragging goal types into their path.
 *
 * @module services/plan/planSteering
 */

import type { PlanItem, UpdatePlanArgs } from '@clawdao/shared-types';

/** Plan 044 R1 — expected tool-call count that triggers plan-first. */
export const PLAN_MIN_EXPECTED_TOOL_CALLS = 3;

/** Suggested step-count window for one update_plan snapshot. */
export const PLAN_RECOMMENDED_MIN_STEPS = 3;
export const PLAN_RECOMMENDED_MAX_STEPS = 12;

/** plan 30 §7.2 — N/M + current-step + checkbox list. */
export function buildPlanSummary(plan: UpdatePlanArgs | null | undefined): string {
  if (!plan || plan.plan.length === 0) return 'No plan has been created yet.';

  const total = plan.plan.length;
  const completed = plan.plan.filter((p) => p.status === 'completed').length;
  const current = plan.plan.find((p) => p.status === 'in_progress')?.step ?? '(none)';

  return [
    `Total steps: ${total}, Completed: ${completed}, Current: "${current}"`,
    ...plan.plan.map(
      (p: PlanItem) =>
        `  [${p.status === 'completed' ? '✓' : p.status === 'in_progress' ? '→' : ' '}] ${p.step}`,
    ),
  ].join('\n');
}

/**
 * Steering block telling the agent a plan exists and to keep it updated
 * via `update_plan`. Shared by GoalSteering.continuationPrompt (goal
 * path) and non-goal session steering.
 */
export function planProgressPrompt(plan: UpdatePlanArgs | null | undefined): string {
  return `Plan progress:
The current plan state is shown below. Update it with the update_plan tool when making progress.

${buildPlanSummary(plan)}`;
}

/**
 * Plan 044 R1 rule text — injected verbatim into CEO/Employee system
 * prompts (single source, no copy-paste between prompt files).
 */
export function buildPlanUseRules(): string {
  return `## 多步骤任务执行规则（必须遵守）

1. 当任务预计需要 **${PLAN_MIN_EXPECTED_TOOL_CALLS} 次及以上工具调用**（>2 步）时，**在发起第一个工具调用之前**先调用一次 \`update_plan\` 建立任务清单。
2. 步骤粒度收敛到 **${PLAN_RECOMMENDED_MIN_STEPS}-${PLAN_RECOMMENDED_MAX_STEPS} 条**；不要把每个原始工具调用都列成一条。
3. 同一时间**至多一个步骤为 in_progress**。
4. **每完成一步立即再次调用 \`update_plan\`**：将该步标为 completed，下一步标为 in_progress。
5. 全部步骤 completed 后再做收尾总结；禁止一口气执行 30+ 个工具调用而从不对计划做任何更新。
6. 若这是需要交给员工或编排的任务，先拆分再执行（本规则同样约束被派发方）。`;
}

/** Plan 047 §2.3.4 (W11) — 决策点处理 hard rule.
 *
 *  Inject AFTER `buildPlanUseRules()` so the LLM sees the workflow
 *  skeleton first (plan → split → execute) and then the decision-point
 *  rule that asks the user to confirm priorities before significant
 *  irreversible work.
 *
 *  The `ask_user_question` tool is registered sidecar-wide via
 *  extensions/ask-user-question.ts (W8) — no per-employee wiring
 *  needed. The Modal handles its own queue + cancel + timeout; the
 *  LLM just needs to know WHEN to call it.
 */
export function buildAskUserQuestionRules(): string {
  return `## 决策点处理（必须遵守）

任何以下情况**必须先**调 \`ask_user_question\` 弹 Modal 与用户对齐，再继续后续步骤：

- 任务可执行路径 > 1（多分支 / 多 trade-off）
- 优先级 / 排序不确定（无 clear default）
- 用户偏好 / 风格有歧义（"快/好/省"三选一）
- 跨多员工 / 多模块协作需要显式选择负责人

规则：
- 一次 ask 只问一件事（不要把多个问题混在一个 call 里）
- 最多 4 个选项（少即是多；2-3 是常态）
- \`header\` 最长 12 字符（"优先级"/"目标用户" 等短标签）
- 每个选项的 \`description\` 用一句话写清 trade-off
- 偏好有歧义时附 \`preview\`（ASCII mock-up / 例子 / 期望输出）

禁止：
- 用 prompt 注入替代 ask（用户看不到 = 决策无效）
- 反复问同一类问题（合并为一次 ask）
- 阻塞 plan flow —— 5 分钟不答超时即 fail-open 继续后续 turn（用户可主动 Esc 跳过）`;
}

/** Guard: after N tool calls with no plan snapshot, nudge plan-first. */
export function needsPlanReminder(
  plan: UpdatePlanArgs | null | undefined,
  toolCallCountSincePlan: number,
): boolean {
  return !plan && toolCallCountSincePlan >= PLAN_MIN_EXPECTED_TOOL_CALLS;
}
