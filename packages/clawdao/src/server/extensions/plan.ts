/**
 * plan — Pi extension registering the `update_plan` tool (Plan 044 W1).
 *
 * Multi-step tasks (>2 expected tool calls) must open with an
 * `update_plan` call so the desktop can show a checkbox todo list and
 * steer the run step-by-step. The tool is intentionally side-effect
 * free here: the sidecar only validates the payload and echoes it back
 * inside the tool_result. ClawDao's desktop consumes that tool_result
 * event, validates again with its own `validatePlanArgs`, and mirrors
 * the snapshot into planSlice + the session message stream (TDL-2).
 *
 * Why sidecar, not desktop: Pi 0.80+ executes tools inside the sidecar
 * (`execute()` closures cannot cross JSON serialisation), so any tool
 * the LLM can call must be registered here via `pi.registerTool()`.
 *
 * Schema mirrors `packages/shared-types/src/plan.ts` `UpdatePlanArgs`:
 *   - explanation?: string
 *   - plan: Array<{ step: string, status: 'pending'|'in_progress'|'completed' }>
 * Rules (⭐ **唯一实现**在 `src/shared/plan-normalize.ts`，web 侧同源引用）：
 *   - plan must contain >= 1 item
 *   - at most one step may be in_progress at a time
 *     ⇒ ⭐ **fix-32 W1：违反不再硬拒，而是归一化**（保留第一个 in_progress，
 *       其余降级为 pending）+ 在工具结果里追加一句人话提示。
 *       硬拒会让计划快照**不落地** ⇒ 前端「计划 0/7」永远不动（2026-10-25 实测）。
 *   - step text is trimmed; empty steps rejected
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  normalizePlanArgs,
  PLAN_STATUSES,
  type NormalizedPlanArgs,
  type NormalizedPlanItem,
  type PlanStatus,
} from "../../shared/plan-normalize";

export const UPDATE_PLAN_TOOL_NAME = "update_plan";

const VALID_STATUSES = PLAN_STATUSES;

/** 与桌面 planSteering.PLAN_RECOMMENDED_MAX_STEPS 对齐的建议上限（不硬拒）。 */
const MAX_SUGGESTED_PLAN_STEPS = 12;

export type { NormalizedPlanArgs, NormalizedPlanItem, PlanStatus };

export type PlanValidationResult =
  | { ok: true; args: NormalizedPlanArgs; warnings: string[] }
  | { ok: false; code: string; error: string };

/**
 * Pure validation + normalisation.
 *
 * ⭐ fix-32 W1 —— 归一化规则的**唯一实现**在 `src/shared/plan-normalize.ts`
 * （sidecar 相对引用 + web 走 `@clawdao/clawdao/shared/plan-normalize`）
 * ⇒ 一份实现、两个消费者、**不可能漂移**。
 */
export function validateUpdatePlanArgs(raw: unknown): PlanValidationResult {
  const result = normalizePlanArgs(raw);
  if (result.kind === 'error') {
    return { ok: false, code: result.code, error: result.error };
  }
  return { ok: true, args: result.args, warnings: result.warnings };
}

function contentBlocks(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function okResult(args: NormalizedPlanArgs, warnings: string[] = []) {
  const blocks: Array<{ type: "text"; text: string }> = [
    { type: "text", text: JSON.stringify({ ok: true, args }) },
  ];
  if (args.plan.length > MAX_SUGGESTED_PLAN_STEPS) {
    // Plan 044 (W2) — 步骤上限 guidance：建议 3-12 条；超过仅提示拆分，
    // 不硬拒（LLM 可在工具结果里读到该提示）。
    blocks.push({
      type: "text",
      text: `⚠️ 计划包含 ${args.plan.length} 步，超过建议上限 ${MAX_SUGGESTED_PLAN_STEPS} 步。请按阶段/交付物合并步骤，或把任务拆分为多个子任务分别计划。`,
    });
  }
  // ⭐ fix-32 W1 —— 归一化提示（多个 in_progress 被降级）也要让模型读得到：
  // 它据此知道「下一步只有一个 in_progress」，而不是收到一个静悄悄改过的计划。
  for (const w of warnings) {
    blocks.push({ type: "text", text: `⚠️ ${w}` });
  }
  return { content: blocks, details: { ok: true } };
}

function errorResult(code: string, error: string) {
  return {
    ...contentBlocks(JSON.stringify({ ok: false, code, error })),
    // ⭐ fix-32 W1 —— **必须**标 isError。
    // SDK 的 `isError` 来自工具结果的顶层 `isError` 字段（pi-agent-core
    // `agent-loop.js`: `isError: result.isError === true`）⇒ 只在
    // `details.error` 里写是不够的 ⇒ 侧写（turn-budget / spin-guard）
    // 与渲染层都**看不出这次调用失败了** ⇒ 被拒的 update_plan 仍被算成
    // 「进展」⇒ 空转判据永不触发（这正是「一直跑、一直不完成一步」的成因之一）。
    isError: true,
    details: { error: true, code, message: error },
  };
}

export default function planExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: UPDATE_PLAN_TOOL_NAME,
    label: "Update Plan",
    description:
      "为多步骤任务建立或推进任务清单。预计需要 3 次及以上工具调用时，必须先调用本工具创建计划；每完成一步就再次调用，把该步标记为 completed 并把下一步标记为 in_progress。",
    promptSnippet: "update_plan · 为多步骤任务建立/推进任务清单（≥3 步先计划）",
    parameters: Type.Object({
      explanation: Type.Optional(
        Type.String({ description: "可选的整体进展说明" }),
      ),
      plan: Type.Array(
        Type.Object({
          step: Type.String({ description: "步骤描述（5-15 字简洁描述）" }),
          status: Type.String({
            enum: [...VALID_STATUSES],
            description: "步骤状态：pending / in_progress / completed",
          }),
        }),
        { description: "任务步骤列表（3-12 条，至少 1 条）" },
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      const validated = validateUpdatePlanArgs((params ?? {}) as unknown);
      if (!validated.ok) {
        return errorResult(validated.code, validated.error);
      }
      return okResult(validated.args, validated.warnings);
    },
  });
}
