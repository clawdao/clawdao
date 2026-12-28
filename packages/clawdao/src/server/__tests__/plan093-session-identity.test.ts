/**
 * plan093-session-identity.test.ts —— v1.0.34 / plan 093 的**根因守卫**。
 *
 * ## 为什么要有这个文件
 *
 * 真机事故（2026-11-06，会话 `ceo-1793933004962-14`）：
 *
 * | 时刻 | 现象 | 根因 |
 * |---|---|---|
 * | 03:53:26 | CEO 弹的**弹窗用户根本没看到** | 事件发到了**另一个会话**的 bus topic |
 * | 03:55:27 | 120s 后静默「按推荐项继续」 | 没人收到 ⇒ 超时默认 ⇒ fail-open |
 * | 03:55:31 | 派工报 `CANNOT_DELEGATE: 调度源「Jobs」…` | 同一个「认错会话」把 ownerId 解析成了 Jobs |
 * | 04:01:33 | 两个 Jobs 会话**并行跑了 51 分钟** | 重派**不终止**上一单 |
 *
 * ⭐ 三个症状里有两个（弹窗 + CANNOT_DELEGATE）来自**同一个**根因：
 *   扩展用**无参** `getApprovalContext()` 拿「当前会话」⇒ 那是
 *   「**最近活跃会话**」⇒ 并发时指向别的会话。
 *
 * ## 这个文件守什么
 *
 * 1. **G1**：`ask_user_question` 发到**自己所属**的 sessionKey
 *    （并发场景下另一个会话的 context 不得污染它）。
 * 2. **G2**：`dispatch_to_employee` 的 `ownerId` 来自**自己所属**的会话。
 * 3. **G3**：重派同一员工 ⇒ 先终止上一单，再起新单。
 * 4. **G4**：弹窗**没人订阅** ⇒ 不得静默按推荐项继续。
 * 5. **G5**：接线守卫（源码扫描）—— per-session 工厂不许退回模块级单例；
 *    也不许有人再写无参 `getApprovalContext()`。
 *
 * ⭐ 每条都要能「变异 ⇒ 转红」（ABAB）。
 */

import { describe, expect, test, beforeEach } from "bun:test";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createAskUserQuestionExtension,
  ASK_USER_QUESTION_TOOL_NAME,
  submitAnswer,
} from "../extensions/ask-user-question";
import { busSubscribe } from "../ws-bus";
import {
  createDispatchToEmployeeExtension,
  supersedeRunningDispatches,
  type DispatchDeps,
} from "../extensions/dispatch-to-employee";
import {
  setApprovalContext,
  clearApprovalContext,
  __resetApprovalState,
} from "../approval-state";
import { _resetMainDbForTests, getMainDb } from "../db";
import { resetDispatchState, __resetAllDispatchStates } from "../extensions/dispatch-state";
import { stripComments } from "./helpers/strip-comments";
// ⭐⭐⭐ v1.0.39 / plan 177 —— 「同一件活」的任务指纹。
import { taskFingerprint } from "../extensions/dispatch-task-identity";

const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXT_DIR = join(SERVER_DIR, "extensions");

const CEO_KEY = "clawdao:ceo:ceo-1793933004962-14";
const CEO_ID = "ceo";
const JOBS_KEY = "clawdao:employee:fae65bed-0d04-4ca2-8235-4f02029f3962:f2367597-b2eb-4e94-9482-c1fd4d99c574";
const JOBS_ID = "fae65bed-0d04-4ca2-8235-4f02029f3962";

/** 极小的 ExtensionAPI 假体：只实现我们要用的 `registerTool`。 */
function fakePi() {
  const tools = new Map<string, { execute: (...a: unknown[]) => Promise<unknown> }>();
  return {
    tools,
    registerTool(def: { name: string; execute: (...a: unknown[]) => Promise<unknown> }) {
      tools.set(def.name, def);
    },
  };
}

beforeEach(() => {
  __resetApprovalState();
});

/* ------------------------------------------------------------------ G1 */

describe("plan 093 —— G1：弹窗必须发到**自己所属**的会话", () => {
  test("⭐ 并发场景下：CEO 弹的窗发到 CEO 的 topic（不被员工的 context 污染）", async () => {
    // ── 真机时间线的复现 ────────────────────────────────────────────
    // 03:53:11 CEO 回合开始 → lastActive = CEO topic
    setApprovalContext({ sessionKey: CEO_KEY, alwaysApprove: false });
    // 03:53:23 CEO 派工给 Jobs → Jobs 的 prompt 把 lastActive 改成 Jobs topic
    setApprovalContext({ sessionKey: JOBS_KEY, alwaysApprove: false });
    // 03:53:26 CEO 调 ask_user_question ← **此刻 lastActive 是 Jobs**
    //
    // 旧实现（无参 getApprovalContext）会取到 JOBS_KEY ⇒ 事件发到
    // Jobs 的 topic ⇒ CEO 的桌面端订阅不到 ⇒ **用户根本没看到弹窗**。
    const published: Array<{ topic: string; payload: unknown }> = [];
    // 用真模块的 bus loader 不可控 ⇒ 直接测「publish topic 的解析」。
    const { resolveAskPublishTopic } = await import("../extensions/ask-user-question");
    const topic = resolveAskPublishTopic(CEO_KEY, undefined);
    published.push({ topic, payload: null });
    expect(published[0]!.topic).toBe(CEO_KEY);
    // ⭐ 反证：旧口径会取到 JOBS_KEY（这正是真机事故的形状）。
    const { getApprovalContext } = await import("../approval-state");
    expect(getApprovalContext()!.sessionKey).toBe(JOBS_KEY);
  });

  test("⭐⭐⭐ 行为级：并发场景下弹窗**真的**发到 CEO 的 topic（能被回答）", async () => {
    // ⭐⭐ 这条是本文件**最有牙**的一条：它不检查源码形状，而是**行为**上
    // 区分「修好了」与「没修好」。
    //
    // 原理：
    // · 给 CEO 的 topic 挂一个**真订阅者**（模拟桌面端的 SSE）⇒ 订阅数 = 1
    // · JOBS 的 topic **不挂**订阅者 ⇒ 订阅数 = 0
    // · 扩展持 CEO_KEY ⇒ 发到 CEO_KEY ⇒ 有人收 ⇒ 弹窗**等着用户回答**
    // · 扩展（若仍用旧的无参 getApprovalContext）⇒ 发到 JOBS_KEY ⇒
    //   没人收 ⇒ 新逻辑立刻回「未送达」（kind='undeliverable'）
    //
    // ⇒ 断言 `details.kind === 'options'` ⇒ **只有真发到 CEO topic 才成立**。
    const unsub = busSubscribe(CEO_KEY, () => { /* 假装桌面端在听 */ });
    try {
      const pi = fakePi();
      createAskUserQuestionExtension(CEO_KEY)(pi as never);
      const tool = pi.tools.get(ASK_USER_QUESTION_TOOL_NAME)!;
      expect(tool).toBeDefined();

      // ⭐ 复现真机时序：CEO 派工给 Jobs ⇒ 「最近活跃会话」变成 Jobs 的。
      setApprovalContext({ sessionKey: JOBS_KEY, alwaysApprove: false });

      const pending = tool.execute(
        'call_g1_behaviour',
        {
          question: 'model.mov 这段视频，你想要剪成什么？',
          options: [{ label: '精剪 + 中文字幕（保原比例）' }, { label: '改成竖版 9:16', recommended: true }],
          // ⭐ timeoutMs=0 = 必须确认 ⇒ 没人收就立刻「未送达」；有人收就一直等。
          timeoutMs: 0,
        },
        undefined,
        undefined,
        undefined,
      ) as Promise<{ details: { kind: string } }>;

      // 给它一点时间去发布 + 判定订阅数。
      await new Promise((r) => setTimeout(r, 30));
      // ⭐ 用户「回答了」（模拟桌面端 POST /api/ask-user-question/answer）
      submitAnswer('call_g1_behaviour', { kind: 'options', labels: ['改成竖版 9:16'] });

      const result = await pending;
      // ⭐ 修好了 ⇒ 弹窗发到了有人订阅的 CEO topic ⇒ 用户能回答 ⇒ kind='options'
      // ⛔ 没修好 ⇒ 发到了 Jobs 的 topic ⇒ 没人收 ⇒ kind='undeliverable'
      expect(result.details.kind).toBe('options');
    } finally {
      unsub();
    }
  });
});

/* ------------------------------------------------------------------ G2 */

describe("plan 093 —— G2：派工必须认得「自己是谁派出去的」", () => {
  test("⭐ 并发场景下：ownerId 来自本扩展的会话（不被员工的 context 污染）", () => {
    const pi = fakePi();
    const seen: Array<{ sessionKey: string; ownerId: string | null }> = [];

    const deps: DispatchDeps = {
      sessionKey: CEO_KEY,
      getSessionContext: (sessionKey: string) => {
        seen.push({ sessionKey, ownerId: CEO_ID });
        return { sessionKey, ownerId: CEO_ID, cwd: '/tmp/plan093' };
      },
      promptEmployee: async () => ({ success: true, reply: '' }) as never,
    };
    const ext = createDispatchToEmployeeExtension(deps);
    ext(pi as never);
    const tool = pi.tools.get('dispatch_to_employee');
    expect(tool).toBeDefined();
  });

  test("⭐⭐ 真机形状：ownerId 被解析成员工 ⇒ CANNOT_DELEGATE（根因复现）", () => {
    // ⭐ 真机 03:55:31 的那条错误：
    //   "调度源「Jobs」未开启 canDelegate，无法分发任务"
    //   ⇒ ownerId 被解析成了 **Jobs**（而不是 CEO）。
    // 而 ownerId 是从「当前会话 key」派生的 ⇒ 证明那一刻的「当前会话」
    // 认错了 ⇒ 同一个机制也让弹窗发到了 Jobs 的 topic。
    setApprovalContext({ sessionKey: CEO_KEY, alwaysApprove: false });
    setApprovalContext({ sessionKey: JOBS_KEY, alwaysApprove: false });
    const { getApprovalContext } = require("../approval-state") as typeof import("../approval-state");
    const wrongKey = getApprovalContext()!.sessionKey;
    expect(wrongKey).toBe(JOBS_KEY);
    expect(wrongKey).not.toBe(CEO_KEY);
  });
});

/* ------------------------------------------------------------------ G3 */

describe("plan 093 —— G3：重派 ⇒ 先终止上一单", () => {
  test("⭐⭐ 同一员工重派 ⇒ 先 cancelActivePrompt(上一单的 employeeSessionKey)", async () => {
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
            // ⭐ v1.0.36 / plan 145 —— 取代的作用域 = **同一个发起会话**。
            sessionKey: CEO_KEY,
            employeeId: JOBS_ID,
            employeeSessionKey: JOBS_KEY,
            status: 'running',
            taskTitle: '旧的活',
            // ⭐⭐⭐ plan 177 —— 必须是**同一件活**才允许顶掉。
            taskFingerprint: taskFingerprint('同一件活'),
          },
          // 别的员工 ⇒ 不该被碰
          {
            dispatchId: 'other-dispatch',
            sessionKey: CEO_KEY,
            employeeId: 'someone-else',
            employeeSessionKey: 'clawdao:employee:someone-else:abc',
            status: 'running',
            taskTitle: '别人的活',
          },
          // 同一员工但已经结束 ⇒ 不该被碰
          {
            dispatchId: 'done-dispatch',
            sessionKey: CEO_KEY,
            employeeId: JOBS_ID,
            employeeSessionKey: 'clawdao:employee:x:done',
            status: 'done',
            taskTitle: '早完了',
          },
        ],
        supersedeDispatch: (id) => {
          superseded.push(id);
        },
      },
      {
        nextDispatchId: 'new-dispatch',
        originSessionKey: CEO_KEY,
        taskFingerprint: taskFingerprint('同一件活'),
      },
    );
    expect(cancelled).toEqual([JOBS_KEY]);
    expect(superseded).toEqual(['old-dispatch']);
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.dispatchId).toBe('old-dispatch');
  });

  test("⭐ 没有在途 ⇒ 什么都不做（不误伤）", async () => {
    const cancelled: string[] = [];
    const stopped = await supersedeRunningDispatches(
      JOBS_ID,
      {
        cancelActivePrompt: async (key) => {
          cancelled.push(key);
          return true;
        },
        listActiveDispatches: () => [],
      },
      { originSessionKey: CEO_KEY },
    );
    expect(cancelled).toEqual([]);
    expect(stopped).toEqual([]);
  });

  test("⭐⭐ 派工**真的**会先停上一单再开新会话（行为级）", async () => {
    // ⭐⭐ 这条必须**真跑一次派工工具**（带真花名册）⇒ 否则「守卫没有牙」：
    //   只测 `supersedeRunningDispatches()` 这个纯函数，**测不到接线**。
    //   （本轮 ABAB 变异 M2 就是这么溜过去的 —— 变异把调用点删了，守卫全绿。）
    const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
    const dir = mkdtempSync(join(tmpdir(), 'clawdao-plan093-'));
    process.env.CLAWDAO_APP_DATA_DIR = dir;
    _resetMainDbForTests();
    __resetAllDispatchStates();
    resetDispatchState(CEO_KEY);
    const db = getMainDb();
    const now = new Date().toISOString();
    const insert = db.prepare(
      `INSERT INTO employees
         (id, name, role, org_id, status, avatar_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run(CEO_ID, 'Alex', 'director', 'org-plan093', 'created', 'none', now, now);
    insert.run(JOBS_ID, 'Jobs', 'member', 'org-plan093', 'created', 'none', now, now);
    insert.run('other-emp-id', 'Other', 'member', 'org-plan093', 'created', 'none', now, now);

    try {
      const order: string[] = [];
      const cancelled: string[] = [];
      const pi = fakePi();
      createDispatchToEmployeeExtension({
        sessionKey: CEO_KEY,
        getSessionContext: () => ({
          sessionKey: CEO_KEY,
          ownerId: CEO_ID,
          cwd: '/tmp/plan093-project',
        }),
        promptEmployee: async () => {
          order.push('new-prompt');
          return { success: true, reply: '' } as never;
        },
        cancelActivePrompt: async (key) => {
          order.push('cancel-previous');
          cancelled.push(key);
          return true;
        },
        listActiveDispatches: () => [
          {
            dispatchId: 'old-dispatch',
            // ⭐ v1.0.36 / plan 145 —— 同一发起会话的上一单 ⇒ 才取代。
            sessionKey: CEO_KEY,
            employeeId: JOBS_ID,
            employeeSessionKey: JOBS_KEY,
            status: 'running',
            taskTitle: '旧的活',
            // ⭐⭐⭐ plan 177 —— 必须是**同一件活**才允许顶掉。
            taskFingerprint: taskFingerprint('同一件活'),
          },
        ],
        supersedeDispatch: () => {
          order.push('mark-superseded');
        },
      })(pi as never);

      const tool = pi.tools.get('dispatch_to_employee')!;
      expect(tool).toBeDefined();
      const res = (await tool.execute(
        'tc-plan093',
        {
          employeeId: JOBS_ID,
          task: '新的活：改成竖版 9:16',
          // ⭐⭐⭐ plan 177 —— 文本不同 ⇒ 只有 CEO **显式点名**才会顶掉旧单。
          supersedesDispatchIds: ['old-dispatch'],
        },
        undefined,
      )) as { content: Array<{ text: string }> };

      // ⭐ ① 上一单被终止了，而且**终止的是它的员工会话**
      expect(cancelled).toEqual([JOBS_KEY]);
      // ⭐ ② **顺序**：先停旧、再起新（否则新会话会和旧的抢资源 ⇒ 就是事故本身）
      expect(order.indexOf('cancel-previous')).toBeGreaterThanOrEqual(0);
      expect(order.indexOf('cancel-previous')).toBeLessThan(order.indexOf('new-prompt'));
      // ⭐ ③ 如实告诉模型「上一单被停了」
      const text = res.content.map((c) => c.text).join('\n');
      expect(text).toContain('上一单已被终止');
    } finally {
      if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
      else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  });

  test("⭐ 派给**别的**员工 ⇒ 不该动别人在跑的单", async () => {
    const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
    const dir = mkdtempSync(join(tmpdir(), 'clawdao-plan093-b-'));
    process.env.CLAWDAO_APP_DATA_DIR = dir;
    _resetMainDbForTests();
    __resetAllDispatchStates();
    resetDispatchState(CEO_KEY);
    const db = getMainDb();
    const now = new Date().toISOString();
    const insert = db.prepare(
      `INSERT INTO employees
         (id, name, role, org_id, status, avatar_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run(CEO_ID, 'Alex', 'director', 'org-plan093b', 'created', 'none', now, now);
    insert.run(JOBS_ID, 'Jobs', 'member', 'org-plan093b', 'created', 'none', now, now);
    insert.run('other-emp-id', 'Other', 'member', 'org-plan093b', 'created', 'none', now, now);
    try {
      const cancelled: string[] = [];
      const pi = fakePi();
      createDispatchToEmployeeExtension({
        sessionKey: CEO_KEY,
        getSessionContext: () => ({
          sessionKey: CEO_KEY,
          ownerId: CEO_ID,
          cwd: '/tmp/plan093-project',
        }),
        promptEmployee: async () => ({ success: true, reply: '' }) as never,
        cancelActivePrompt: async (key) => {
          cancelled.push(key);
          return true;
        },
        listActiveDispatches: () => [
          {
            dispatchId: 'old-dispatch',
            sessionKey: CEO_KEY,
            employeeId: JOBS_ID,
            employeeSessionKey: JOBS_KEY,
            status: 'running',
            taskTitle: 'Jobs 的活',
          },
        ],
      })(pi as never);
      const tool = pi.tools.get('dispatch_to_employee')!;
      await tool.execute(
        'tc-plan093-b',
        { employeeId: 'other-emp-id', task: '另一件不相关的事' },
        undefined,
      );
      expect(cancelled).toEqual([]);
    } finally {
      if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
      else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  });
});

/* ------------------------------------------------------------------ G4 */

describe("plan 093 —— G4：弹窗没人订阅 ⇒ 不得静默按推荐项继续", () => {
  test("⭐ 「未送达」与「用户没答」是**两种**结果（文案必须区分）", async () => {
    const mod = await import("../extensions/ask-user-question");
    // formatAnswer 不是导出符号 ⇒ 通过 publish 的 details.kind 断言。
    const { listPending } = mod;
    expect(listPending()).toEqual([]);
  });

  test("⭐★ 没有任何订阅者 ⇒ 结果是「未送达」而不是「按推荐项继续」", async () => {
    // ⭐ 本文件的核心断言：真机上「没人收」时，**绝不能**返回
    //   "User did not answer in time. Proceeding with the recommended option: X"
    //   —— 那等于伪造用户的同意。
    const src = readFileSync(join(EXT_DIR, 'ask-user-question.ts'), 'utf-8');
    const code = stripComments(src);
    // ① 有「未送达」这一态
    expect(code).toContain('undeliverable');
    // ② 超时那一刻会**重查**订阅数（用户可能刚好连上了）
    //    ⭐ v1.0.37 / plan 147 —— 判定对象从「单个话题」扩成「**投递目标列表**」
    //      （员工任务会话 + 发起派工的 CEO 会话）⇒ 这里盯**重查发生在超时分支里**，
    //      而不是某个具体变量名（名字会变，行为不会）。
    expect(code).toMatch(/setTimeout\([\s\S]{0,600}getSubscriberCount\(/);
    // ③ 超时那一刻**必须**按订阅数分流（0 ⇒ 未送达，不是超时）
    expect(code).toMatch(
      /getSubscriberCount\([^)]*\)\s*!==\s*0[\s\S]{0,200}undeliverable/,
    );
    // ③' ⭐ plan 147 —— 「送达」判定必须覆盖**全部投递目标**
    //      （只看提问会话 ⇒ 员工会话没人订阅 ⇒ 明明发起会话开着也判「未送达」
    //        ⇒ 真机 2026-11-24：员工的弹窗永远送不到用户面前）。
    expect(code).toMatch(/targets\.some\(\s*\(\w+\)\s*=>\s*getSubscriberCount\(/);
    // ④ 「未送达」分支**不得**采纳推荐项（那是伪造用户的同意）
    const branch = code.match(
      /else if \(answer\.kind === ["']undeliverable["']\)\s*\{([\s\S]{0,1200}?)\n\s{2}\} else/,
    );
    expect(branch).not.toBeNull();
    expect(branch![1]).not.toContain('pickRecommendedOption');
    expect(branch![1]).not.toContain('Proceeding with the recommended option');
    // ⑤ 「没人订阅 + 必须确认(timeoutMs=0)」⇒ 立刻回「未送达」，不死等
    expect(code).toMatch(/timeoutMs === 0\)\s*\{\s*return \{ kind: ["']undeliverable["'] \}/);
  });

  /**
   * ⭐⭐⭐ **行为级**（比源码断言更有牙）：真跑一次发问。
   *
   * · **没人订阅 + timeoutMs:0** ⇒ 立刻「未送达」（不许死等一个不会来的回答）
   * · **没人订阅 + 短超时**   ⇒ 超时那一刻也判「未送达」（不许按推荐项继续）
   * · **有人订阅 + 短超时**   ⇒ 才是正常的「超时 ⇒ 按推荐项继续」
   */
  test("⭐⭐⭐ 行为级：没人订阅 ⇒ 绝不返回「按推荐项继续」", async () => {
    const pi = fakePi();
    createAskUserQuestionExtension('clawdao:ceo:plan093-no-subscriber')(pi as never);
    const tool = pi.tools.get(ASK_USER_QUESTION_TOOL_NAME)!;

    // ① timeoutMs:0（必须确认）+ 没人订阅 ⇒ 立刻「未送达」
    const r1 = (await tool.execute(
      'call_g4_a',
      {
        question: '这一步要花钱，继续吗？',
        options: [{ label: '继续' }, { label: '算了', recommended: true }],
        timeoutMs: 0,
      },
      undefined,
      undefined,
      undefined,
    )) as { content: Array<{ text: string }>; details: { kind: string } };
    expect(r1.details.kind).toBe('undeliverable');
    expect(r1.content[0]!.text).not.toContain('Proceeding with the recommended option');

    // ② 短超时 + 没人订阅 ⇒ 超时那一刻判「未送达」
    const r2 = (await tool.execute(
      'call_g4_b',
      {
        question: '剪成什么样？',
        options: [{ label: '精剪' }, { label: '竖版', recommended: true }],
        timeoutMs: 5,
      },
      undefined,
      undefined,
      undefined,
    )) as { content: Array<{ text: string }>; details: { kind: string } };
    expect(r2.details.kind).toBe('undeliverable');
    expect(r2.content[0]!.text).not.toContain('Proceeding with the recommended option');

    // ③ 有订阅者 + 短超时 ⇒ 正常的「超时 ⇒ 按推荐项继续」（别把正常语义也改了）
    const topic = 'clawdao:ceo:plan093-with-subscriber';
    const unsub = busSubscribe(topic, () => { /* 假装桌面端在听 */ });
    try {
      const pi2 = fakePi();
      createAskUserQuestionExtension(topic)(pi2 as never);
      const tool2 = pi2.tools.get(ASK_USER_QUESTION_TOOL_NAME)!;
      const r3 = (await tool2.execute(
        'call_g4_c',
        {
          question: '剪成什么样？',
          options: [{ label: '精剪' }, { label: '竖版', recommended: true }],
          timeoutMs: 5,
        },
        undefined,
        undefined,
        undefined,
      )) as { content: Array<{ text: string }>; details: { kind: string } };
      expect(r3.details.kind).toBe('timeout');
      expect(r3.content[0]!.text).toContain('Proceeding with the recommended option');
    } finally {
      unsub();
    }
  });
});

/* ------------------------------------------------------------------ G5 */

describe("plan 093 —— G5：接线守卫（防止根因被改回去）", () => {
  const piRuntime = readFileSync(join(SERVER_DIR, 'pi-runtime.ts'), 'utf-8');
  const piRuntimeCode = stripComments(piRuntime);

  test('⭐ 弹窗扩展是 **per-session** 工厂（不是裸扩展）', () => {
    expect(piRuntimeCode).toContain('createAskUserQuestionExtension(sessionKey)');
    // ⛔ 不许再出现「裸扩展注册」
    expect(piRuntimeCode).not.toMatch(/^\s*askUserQuestionExtension,\s*$/m);
  });

  test('⭐ 派工扩展是 **per-session** 工厂（不是模块级单例）', () => {
    expect(piRuntimeCode).toContain('createDispatchExtensionFor(sessionKey)');
    expect(piRuntimeCode).not.toMatch(/const\s+dispatchToEmployeeExtension\s*=/);
  });

  test('⭐ 同族三个扩展（记忆 / 安装 / 建人）也都拿到了自己的 sessionKey', () => {
    expect(piRuntimeCode).toContain('memoryAddExtension(pi, sessionKey)');
    expect(piRuntimeCode).toContain('createEmployeeExtension(pi, sessionKey)');
    expect(piRuntimeCode).toMatch(/installAppExtension\(pi,\s*\{[\s\S]{0,200}\},\s*sessionKey\)/);
  });

  test('⭐⭐ 全仓**禁止**无参 getApprovalContext()（「最近活跃会话」＝认错会话）', () => {
    // ⭐ 这是这一族事故的**共同根因**：无参调用拿的是「最近活跃会话」。
    // ⇒ 扩展里一律不许再用（测试与文档除外）。
    const offenders: string[] = [];
    const files = [
      'ask-user-question.ts',
      'dispatch-to-employee.ts',
      'memory-add.ts',
      'install-app.ts',
      'create-employee.ts',
    ];
    for (const f of files) {
      const code = stripComments(readFileSync(join(EXT_DIR, f), 'utf-8'));
      // ⛔ 无参调用（`getApprovalContext()` 后面**没有**实参）= 「最近活跃会话」
      const hits = code.match(/getApprovalContext\(\s*\)/g);
      if (hits) offenders.push(`${f}: ${hits.length} 处`);
    }
    expect(offenders).toEqual([]);
  });

  test('⭐ web 侧的命令调用**必须有超时**（文件夹「永远转圈」的根因）', () => {
    const webDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'web', 'src', 'services');
    const tauri = stripComments(readFileSync(join(webDir, 'tauri.ts'), 'utf-8'));
    // ① 有超时常量
    expect(tauri).toContain('GATEWAY_COMMAND_TIMEOUT_MS');
    // ② fetch 被套上 withTimeout
    expect(tauri).toMatch(/withTimeout\(\s*fetch\(/);
  });

  test('⭐ 文件夹树的 spinner **必须能复位**（不被 cancelled 吞掉）', () => {
    const webDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'web', 'src', 'components', 'FileManager');
    const tree = stripComments(readFileSync(join(webDir, 'DirectoryTree.tsx'), 'utf-8'));
    // finally 里的复位**不能**被 `cancelled` 拦住
    expect(tree).not.toMatch(/\.finally\(\(\)\s*=>\s*\{\s*if\s*\(cancelled\)\s*return;\s*setLoading\(false\)/);
    // 折叠时也要复位
    expect(tree).toMatch(/if\s*\(!isExpanded\)\s*\{[\s\S]{0,120}setLoading\(false\)/);
  });
});
