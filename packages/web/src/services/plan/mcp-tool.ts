/**
 * v1.0.26 — update_plan MCP 工具（plan 30 §5.1 / Stage A A-2）。
 *
 * 与 goal 工具同一形态：导出「定义 + handler」，由 Agent 工具执行层挂载。
 * 校验规则（§5.1）：
 *   1. plan 至少一个 step；
 *   2. 至多一个 in_progress；
 *   3. status 必须是 pending / in_progress / completed；
 *   4. step 文本 trim 后非空。
 *
 * ⭐ v1.0.33 / fix-32 W1 —— 规则 2 的**实现**搬到了
 * `packages/clawdao/src/shared/plan-normalize.ts`（sidecar 相对引用 +
 * web 走 `@clawdao/clawdao/shared/plan-normalize` 别名）⇒ **一份实现、
 * 两个消费者**（与本仓人话层 `shared/exec-summary.ts` 同一范式）。
 *
 * ⭐ 规则 2 的**语义**也变了：多个 `in_progress` 不再**硬拒**，而是**归一化**
 * （保留第一个，其余降级为 pending）。硬拒会让计划快照不落地 ⇒
 * 「计划 0/7」永远不动 + 消息流与弹窗显示不同快照（2026-10-25 实测）。
 *
 * @module services/plan/mcp-tool
 */

import type { PlanItem, StepStatus, UpdatePlanArgs } from '@clawdao/shared-types';
import { normalizePlanArgs, PLAN_STATUSES } from '@clawdao/clawdao/shared/plan-normalize';
import { emitPlanUpdated } from './planBridge';

export interface PlanToolCall {
  name: string;
  arguments: Record<string, unknown>;
  /** 调用发生所在的 session（由执行层注入，agent 不可伪造） */
  sessionId: string;
}

export interface PlanToolResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

const VALID_STATUSES: readonly StepStatus[] = PLAN_STATUSES;

/**
 * ⭐ 失败码 → 英文文案（web 侧既有措辞不变，避免界面文案漂移）。
 *
 * ⭐ 归一化（多个 in_progress）**不在这里失败** ⇒ 这张表里没有
 * 「at most one」这一项 —— 它已被归一化取代（fix-32 W1）。
 */
const ERROR_TEXT: Record<string, string> = {
  INVALID_PLAN: 'plan must have at least one item',
  INVALID_STEP: 'step must be a non-empty string',
  INVALID_STATUS: `status must be one of: ${VALID_STATUSES.join(', ')}`,
  INVALID_EXPLANATION: 'explanation must be a string',
};

/**
 * 校验 + 归一化 update_plan 参数。纯函数，供 handler 与测试复用。
 *
 * ⭐ 归一化规则本体在 `packages/clawdao/src/shared/plan-normalize.ts`
 * （sidecar 同源引用）⇒ **两侧不可能漂移**。
 */
export function validatePlanArgs(
  raw: Record<string, unknown>,
): { ok: true; args: UpdatePlanArgs } | { ok: false; error: string } {
  const result = normalizePlanArgs(raw);
  // ⭐ 判别用 `kind`（字符串）而不是 `ok`（布尔）：前端 tsconfig 是
  // `"strict": false` ⇒ 布尔字面量**不会**让 TS 收窄联合类型。
  if (result.kind === 'error') {
    return { ok: false, error: ERROR_TEXT[result.code] ?? result.error };
  }
  const args: UpdatePlanArgs = { plan: result.args.plan as PlanItem[] };
  if (result.args.explanation !== undefined) args.explanation = result.args.explanation;
  return { ok: true, args };
}

/** update_plan 工具定义（与 §5.1 Tool Spec 对齐） */
export const updatePlanToolDefinition = {
  name: 'update_plan',
  description: `Updates the task plan.
Provide an optional explanation and a list of plan items, each with a step and status.
At most one step can be in_progress at a time.`,
  parameters: {
    type: 'object',
    properties: {
      explanation: {
        type: 'string',
        description: 'Optional explanation for this plan update.',
      },
      plan: {
        type: 'array',
        description: 'The list of steps',
        items: {
          type: 'object',
          properties: {
            step: { type: 'string', description: 'Task step text.' },
            status: {
              type: 'string',
              enum: ['pending', 'in_progress', 'completed'],
              description: 'Step status.',
            },
          },
          required: ['step', 'status'],
        },
      },
    },
    required: ['plan'],
  },
} as const;

/** update_plan handler：校验 → emitPlanUpdated（Redux + 订阅者）。 */
export async function handleUpdatePlan(call: PlanToolCall): Promise<PlanToolResult> {
  const validated = validatePlanArgs(call.arguments);
  if (validated.ok === false) return { ok: false, error: validated.error };
  emitPlanUpdated(call.sessionId, validated.args);
  return { ok: true, data: 'Plan updated' };
}
