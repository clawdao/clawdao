/**
 * Smoke + validation tests for `extensions/plan.ts` (Plan 044 W1).
 *
 * Mirrors the desktop `validatePlanArgs` contract:
 *   - >= 1 plan item
 *   - at most one in_progress
 *     ⇒ ⭐ fix-32 W1：**归一化**（保留第一个，其余降级为 pending），不再硬拒
 *   - step/status shape enforced; step text trimmed
 *   - registration function accepts a Pi ExtensionAPI stub
 *
 * ⭐ 归一化规则的**唯一实现**在 `src/shared/plan-normalize.ts`
 * （sidecar 相对引用 + web 走 `@clawdao/clawdao/shared/plan-normalize`）。
 */
import { describe, it, expect } from "vitest";
import planExtension, {
  UPDATE_PLAN_TOOL_NAME,
  validateUpdatePlanArgs,
  type NormalizedPlanArgs,
} from "../plan.js";

describe("plan extension — registration", () => {
  it("exports a default registration function", () => {
    expect(typeof planExtension).toBe("function");
  });

  it("registers the update_plan tool via registerTool", () => {
    let capturedName: string | null = null;
    const fakePi = {
      registerTool(def: { name: string }) {
        capturedName = def.name;
      },
    } as unknown as Parameters<typeof planExtension>[0];
    planExtension(fakePi);
    expect(capturedName).toBe(UPDATE_PLAN_TOOL_NAME);
  });
});

describe("validateUpdatePlanArgs", () => {
  it("accepts a valid initial plan (one in_progress)", () => {
    const r = validateUpdatePlanArgs({
      explanation: "先计划后执行",
      plan: [
        { step: "分析现有结构", status: "in_progress" },
        { step: "抽取公共代码", status: "pending" },
        { step: "更新文档", status: "pending" },
      ],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.args.plan.length).toBe(3);
      expect(r.args.explanation).toBe("先计划后执行");
      expect(r.args.plan[0]).toEqual({ step: "分析现有结构", status: "in_progress" });
    }
  });

  it("rejects an empty plan", () => {
    const r = validateUpdatePlanArgs({ plan: [] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("INVALID_PLAN");
  });

  it("rejects missing plan", () => {
    const r = validateUpdatePlanArgs({});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("INVALID_PLAN");
  });

  it("⭐ fix-32 W1: normalizes more than one in_progress instead of rejecting", () => {
    // 硬拒 ⇒ 计划快照不落地 ⇒ 前端「计划 0/7」永远不动（2026-10-25 实测）。
    // 现在：保留第一个 in_progress，其余降级为 pending + 一条 warning。
    const r = validateUpdatePlanArgs({
      plan: [
        { step: "A", status: "in_progress" },
        { step: "B", status: "in_progress" },
      ],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.args.plan[0]).toEqual({ step: "A", status: "in_progress" });
      expect(r.args.plan[1]).toEqual({ step: "B", status: "pending" });
      expect(r.warnings.length).toBe(1);
      expect(r.warnings[0]).toContain("in_progress");
    }
  });

  it("⭐ fix-32 W1: keeps three in_progress but demotes the extras", () => {
    const r = validateUpdatePlanArgs({
      plan: [
        { step: "A", status: "in_progress" },
        { step: "B", status: "in_progress" },
        { step: "C", status: "in_progress" },
      ],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.args.plan.map((p) => p.status)).toEqual([
        "in_progress",
        "pending",
        "pending",
      ]);
    }
  });

  it("rejects unknown status", () => {
    const r = validateUpdatePlanArgs({ plan: [{ step: "A", status: "done" }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("INVALID_STATUS");
  });

  it("rejects empty step text", () => {
    const r = validateUpdatePlanArgs({ plan: [{ step: "   ", status: "pending" }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("INVALID_STEP");
  });

  it("trims step text and keeps normalized args", () => {
    const r = validateUpdatePlanArgs({ plan: [{ step: "  收尾  ", status: "pending" }] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.args.plan[0].step).toBe("收尾");
  });

  it("normalizes full state echo (completed + next in_progress)", () => {
    const r = validateUpdatePlanArgs({
      plan: [
        { step: "A", status: "completed" },
        { step: "B", status: "in_progress" },
        { step: "C", status: "pending" },
      ],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      const p = (r.args as NormalizedPlanArgs).plan;
      expect(p.map((s) => s.status)).toEqual(["completed", "in_progress", "pending"]);
    }
  });
});

describe("plan extension — execute echo", () => {
  it("warns (non-fatally) when a plan exceeds the suggested 12-step cap", async () => {
    let captured: {
      execute: (
        toolCallId: string,
        params: unknown,
        signal?: unknown,
      ) => Promise<{ content: Array<{ type: string; text: string }> }>;
    } | null = null;
    const fakePi = {
      registerTool(def: { name: string; execute: typeof captured }) {
        captured = def as unknown as typeof captured;
      },
    } as unknown as Parameters<typeof planExtension>[0];
    planExtension(fakePi);

    const res = await captured!.execute(
      "tc-cap",
      {
        plan: Array.from({ length: 13 }, (_, i) => ({
          step: `Step ${i + 1}`,
          status: "pending" as const,
        })),
      },
      undefined,
    );
    const texts = res.content.map((c) => c.text);
    expect(texts[0]).toContain('"ok":true');
    expect(texts.some((t) => t.includes("超过建议上限 12 步"))).toBe(true);
  });
});
