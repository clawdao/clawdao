/**
 * fix-32-plan-contract-and-progress.test.ts — v1.0.33 / fix-32 W1+W2 守卫
 *
 * 钉住 2026-10-25 用户实测的四条现象背后的**三条根因**：
 *
 * ① **计划不落地**（弹窗一直 0/7、消息流与弹窗不同步）
 *    —— `update_plan` 多个 `in_progress` 过去被**硬拒** ⇒ 工具结果是错误
 *    ⇒ 计划快照写不进 planSlice ⇒ 弹窗停在旧快照；而消息流渲染**原始 args**
 *    ⇒ 两个面显示不同的计划。
 *
 * ② **被拒的 update_plan 仍算「进展」**
 *    ⇒ 空转判据永远不触发 ⇒ 长回合没有终止权（fix-27 W7 把步数/时长上限
 *    整个移除之后，终止权只剩空转判据）。
 *
 * ③ **计划轻推被失败调用重置**
 *    ⇒ 「距上次 update_plan 已过去 N 步」的提醒**永远不会触发**。
 *
 * ⭐ 守卫钉的是**行为**（纯函数 + 扩展 execute 的返回值），不是源码长相；
 * 只有「轻推重置条件」这一条用源码级断言（它在一个大 handler 里，
 * 行为级要整套 extension 事件流，成本不成比例）。
 */
import { describe, expect, it } from "vitest";
import planExtension, {
  validateUpdatePlanArgs,
} from "../extensions/plan.js";
import { normalizePlanArgs } from "../../shared/plan-normalize.js";
import { classifyProgress } from "../extensions/spin-guard.js";

/* ── G1：计划契约 —— 多个 in_progress 归一化，不再硬拒 ─────────────── */

describe("G1 — 计划契约（fix-32 W1）", () => {
  it("多个 in_progress ⇒ 保留第一个，其余降级为 pending（不拒绝）", () => {
    const r = normalizePlanArgs({
      plan: [
        { step: "A", status: "in_progress" },
        { step: "B", status: "in_progress" },
        { step: "C", status: "in_progress" },
      ],
    });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.args.plan.map((p) => p.status)).toEqual([
      "in_progress",
      "pending",
      "pending",
    ]);
    expect(r.warnings.length).toBe(1);
    expect(r.warnings[0]).toContain("in_progress");
  });

  it("⭐ 侧写扩展与共享实现**逐字同源**（不许各写一份归一化）", () => {
    const raw = {
      plan: [
        { step: "A", status: "in_progress" },
        { step: "B", status: "in_progress" },
      ],
    };
    const viaExtension = validateUpdatePlanArgs(raw);
    const viaShared = normalizePlanArgs(raw);
    expect(viaExtension.ok).toBe(true);
    expect(viaShared.kind).toBe("ok");
    if (!viaExtension.ok || viaShared.kind !== "ok") return;
    expect(viaExtension.args.plan).toEqual(viaShared.args.plan);
  });

  it("硬错误仍然拒绝（空 plan / 空 step / 非法 status）", () => {
    expect(normalizePlanArgs({ plan: [] }).kind).toBe("error");
    expect(normalizePlanArgs({ plan: [{ step: "  ", status: "pending" }] }).kind).toBe("error");
    expect(normalizePlanArgs({ plan: [{ step: "A", status: "done" }] }).kind).toBe("error");
  });
});

/* ── G2：失败的 update_plan 必须标 isError ───────────────────────────── */

describe("G2 — 工具结果必须自报失败（fix-32 W1）", () => {
  it("⭐ 非法 plan ⇒ 工具结果带 isError: true", async () => {
    let captured:
      | {
          execute: (
            toolCallId: string,
            params: unknown,
            signal?: unknown,
          ) => Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }>;
        }
      | null = null;
    const fakePi = {
      registerTool(def: { name: string; execute: unknown }) {
        captured = def as unknown as typeof captured;
      },
    } as unknown as Parameters<typeof planExtension>[0];
    planExtension(fakePi);
    expect(captured).not.toBeNull();
    const result = await captured!.execute("t1", { plan: [{ step: "A", status: "done" }] });
    // ⭐ SDK 的 isError 只看**顶层** `isError` 字段（pi-agent-core
    // `agent-loop.js`: `isError: result.isError === true`）⇒ 只写在
    // `details.error` 里是不够的 ⇒ 侧写（turn-budget / spin-guard）
    // 与渲染层都看不出这次调用失败了。
    expect(result.isError, "失败的 update_plan 没有标 isError ⇒ 侧写与前端都当它成功了").toBe(true);
  });

  it("合法 plan ⇒ isError 不为 true，且 echo 里是归一化后的计划", async () => {
    let captured:
      | {
          execute: (
            toolCallId: string,
            params: unknown,
            signal?: unknown,
          ) => Promise<{
            content: Array<{ type: string; text: string }>;
            isError?: boolean;
          }>;
        }
      | null = null;
    const fakePi = {
      registerTool(def: { name: string; execute: unknown }) {
        captured = def as unknown as typeof captured;
      },
    } as unknown as Parameters<typeof planExtension>[0];
    planExtension(fakePi);
    const result = await captured!.execute("t2", {
      plan: [
        { step: "A", status: "in_progress" },
        { step: "B", status: "in_progress" },
      ],
    });
    expect(result.isError ?? false).toBe(false);
    const echo = JSON.parse(result.content[0].text) as {
      ok: boolean;
      args: { plan: Array<{ status: string }> };
    };
    expect(echo.ok).toBe(true);
    expect(echo.args.plan.map((p) => p.status)).toEqual(["in_progress", "pending"]);
    // ⭐ 归一化提示必须让模型读得到（它据此知道下一步只留一个 in_progress）
    expect(result.content.length).toBeGreaterThan(1);
    expect(result.content[1].text).toContain("in_progress");
  });
});

/* ── G3：被拒的 update_plan 不算「进展」 ─────────────────────────────── */

describe("G3 — 进展信号（fix-32 W2）", () => {
  it("update_plan 成功 ⇒ 算进展", () => {
    expect(classifyProgress({ toolName: "update_plan", isError: false })).toBe("plan");
    expect(classifyProgress({ toolName: "update_plan" })).toBe("plan");
  });

  it("⭐ update_plan 失败 ⇒ **不算**进展（否则空转判据永不触发）", () => {
    expect(classifyProgress({ toolName: "update_plan", isError: true })).toBe("none");
  });

  it("write / edit 的口径没变（成功才算）", () => {
    expect(classifyProgress({ toolName: "write", isError: false })).toBe("write");
    expect(classifyProgress({ toolName: "write", isError: true })).toBe("none");
    expect(classifyProgress({ toolName: "edit", isError: false })).toBe("edit");
  });
});
