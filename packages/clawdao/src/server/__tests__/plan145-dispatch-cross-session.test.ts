/**
 * plan145-dispatch-cross-session.test.ts —— v1.0.36 / plan 145 的**根因守卫**。
 *
 * ## 用户报的两个 Bug（2026-11-23）
 *
 * ① 「同时开启两个 CEO 会话，它们都派工给同一个员工，结果频繁导致另一个正在执行的派工任务停止」；
 * ② 「当派工返回信息的时候，一定要手动点击那个 session 会话，才能看到派工返回唤醒的 CEO 开始执行」。
 *
 * ## ① 的真机取证（`~/.clawdao/dispatches.jsonl`）
 *
 * ```
 * dispatchId  发起会话                        startedAt           endedAt
 * b3b1b35e    ceo-…-1795428185964-8（A）    10:03:24.241       10:03:54.046 失败
 * 951f9569   ceo-…-1795425882848-4（B）    10:03:54.050 ← 与上一条 endedAt 差 **4ms**
 * 1c1a0958    ceo-…-1795428185964-8（A）    10:04:23.653 ← 与 951f9569 endedAt 差 **1ms**
 * ```
 *
 * ⇒ A 会话的新派工，正好落在 B 会话那一单被杀的瞬间 ⇒ 凶手是**另一个会话的新派工**。
 *
 * ## 这个文件守什么
 *
 * - **G1** 跨会话派工 ⇒ **不**互相取代（**本次 Bug 的病根**）；
 * - **G2** 同一会话重派**同一件活** ⇒ 仍然取代上一单（**plan 093 的原诉求不变**）；
 * - **G3** 取代时的**中止原因如实**（不是「用户点了停止」）；
 * - **G4** 被取代的那一单回报带 `superseded` 标记（前端据此**不唤醒** CEO）；
 * - **G5** 没有发起会话 ⇒ **不取代任何单**（宁可并行也不误杀）。
 *
 * ⭐⭐⭐ **v1.0.39 / plan 177 起**：取代还必须是**同一件活**
 *   （任务指纹相等 / CEO 显式指定）⇒ 本文件所有「会取代」的用例都补了
 *   `taskFingerprint`；「不同的活不许顶掉」由 `plan177-*.test.ts` 守。
 *
 * ⭐ 每条都要能「变异 ⇒ 转红」（ABAB）。
 */

import { describe, expect, test, beforeEach } from "bun:test";

import { supersedeRunningDispatches } from "../extensions/dispatch-supersede";
import { taskFingerprint } from "../extensions/dispatch-task-identity";
import {
  startAsyncDispatch,
  supersedeDispatchSnapshot,
  renderDispatchReportText,
  _resetDispatchesForTests,
  SUPERSEDED_DISPATCH_ERROR,
  SUPERSEDED_DISPATCH_REASON,
} from "../extensions/dispatch-async";

/** 员工 id（同一名员工 ⇒ 两条会话都派给他）。 */
const JOBS_ID = "fae65bed-0d04-4ca2-8235-4f02029f3962";
/** 两个 CEO 会话（用户「同时开启两个 CEO 会话」）。 */
const CEO_A = "clawdao:ceo:ceo-1795428185964-8";
const CEO_B = "clawdao:ceo:ceo-1795425882848-4";
/** 员工的任务会话（一单一会话）。 */
const EMP_SESSION_A = "clawdao:employee:fae65bed-0d04-4ca2-8235-4f02029f3962:aaaa";
const EMP_SESSION_B = "clawdao:employee:fae65bed-0d04-4ca2-8235-4f02029f3962:bbbb";
/** ⭐ plan 177 —— 「同一件活」的任务指纹。 */
const SAME_TASK = taskFingerprint("同一件活");

beforeEach(() => {
  _resetDispatchesForTests();
});

/* ------------------------------------------------------------------ G1 */

describe("plan 145 —— G1：跨会话派工 ⇒ 不互相取代", () => {
  test("⭐⭐⭐ B 会话派工 ⇒ A 会话在跑的那一单**不受影响**", async () => {
    const cancelled: string[] = [];
    const superseded: string[] = [];

    const stopped = await supersedeRunningDispatches(
      JOBS_ID,
      {
        cancelActivePrompt: async (key) => {
          cancelled.push(key);
          return true;
        },
        listActiveDispatches: () => [
          {
            dispatchId: 'dispatch-from-A',
            sessionKey: CEO_A,
            employeeId: JOBS_ID,
            employeeSessionKey: EMP_SESSION_A,
            status: 'running',
            taskTitle: 'A 会话的活',
          },
        ],
        supersedeDispatch: (id) => {
          superseded.push(id);
        },
      },
      // ⭐ B 会话发起的新派工。
      { nextDispatchId: 'dispatch-from-B', originSessionKey: CEO_B },
    );

    // ⭐ 本次 Bug 的病根：旧实现（只按员工过滤）会取消 A 的那一单。
    expect(cancelled).toEqual([]);
    expect(superseded).toEqual([]);
    expect(stopped).toEqual([]);
  });

  test("⭐⭐ 跨会话时**两边都能并行跑**（并发上限本来就允许 member=2）", async () => {
    // 两边各自在途 ⇒ 谁都不该被另一边的派工打断。
    const cancelled: string[] = [];
    await supersedeRunningDispatches(
      JOBS_ID,
      {
        cancelActivePrompt: async (key) => {
          cancelled.push(key);
          return true;
        },
        listActiveDispatches: () => [
          {
            dispatchId: 'd-A',
            sessionKey: CEO_A,
            employeeId: JOBS_ID,
            employeeSessionKey: EMP_SESSION_A,
            status: 'running',
          },
          {
            dispatchId: 'd-B',
            sessionKey: CEO_B,
            employeeId: JOBS_ID,
            employeeSessionKey: EMP_SESSION_B,
            status: 'running',
            taskFingerprint: SAME_TASK,
          },
        ],
      },
      { originSessionKey: CEO_B, taskFingerprint: SAME_TASK },
    );
    // 只取消 B 自己那一单（若是同会话重派）；A 的不动。
    expect(cancelled).toEqual([EMP_SESSION_B]);
  });
});

/* ------------------------------------------------------------------ G2 */

describe("plan 145 —— G2：同一会话重派 ⇒ 仍然取代上一单（plan 093 不变）", () => {
  test("⭐⭐ 同一个发起会话 ⇒ 上一单被取代", async () => {
    const cancelled: string[] = [];
    const superseded: string[] = [];
    const stopped = await supersedeRunningDispatches(
      JOBS_ID,
      {
        cancelActivePrompt: async (key) => {
          cancelled.push(key);
          return true;
        },
        listActiveDispatches: () => [
          {
            dispatchId: 'old-dispatch',
            sessionKey: CEO_A,
            employeeId: JOBS_ID,
            employeeSessionKey: EMP_SESSION_A,
            status: 'running',
            taskTitle: '旧的活',
            taskFingerprint: SAME_TASK,
          },
        ],
        supersedeDispatch: (id) => {
          superseded.push(id);
        },
      },
      { nextDispatchId: 'new-dispatch', originSessionKey: CEO_A, taskFingerprint: SAME_TASK },
    );
    expect(cancelled).toEqual([EMP_SESSION_A]);
    expect(superseded).toEqual(['old-dispatch']);
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.dispatchId).toBe('old-dispatch');
  });

  test("⭐ 「登记取代」必须**先于**「终止」（回报是异步生成的）", async () => {
    const order: string[] = [];
    await supersedeRunningDispatches(
      JOBS_ID,
      {
        cancelActivePrompt: async () => {
          order.push('cancel');
          return true;
        },
        listActiveDispatches: () => [
          {
            dispatchId: 'old-dispatch',
            sessionKey: CEO_A,
            employeeId: JOBS_ID,
            employeeSessionKey: EMP_SESSION_A,
            status: 'running',
            taskFingerprint: SAME_TASK,
          },
        ],
        supersedeDispatch: () => {
          order.push('mark-superseded');
        },
      },
      { originSessionKey: CEO_A, taskFingerprint: SAME_TASK },
    );
    // ⚠️ 顺序错了 ⇒ 回报会先一步生成 ⇒ 归因又变成「用户点了停止」。
    expect(order).toEqual(['mark-superseded', 'cancel']);
  });
});

/* ------------------------------------------------------------------ G3 */

describe("plan 145 —— G3：取代时的中止原因**如实**", () => {
  test("⭐⭐⭐ cancelActivePrompt 收到的是「被新的派工取代」，不是「用户点了停止」", async () => {
    const reasons: Array<string | undefined> = [];
    await supersedeRunningDispatches(
      JOBS_ID,
      {
        cancelActivePrompt: async (_key, reason) => {
          reasons.push(reason);
          return true;
        },
        listActiveDispatches: () => [
          {
            dispatchId: 'old-dispatch',
            sessionKey: CEO_A,
            employeeId: JOBS_ID,
            employeeSessionKey: EMP_SESSION_A,
            status: 'running',
            taskFingerprint: SAME_TASK,
          },
        ],
      },
      { originSessionKey: CEO_A, taskFingerprint: SAME_TASK },
    );
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toBe(SUPERSEDED_DISPATCH_REASON);
    // ⚠️ 绝不能再说「用户点了停止」—— 用户根本没点（真机 2026-11-23）。
    expect(reasons[0]).not.toContain('用户点了停止');
  });

  test("⭐ 用户点停止的路径**不受影响**（没有 reason ⇒ 原文案）", async () => {
    // pi-runtime 的 cancelActivePrompt 不给 reason ⇒ 结算文案仍是
    // 「回合已被中止（用户点了停止）」⇒ 那条路径的**真实**原因。
    const { cancelActivePrompt } = await import("../pi-runtime");
    const settled = await cancelActivePrompt('never-registered-session-key');
    expect(settled).toBe(false);
  });
});

/* ------------------------------------------------------------------ G4 */

describe("plan 145 —— G4：被取代的那一单回报带 superseded 标记", () => {
  test("⭐⭐⭐ 回报 superseded=true ⇒ 前端**不唤醒** CEO（避免自激重派）", async () => {
    const events: Array<Record<string, unknown>> = [];
    let releaseEmployee: (v: { success: boolean; reply: string; error?: string }) => void = () => {};
    const employeeTurn = new Promise<{ success: boolean; reply: string; error?: string }>(
      (resolve) => {
        releaseEmployee = resolve;
      },
    );

    const handle = startAsyncDispatch({
      sessionKey: CEO_A,
      employeeId: JOBS_ID,
      employeeName: 'Zuckerberg',
      employeeSessionKey: EMP_SESSION_A,
      request: { prompt: '干活' } as never,
      deps: {
        promptEmployee: async () => employeeTurn,
        publish: (_topic, event) => {
          events.push(event);
        },
      },
    });

    // ⭐ 取代发生（登记在前 ⇒ 回报生成时就能判定）。
    supersedeDispatchSnapshot(handle.dispatchId, 'new-dispatch');

    releaseEmployee({
      success: false,
      reply: '',
      error: SUPERSEDED_DISPATCH_REASON,
    });
    await handle.done;

    const completed = events.find((e) => e.type === 'dispatch.completed');
    expect(completed).toBeDefined();
    expect(completed!.superseded).toBe(true);
    // ⭐ 文案必须说「已被取代」而不是「失败」⇒ CEO 不会误判成「员工没干成」。
    expect(String(completed!.text)).toContain('已被取代');
    expect(String(completed!.text)).not.toContain('· 失败】');
  });

  test("⭐ 普通失败**不带** superseded 标记（不能误伤正常失败的唤醒）", async () => {
    const events: Array<Record<string, unknown>> = [];
    const handle = startAsyncDispatch({
      sessionKey: CEO_A,
      employeeId: JOBS_ID,
      employeeName: 'Zuckerberg',
      request: { prompt: '干活' } as never,
      deps: {
        promptEmployee: async () => ({ success: false, reply: '', error: 'LLM 请求失败' }),
        publish: (_topic, event) => {
          events.push(event);
        },
      },
    });
    await handle.done;
    const completed = events.find((e) => e.type === 'dispatch.completed');
    expect(completed).toBeDefined();
    expect(completed!.superseded).toBeUndefined();
    expect(String(completed!.text)).toContain('· 失败】');
  });

  test("⭐ 渲染函数对 superseded 单列状态词", () => {
    const text = renderDispatchReportText({
      dispatchId: 'd1',
      sessionKey: CEO_A,
      employeeId: JOBS_ID,
      employeeName: 'Zuckerberg',
      ok: false,
      reply: '',
      error: SUPERSEDED_DISPATCH_REASON,
      superseded: true,
      durationMs: 1,
      at: new Date().toISOString(),
    });
    expect(text).toContain('已被取代');
    expect(text).not.toContain('失败');
  });

  test("⭐ 快照的 error 用短句（任务列表展示）", () => {
    expect(SUPERSEDED_DISPATCH_ERROR).toContain('取代');
    expect(SUPERSEDED_DISPATCH_ERROR.length).toBeLessThan(SUPERSEDED_DISPATCH_REASON.length);
  });
});

/* ------------------------------------------------------------------ G5 */

describe("plan 145 —— G5：没有发起会话 ⇒ 不取代任何单", () => {
  test("⭐⭐⭐ originSessionKey 为空 ⇒ 一单都不动（宁可并行也不误杀）", async () => {
    const cancelled: string[] = [];
    const superseded: string[] = [];
    const stopped = await supersedeRunningDispatches(
      JOBS_ID,
      {
        cancelActivePrompt: async (key) => {
          cancelled.push(key);
          return true;
        },
        listActiveDispatches: () => [
          {
            dispatchId: 'old-dispatch',
            sessionKey: CEO_A,
            employeeId: JOBS_ID,
            employeeSessionKey: EMP_SESSION_A,
            status: 'running',
          },
        ],
        supersedeDispatch: (id) => {
          superseded.push(id);
        },
      },
      {},
    );
    expect(cancelled).toEqual([]);
    expect(superseded).toEqual([]);
    expect(stopped).toEqual([]);
  });

  test("⭐ 快照没有 sessionKey（老数据）⇒ 不被当成「同会话」取代", async () => {
    const cancelled: string[] = [];
    await supersedeRunningDispatches(
      JOBS_ID,
      {
        cancelActivePrompt: async (key) => {
          cancelled.push(key);
          return true;
        },
        listActiveDispatches: () => [
          {
            dispatchId: 'legacy-dispatch',
            employeeId: JOBS_ID,
            employeeSessionKey: EMP_SESSION_A,
            status: 'running',
          },
        ],
      },
      { originSessionKey: CEO_A },
    );
    expect(cancelled).toEqual([]);
  });
});
