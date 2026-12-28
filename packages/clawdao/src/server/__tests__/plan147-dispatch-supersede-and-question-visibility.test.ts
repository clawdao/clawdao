/**
 * plan147-dispatch-supersede-and-question-visibility.test.ts
 * —— v1.0.37 / plan 147 的**根因守卫**。
 *
 * ## 用户报的两个 Bug（2026-11-24）
 *
 * ① 「相同的任务，重复派工，如果前面的派工还在运行，也不会被停止，
 *    比如会话『请帮我发布应用：ClawDao，版本：1.0.36』」；
 * ② 「被派工的员工如果需要弹窗，无法显示吗？首先要确认能用，
 *    应该在 Tab 页面提醒一个 Tip，显示『有问题需要回答』，
 *    要逐级在标题上显示这个提示信息」。
 *
 * ## ① 的真机取证（会话 `clawdao:ceo:ceo-1795474022316-3`）
 *
 * ```
 * 派工 #1  06:48:02 起   员工会话 ba5bb91f
 *          06:53:57  员工回了一份「卡住待拍板」的结论 ⇒ 派工快照标 done
 *          ⚠️ 06:56:06 该员工会话**又被驱动了一轮**（ask_user_question 的答案
 *             作为新一轮 user 消息投进同一个会话）⇒ 员工接着干
 *          06:58:58 员工才真正结束
 * 派工 #2  06:57:31 起   员工会话 d533108a   ← **与 #1 重叠 87 秒**
 * ```
 *
 * ⇒ 两个员工会话**同时**在发布同一个版本（都在改 `RELEASE-NOTES-1.0.36.md`、
 * 都在登记资产）⇒ `version create` 返回 400、notes 被两个写入者互相覆盖
 * —— **员工自己都发现了**（「notes 有另一个写入者」）。
 *
 * ### 病根
 *
 * 取代判据只认快照的 `status === 'running'` ⇒ 派工 #1 在 06:53:57 快照变 done
 * ⇒ 06:57:31 的重派**看不见它** ⇒ 没停 ⇒ 两单并行。
 *
 * ⚠️ 快照的 status 绑定的是 `promptEmployee()` 的**那一回合**，
 * 而员工会话**可以在回报之后被继续驱动** ⇒ 「快照 done」≠「员工不跑了」。
 *
 * ## ② 的真机取证（同一会话，同一个员工）
 *
 * 员工在 06:53:57 的结论里明说：「原因是**弹窗没送到你那边**」
 * ⇒ 它调过 `ask_user_question`，但弹窗发到**员工任务会话**的 topic，
 * 而桌面端只为**当前打开的会话**持有 SSE ⇒ 订阅数 0 ⇒ 用户看不到。
 *
 * ## 这个文件守什么
 *
 * - **G1** 快照说 done、但员工会话**还在跑** ⇒ 重派**必须**停掉它（① 病根）；
 * - **G2** 快照说 done、员工会话**确实没在跑** ⇒ **不动**（不许误杀已完成的单）；
 * - **G3** 跨会话 ⇒ **不动**（plan 145 的隔离仍然成立）；
 * - **G4** 已经被取代过的单 ⇒ **不重复处理**；
 * - **G5** 取代必须**先于**并发闸门（否则重派被自己的旧单卡住）；
 * - **G6** 槽位按 **dispatchId** 记账 ⇒ 提前释放是**幂等**的；
 * - **G7** 员工会话没人订阅、**发起会话有人订阅** ⇒ 弹窗**算送达**（② 病根）；
 * - **G8** 两个目标都没人订阅 ⇒ 仍是「未送达」（plan 093 的语义不破）；
 * - **G9** 待答问题清单带归属（员工 / 应用）⇒ 前端能逐级定位；
 * - **G10** 接线守卫：派工**必须**登记归属、**必须**接上 `isSessionBusy`。
 *
 * ⭐ 每条都要能「变异 ⇒ 转红」（ABAB）。
 */

import { describe, expect, test, beforeEach } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  supersedeRunningDispatches,
  shouldSupersedeDispatch,
} from "../extensions/dispatch-supersede";
import { taskFingerprint } from "../extensions/dispatch-task-identity";
import {
  _resetDispatchesForTests,
  SUPERSEDED_DISPATCH_ERROR,
} from "../extensions/dispatch-async";
import {
  registerAskQuestionOrigin,
  lookupAskQuestionOrigin,
  _resetAskQuestionOriginsForTests,
} from "../extensions/ask-question-origin";
import { busSubscribe } from "../ws-bus";
import {
  createSlotTable,
  acquireSlot,
  releaseSlot,
  inflightOf as inflightOfSlots,
} from "../extensions/dispatch-slots";
import { planDispatchAdmission } from "../extensions/dispatch-admission";

const EXT_DIR = join(import.meta.dir, "..", "extensions");

/** 员工 id（真机事件里的 Zuckerberg）。 */
const EMP_ID = "6f0f0b76-a2c2-4a0b-86cf-9e8c4690bb30";
/** 发起派工的 CEO 会话（真机：「请帮我发布应用：ClawDao，版本：1.0.36」）。 */
const CEO = "clawdao:ceo:ceo-1795474022316-3";
/** 员工任务会话（一单一会话）。 */
const EMP_SESSION = "clawdao:employee:6f0f0b76-a2c2-4a0b-86cf-9e8c4690bb30:ba5bb91f";
/** ⭐ plan 177 —— 「同一件活」的任务指纹。 */
const SAME_TASK = taskFingerprint("同一件活");

/** 剥掉注释（源码守卫必须先剥注释，否则注释里的符号会满足断言）。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

beforeEach(() => {
  _resetDispatchesForTests();
  _resetAskQuestionOriginsForTests();
});

/* ------------------------------------------------------------------ G1 */

describe("plan 147 —— G1：快照说 done、但员工还在跑 ⇒ 重派必须停掉它", () => {
  test("⭐⭐⭐ 行为级：status='done' + 会话仍活跃 ⇒ 被取代并终止", async () => {
    const cancelled: string[] = [];
    const superseded: string[] = [];

    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        cancelActivePrompt: async (key) => {
          cancelled.push(key);
          return true;
        },
        listActiveDispatches: () => [
          {
            dispatchId: "dispatch-old",
            sessionKey: CEO,
            employeeId: EMP_ID,
            employeeSessionKey: EMP_SESSION,
            // ⭐ 真机现场：快照已经结算（done），但员工会话还在跑。
            status: "done",
            taskFingerprint: SAME_TASK,
          },
        ],
        supersedeDispatch: (id) => superseded.push(id),
        isSessionBusy: (key) => key === EMP_SESSION,
      },
      { originSessionKey: CEO, taskFingerprint: SAME_TASK },
    );

    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.dispatchId).toBe("dispatch-old");
    expect(cancelled).toEqual([EMP_SESSION]);
    expect(superseded).toEqual(["dispatch-old"]);
  });

  test("⭐⭐ 纯函数判据：快照 running ⇒ 命中（不需要 isSessionBusy）", () => {
    expect(
      shouldSupersedeDispatch(
        {
          dispatchId: "d1",
          sessionKey: CEO,
          employeeId: EMP_ID,
          employeeSessionKey: EMP_SESSION,
          status: "running",
          taskFingerprint: SAME_TASK,
        },
        EMP_ID,
        CEO,
        undefined,
        { taskFingerprint: SAME_TASK },
      ),
    ).toBe(true);
  });

  test("⭐⭐ 纯函数判据：快照 done + 会话不活跃 ⇒ 不命中", () => {
    expect(
      shouldSupersedeDispatch(
        {
          dispatchId: "d1",
          sessionKey: CEO,
          employeeId: EMP_ID,
          employeeSessionKey: EMP_SESSION,
          status: "done",
          taskFingerprint: SAME_TASK,
        },
        EMP_ID,
        CEO,
        () => false,
        { taskFingerprint: SAME_TASK },
      ),
    ).toBe(false);
  });
});

/* ------------------------------------------------------------------ G2 */

describe("plan 147 —— G2：已完成（且确实没在跑）的单 ⇒ 不许误杀", () => {
  test("⭐⭐⭐ 行为级：status='done' + 会话不活跃 ⇒ 一个都不动", async () => {
    const cancelled: string[] = [];

    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        cancelActivePrompt: async (key) => {
          cancelled.push(key);
          return true;
        },
        listActiveDispatches: () => [
          {
            dispatchId: "dispatch-done",
            sessionKey: CEO,
            employeeId: EMP_ID,
            employeeSessionKey: EMP_SESSION,
            status: "done",
          },
        ],
        supersedeDispatch: () => {},
        isSessionBusy: () => false,
      },
      { originSessionKey: CEO },
    );

    expect(stopped).toHaveLength(0);
    expect(cancelled).toEqual([]);
  });
});

/* ------------------------------------------------------------------ G3 */

describe("plan 147 —— G3：跨会话隔离仍然成立（plan 145 不得被改回去）", () => {
  test("⭐⭐⭐ 别的会话发起的单 ⇒ 即使会话在跑也不动", async () => {
    const cancelled: string[] = [];

    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        cancelActivePrompt: async (key) => {
          cancelled.push(key);
          return true;
        },
        listActiveDispatches: () => [
          {
            dispatchId: "dispatch-other-session",
            sessionKey: "clawdao:ceo:ceo-1795474022316-9",
            employeeId: EMP_ID,
            employeeSessionKey: "clawdao:employee:x:other",
            status: "running",
          },
        ],
        supersedeDispatch: () => {},
        isSessionBusy: () => true,
      },
      { originSessionKey: CEO },
    );

    expect(stopped).toHaveLength(0);
    expect(cancelled).toEqual([]);
  });
});

/* ------------------------------------------------------------------ G4 */

describe("plan 147 —— G4：已被取代过的单 ⇒ 不重复处理", () => {
  test("⭐⭐ 快照带取代原因 ⇒ 即使会话还在跑也不重复取代", async () => {
    const cancelled: string[] = [];

    const stopped = await supersedeRunningDispatches(
      EMP_ID,
      {
        cancelActivePrompt: async (key) => {
          cancelled.push(key);
          return true;
        },
        listActiveDispatches: () => [
          {
            dispatchId: "dispatch-already",
            sessionKey: CEO,
            employeeId: EMP_ID,
            employeeSessionKey: EMP_SESSION,
            status: "failed",
            error: SUPERSEDED_DISPATCH_ERROR,
          },
        ],
        supersedeDispatch: () => {},
        isSessionBusy: () => true,
      },
      { originSessionKey: CEO },
    );

    expect(stopped).toHaveLength(0);
    expect(cancelled).toEqual([]);
  });
});

/* ------------------------------------------------------------------ G5 */

describe("plan 147 —— G5：取代必须先于并发闸门", () => {
  test("⭐⭐⭐ 行为级：并发已满时，**重派仍然放行**（旧单让出额度）", async () => {
    // ⭐⭐⭐ 这条是本文件**最有牙**的一条：它不检查源码形状，而是**行为**上
    // 区分「修好了」与「没修好」。
    //
    // 场景：员工并发上限 cap=1，**已有一单在跑**（占满额度）。
    // 旧实现：闸门排在取代**之前** ⇒ `inflight(1) >= cap(1)` ⇒ 直接
    //         `CONCURRENCY_LIMIT_REACHED` ⇒ **取代走不到** ⇒ 旧单永远停不掉。
    // 新实现：先取代（旧单让出额度）⇒ 闸门读到 0 ⇒ 放行。
    const slots = createSlotTable();
    acquireSlot(slots, EMP_ID, "old-dispatch");

    const result = await planDispatchAdmission({
      cap: 1,
      canQueue: false,
      // ⭐ 取代 = 停掉旧单 + 让出槽位。
      resolve: async () => {
        releaseSlot(slots, EMP_ID, "old-dispatch");
        return {
          superseded: [
            {
              dispatchId: "old-dispatch",
              employeeSessionKey: EMP_SESSION,
              employeeId: EMP_ID,
              heldSlot: true,
            },
          ],
        };
      },
      pickSuperseded: (r) => r.superseded,
      inflightOf: () => inflightOfSlots(slots, EMP_ID),
    });

    expect(result.admitted).toBe(true);
    expect(result.superseded).toHaveLength(1);
  });

  test("⭐⭐ 行为级：并发已满且**没有**旧单可让 ⇒ 仍然拒绝（闸门没被废掉）", async () => {
    const slots = createSlotTable();
    acquireSlot(slots, EMP_ID, "other-dispatch");

    const result = await planDispatchAdmission({
      cap: 1,
      canQueue: false,
      resolve: async () => ({ superseded: [] }),
      pickSuperseded: (r) => r.superseded,
      inflightOf: () => inflightOfSlots(slots, EMP_ID),
    });

    expect(result.admitted).toBe(false);
    expect(result.reason).toBe("CONCURRENCY_LIMIT_REACHED");
    expect(result.maxConcurrentTasks).toBe(1);
  });

  test("⭐⭐ 接线守卫：派工必须走准入决策（顺序由函数保证，不是靠代码位置）", () => {
    const src = readFileSync(join(EXT_DIR, "dispatch-to-employee.ts"), "utf-8");
    const code = stripComments(src);
    expect(code).toContain("planDispatchAdmission(");
    // ⭐ 取代必须发生在准入决策**内部**（`resolve` 回调）⇒ 顺序无法被「挪位置」破坏。
    expect(code).toMatch(/resolve:\s*async\s*\(\)\s*=>\s*\{[\s\S]{0,400}supersedeRunningDispatches\(/);
    // isSessionBusy 必须接上（否则取代判据退回旧行为）。
    expect(code).toContain("isSessionBusy: deps.isSessionBusy");
  });
});

/* ------------------------------------------------------------------ G6 */

describe("plan 147 —— G6：槽位按 dispatchId 记账 ⇒ 提前释放是幂等的", () => {
  test("⭐⭐⭐ 行为级：提前释放 + 之后又释放 ⇒ 别的在途单额度**不受影响**", () => {
    const slots = createSlotTable();
    acquireSlot(slots, EMP_ID, "d1");
    acquireSlot(slots, EMP_ID, "d2");
    expect(inflightOfSlots(slots, EMP_ID)).toBe(2);

    // 取代 d1 ⇒ 提前释放（它马上要退场，不该再占额度）
    releaseSlot(slots, EMP_ID, "d1");
    expect(inflightOfSlots(slots, EMP_ID)).toBe(1);

    // ⚠️ d1 自己的 onSettled 之后**还会再释放一次** ⇒ 必须**幂等**
    //   （纯计数会让 d2 的额度被白吃 ⇒ 并发上限形同虚设）。
    releaseSlot(slots, EMP_ID, "d1");
    expect(inflightOfSlots(slots, EMP_ID)).toBe(1);
  });

  test("⭐⭐ 行为级：释放一个不存在的派工 ⇒ 不动别人的额度", () => {
    const slots = createSlotTable();
    acquireSlot(slots, EMP_ID, "d1");
    releaseSlot(slots, EMP_ID, "never-existed");
    expect(inflightOfSlots(slots, EMP_ID)).toBe(1);
  });

  // ⭐ plan 190 ③a' 把「进程内并发状态」整块拆进
  //   `dispatch-concurrency-host.ts`（dispatch-to-employee.ts 触到 800 行硬上限），
  //   所以这条守卫曾经盯的 `createSlotTable(` / `slotRelease(inFlight, id, dispatchId)`
  //   已经不在派工文件里了 —— 那是**实现位置**变了，不变量没变。
  //
  //   不变量仍然是「槽位按**派工 id** 记账（释放幂等）」⇒ 现在钉三处：
  //   ① 槽位 API 只能来自 host 模块（不许在派工文件里自己造计数）；
  //   ② 占 / 释放都必须把**派工 id** 作为第二个实参（只按员工记账 = 释放两次会
  //      白吃别人的额度，这正是 plan 147 的真机事故）；
  //   ③ 记账本体必须落到 `dispatch-slots` 的按 id 表（host 只是薄包装）。
  test("⭐⭐ 接线守卫：派工必须用「按 dispatchId 记账」的槽位模块", () => {
    const code = stripComments(readFileSync(join(EXT_DIR, "dispatch-to-employee.ts"), "utf-8"));

    // ① 槽位 API 来自 host 模块（不是本地计数，也不是别的模块）
    expect(code).toMatch(
      /import\s*\{[\s\S]*?\bacquireSlot\b[\s\S]*?\}\s*from\s*["']\.\/dispatch-concurrency-host["']/,
    );
    expect(code).toMatch(
      /import\s*\{[\s\S]*?\breleaseSlot\b[\s\S]*?\}\s*from\s*["']\.\/dispatch-concurrency-host["']/,
    );

    // ② 占 / 释放都带派工 id（第二个实参）—— 只按员工记账就退化成「纯计数」
    expect(code).toMatch(/acquireSlot\(\s*[\w.]+,\s*dispatchId\s*\)/);
    expect(code).toMatch(/releaseSlot\(\s*[\w.]+,\s*(?:report\.)?dispatchId\s*\)/);

    // ③ 记账本体：dispatch-slots 的按 id 表（幂等释放的实现）
    const host = stripComments(
      readFileSync(join(EXT_DIR, "dispatch-concurrency-host.ts"), "utf-8"),
    );
    expect(host).toContain("slotAcquire(inFlight, id, dispatchId)");
    expect(host).toContain("slotRelease(inFlight, id, dispatchId)");
  });
});

/* ------------------------------------------------------------------ G7 */

describe("plan 147 —— G7：弹窗「送达到没」必须看**全部投递目标**", () => {
  test("⭐⭐⭐ 行为级：员工会话没人订阅、发起会话有人订阅 ⇒ 算送达", async () => {
    const mod = await import("../extensions/ask-user-question");
    // 登记归属 ⇒ 弹窗会**多投一份**给发起会话。
    registerAskQuestionOrigin("clawdao:employee:emp:task-1", {
      originSessionKey: CEO,
      employeeId: EMP_ID,
      projectId: "proj-1",
      projectPath: "/Users/devuser/ClawDao",
    });

    // ⭐ 只给**发起会话**挂真订阅者（模拟桌面端正开着 CEO 会话）；
    //   员工任务会话**没人订阅**（= 真机现场：用户不在那个会话）。
    const received: Array<{ topic: string; callId: string }> = [];
    const unsub = busSubscribe(CEO, (event) => {
      const e = event as { payload?: { callId?: string } };
      received.push({ topic: CEO, callId: String(e?.payload?.callId ?? "") });
    });

    try {
      const pending = mod.askUserQuestion(
        {
          question: "1.0.36 怎么发？",
          options: [{ label: "照现状发" }, { label: "重新构建" }],
          timeoutMs: 0,
        },
        { toolCallId: "call-147-1", sessionKey: "clawdao:employee:emp:task-1" },
      );

      // ⭐ 关键断言：**没有**立刻回「未送达」
      //   （旧实现只看员工会话的订阅数 ⇒ 这里是 0 ⇒ 直接 undeliverable）。
      await new Promise((r) => setTimeout(r, 30));
      expect(mod.listPending()).toContain("call-147-1");

      // ⭐ 弹窗**送达了发起会话**（用户多半正开着它）。
      expect(received.map((r) => r.callId)).toContain("call-147-1");

      // 用户在发起会话回答了 ⇒ 员工这一轮拿到答案。
      expect(mod.submitAnswer("call-147-1", { kind: "options", labels: ["照现状发"] })).toBe(
        true,
      );
      const answer = await pending;
      expect(answer.kind).toBe("options");
    } finally {
      unsub();
      mod._resetPending();
    }
  });

  test("⭐⭐ 行为级：弹窗**两个目标都发**（同一个 callId ⇒ 前端只会弹一次）", async () => {
    const mod = await import("../extensions/ask-user-question");
    registerAskQuestionOrigin("clawdao:employee:emp:task-2", {
      originSessionKey: CEO,
      employeeId: EMP_ID,
    });
    const received: string[] = [];
    const unsubEmp = busSubscribe("clawdao:employee:emp:task-2", (event) => {
      const e = event as { payload?: { callId?: string } };
      received.push(String(e?.payload?.callId ?? ""));
    });
    const unsubCeo = busSubscribe(CEO, (event) => {
      const e = event as { payload?: { callId?: string } };
      received.push(String(e?.payload?.callId ?? ""));
    });
    try {
      const pending = mod.askUserQuestion(
        {
          question: "两个目标都收",
          options: [{ label: "A" }, { label: "B" }],
          timeoutMs: 0,
        },
        { toolCallId: "call-147-2b", sessionKey: "clawdao:employee:emp:task-2" },
      );
      await new Promise((r) => setTimeout(r, 30));
      expect(received).toContain("call-147-2b");
      expect(received.filter((c) => c === "call-147-2b")).toHaveLength(2);
      mod.submitAnswer("call-147-2b", { kind: "cancelled" });
      await pending;
    } finally {
      unsubEmp();
      unsubCeo();
      mod._resetPending();
    }
  });

  test("⭐⭐ 行为级：两个目标都没人订阅 + timeoutMs=0 ⇒ 仍是「未送达」", async () => {
    const mod = await import("../extensions/ask-user-question");
    const answer = await mod.askUserQuestion(
      {
        question: "没人会看到",
        options: [{ label: "A" }, { label: "B" }],
        timeoutMs: 0,
      },
      { toolCallId: "call-147-2", sessionKey: "clawdao:employee:emp:no-sub" },
    );
    expect(answer.kind).toBe("undeliverable");
    mod._resetPending();
  });
});

/* ------------------------------------------------------------------ G8 */

describe("plan 147 —— G8：待答问题清单（前端逐级定位的数据源）", () => {
  test("⭐⭐⭐ 清单带归属（员工 / 应用 / 发起会话）", async () => {
    const mod = await import("../extensions/ask-user-question");
    registerAskQuestionOrigin("clawdao:employee:emp:task-9", {
      originSessionKey: CEO,
      employeeId: EMP_ID,
      projectId: "proj-9",
      projectPath: "/Users/devuser/ClawDao",
    });
    const busMod = await import("../ws-bus");
    const received: string[] = [];
    const unsub = busSubscribe(CEO, (event) => {
      const e = event as { payload?: { callId?: string } };
      received.push(String(e?.payload?.callId ?? ""));
    });
    try {
      const pending = mod.askUserQuestion(
        {
          question: "要你拍板",
          header: "发版口径",
          options: [{ label: "A" }, { label: "B" }],
          timeoutMs: 0,
        },
        { toolCallId: "call-147-9", sessionKey: "clawdao:employee:emp:task-9" },
      );
      await new Promise((r) => setTimeout(r, 30));

      const list = mod.listPendingQuestions();
      expect(list).toHaveLength(1);
      const q = list[0]!;
      expect(q.callId).toBe("call-147-9");
      expect(q.sessionKey).toBe("clawdao:employee:emp:task-9");
      expect(q.originSessionKey).toBe(CEO);
      expect(q.employeeId).toBe(EMP_ID);
      expect(q.projectId).toBe("proj-9");
      expect(q.question).toBe("要你拍板");
      expect(q.header).toBe("发版口径");
      expect(q.options).toHaveLength(2);

      mod.submitAnswer("call-147-9", { kind: "cancelled" });
      await pending;
      expect(mod.listPendingQuestions()).toHaveLength(0);
    } finally {
      unsub();
      mod._resetPending();
    }
  });
});

/* ------------------------------------------------------------------ G9 */

describe("plan 147 —— G9：接线守卫（防止根因被改回去）", () => {
  test("⭐⭐⭐ 派工**必须**登记「员工任务会话的归属」", () => {
    // ⭐ plan 177 —— 启动段已拆到 `dispatch-launch.ts`（本文件撞 800 行硬门槛）。
    const src = readFileSync(join(EXT_DIR, "dispatch-launch.ts"), "utf-8");
    const code = stripComments(src);
    expect(code).toContain("registerAskQuestionOrigin(");
    // 归属里必须带**发起会话**（弹窗的第二投递目标）
    expect(code).toMatch(/registerAskQuestionOrigin\([\s\S]{0,300}originSessionKey/);
  });

  test("⭐⭐ 归属登记表本身可查可清", () => {
    registerAskQuestionOrigin("clawdao:employee:emp:t", {
      originSessionKey: CEO,
      employeeId: EMP_ID,
    });
    expect(lookupAskQuestionOrigin("clawdao:employee:emp:t")?.originSessionKey).toBe(CEO);
    expect(lookupAskQuestionOrigin("clawdao:employee:emp:unknown")).toBeNull();
  });

  test("⭐⭐ pi-runtime 必须把「会话有没有在跑」接给取代判据", () => {
    const src = readFileSync(join(import.meta.dir, "..", "pi-runtime.ts"), "utf-8");
    const code = stripComments(src);
    expect(code).toMatch(/isSessionBusy:\s*\(sessionKey: string\)\s*=>\s*hasActivePrompt\(sessionKey\)/);
  });

  test("⭐⭐ 路由清单必须包含待答问题端点", () => {
    const snapshot = readFileSync(
      join(import.meta.dir, "..", "routes.snapshot.json"),
      "utf-8",
    );
    expect(snapshot).toContain("/api/ask-user-question/pending");
  });
});
