/**
 * fix-42 —— **「反复卡死在派工上」+「状态锁死」** 的守卫。
 *
 * ⭐⭐⭐ 真机取证（2026-10-29 10:00~10:25，CEO 会话 `ceo-1793238429015-5`）：
 *
 * ```
 * 10:01:02  CEO 自己 bash ×2 → 被「先派工闸」拦下
 * 10:01:17  CEO 调 dispatch_to_employee(Lisa) ⇒ **await 整个员工回合**
 * 10:02:18  Lisa 的回合真正启动
 * 10:13:31  用户插话 ⇒ 回合被打断 ⇒ 那个工具调用的**结果丢了**
 *            （Pi SDK 给「孤儿工具调用」合成 "No result provided"，isError:true）
 * 10:13:47  CEO bash ×2 ⇒ 授权闸 60s 超时 ×2
 * 10:15:53  CEO read ×2 ⇒ **又被「先派工闸」拦下**（因为派工从没「成功」过）
 * 10:16:09  CEO 第三次派工 ⇒ 用户按停止 ⇒ 回合 abort
 * 10:20:09  Lisa 仍在跑（**没人取消它**）⇒ 目标一直「忙」
 * 10:22:01  Lisa 停笔
 * 10:25:01  用户再点一次停止 ⇒ 「⚠️ 停止请求未送达（后台可能仍在运行）」
 *            —— 而后台 **10:16:09 就停了**（侧写 active_session_state 0 行）
 * ```
 *
 * ⇒ 本文件钉住**四个机制**（缺一个死循环就会回来）：
 *
 * | 守卫 | 钉住什么 |
 * |---|---|
 * | G1 | 「先派工闸」的放行判据是「**尝试过**派工」（不是「派工成功」） |
 * | G2 | 回合重置**保留**会话级的「已成功派工」，但**清掉**本回合级的「尝试过」 |
 * | G3 | 派工工具**在任何检查之前**就记「尝试过」（连「派工被拒」也算试过了） |
 * | G4 | 派工请求**带中断信号** + **排队语义**（目标忙 ⇒ 排队，不抛「already processing」） |
 * | G5 | 目标忙（排队）时给 CEO 一句**明确的**回话（不是失败） |
 *
 * @see docs/plans/v1/v1.0.33/fix-42-dispatch-deadloop-and-ui-lock.md
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { _resetMainDbForTests, getMainDb } from '../db';

import {
  shouldBlockSelfWork,
  MAX_BLOCKS_PER_TURN,
} from '../extensions/dispatch-first-gate';
import {
  resetDispatchState,
  markDispatchAttempted,
  markDispatched,
  getDispatchState,
  __resetAllDispatchStates,
} from '../extensions/dispatch-state';
import {
  createDispatchToEmployeeExtension,
  DISPATCH_TO_EMPLOYEE_TOOL_NAME,
  type DispatchPromptRequest,
  type DispatchPromptResponse,
} from '../extensions/dispatch-to-employee';

/* ------------------------------------------------------------------ 工具 */

/** 造一个最小的 ExtensionAPI 替身，只收工具定义。 */
function fakePi() {
  const tools = new Map<string, { execute: Function }>();
  return {
    api: {
      registerTool(def: { name: string; execute: Function }) {
        tools.set(def.name, def);
      },
      on() {
        /* 扩展事件：闸门扩展用不到（这里只测派工工具本体） */
      },
    },
    tool(name: string) {
      const t = tools.get(name);
      if (!t) throw new Error(`tool not registered: ${name}`);
      return t;
    },
  };
}

const CEO_KEY = 'clawdao:ceo:ceo-fix42';
const CEO_ID = 'ceo-fix42';
const LISA_ID = 'lisa-fix42';

describe('fix-42 —— 派工死循环（侧写侧）', () => {
  const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
  let dir = '';

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'clawdao-fix42-'));
    process.env.CLAWDAO_APP_DATA_DIR = dir;
    _resetMainDbForTests();
    __resetAllDispatchStates();
    // 花名册：一条 director（CEO 本人）+ 一条 member（Lisa）。
    // ⚠️ `employees` 的 NOT NULL 列（migrations/006_schema.sql）：
    //   id / name / role / org_id / status / avatar_type / created_at / updated_at
    const db = getMainDb();
    const now = new Date().toISOString();
    const insert = db.prepare(
      `INSERT INTO employees
         (id, name, role, org_id, status, avatar_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run(CEO_ID, 'Alex', 'director', 'org-fix42', 'created', 'none', now, now);
    insert.run(LISA_ID, 'Lisa', 'member', 'org-fix42', 'created', 'none', now, now);
  });

  afterEach(() => {
    if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
    else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  /* -------------------------------------------------- G1 —— 放行判据 */

  test('⭐⭐⭐ G1 —— 「先派工闸」的放行判据是「**尝试过**派工」，不是「派工成功」', () => {
    // 未尝试 ⇒ 拦（CEO 该先派工）。
    // ⭐ 2026-11-30：read/glob/grep 等信息类工具已放行（查记忆是决策输入），
    //   这里用 bash 代表「动手类」。
    expect(
      shouldBlockSelfWork({ isCeoSession: true, toolName: 'bash', attempted: false, blocks: 0 })
        .block,
    ).toBe(true);
    // 信息收集类放行——CEO 先查一眼记忆/技能文件再决定派给谁，是合法路径。
    expect(
      shouldBlockSelfWork({ isCeoSession: true, toolName: 'read', attempted: false, blocks: 0 })
        .block,
    ).toBe(false);
    expect(
      shouldBlockSelfWork({ isCeoSession: true, toolName: 'grep', attempted: false, blocks: 0 })
        .block,
    ).toBe(false);

    // ⭐ **尝试过**（哪怕从没成功）⇒ 放行
    //   ⇒ 这一条就是**死循环被切断**的地方：
    //   真机里「派工被打断」⇒ 成功标志永远是 false ⇒ 闸门每回合继续拦
    //   ⇒ CEO 被反复告知「请先用 dispatch_to_employee」⇒ 连派 3 次。
    expect(
      shouldBlockSelfWork({ isCeoSession: true, toolName: 'bash', attempted: true, blocks: 0 })
        .block,
    ).toBe(false);
  });

  test('⭐⭐⭐ G1b —— 「尝试过」之后 CEO 仍能**验收**（read/bash 放行）', () => {
    resetDispatchState(CEO_KEY);
    markDispatchAttempted(CEO_KEY);
    for (const toolName of ['read', 'bash', 'glob', 'grep']) {
      expect(
        shouldBlockSelfWork({ isCeoSession: true, toolName, attempted: true, blocks: 0 }).block,
        `${toolName} 应放行`,
      ).toBe(false);
    }
    // 拦的次数上限仍在（不许把 CEO 卡死）
    expect(MAX_BLOCKS_PER_TURN).toBe(2);
  });

  /* -------------------------------------------------- G2 —— 回合重置 */

  test('⭐⭐ G2 —— 回合重置：保留「已成功派工」，清掉「本回合尝试过」', () => {
    resetDispatchState(CEO_KEY);
    expect(getDispatchState(CEO_KEY)).toEqual({
      attempted: false,
      dispatched: false,
      blocks: 0,
      outputBlocks: 0,
    });

    markDispatchAttempted(CEO_KEY);
    expect(getDispatchState(CEO_KEY).attempted).toBe(true);
    expect(getDispatchState(CEO_KEY).dispatched).toBe(false);

    markDispatched(CEO_KEY);
    expect(getDispatchState(CEO_KEY).dispatched).toBe(true);

    // ⭐ 下一回合：会话级的「已成功派工」**保留**（CEO 不该又被要求派一次），
    //   本回合级的「尝试过」**清零**（每个回合仍被要求先派工一次 = A7 的本意）。
    resetDispatchState(CEO_KEY);
    expect(getDispatchState(CEO_KEY)).toEqual({
      attempted: false,
      dispatched: true,
      blocks: 0,
      outputBlocks: 0,
    });
  });

  /* -------------------------------------------------- G3~G5 —— 派工工具本体 */

  /** 装一个派工扩展，`promptEmployee` 由测试自己控制。 */
  function mountDispatch(promptEmployee: (
    employeeId: string,
    req: DispatchPromptRequest,
  ) => Promise<DispatchPromptResponse>) {
    const pi = fakePi();
    const captured: DispatchPromptRequest[] = [];
    createDispatchToEmployeeExtension({
      // ⭐⭐ v1.0.34 / plan 093 —— per-session：扩展闭包持有自己的 sessionKey。
      sessionKey: CEO_KEY,
      getSessionContext: () => ({
        sessionKey: CEO_KEY,
        ownerId: CEO_ID,
        cwd: '/tmp/fix42-project',
      }),
      promptEmployee: async (employeeId, req) => {
        captured.push(req);
        return promptEmployee(employeeId, req);
      },
    })(pi.api as never);
    return { pi, captured };
  }

  test('⭐⭐⭐ G3 —— 派工被拒（目标不存在）**也算「尝试过」** ⇒ 闸门放行 CEO', async () => {
    resetDispatchState(CEO_KEY);
    const { pi } = mountDispatch(async () => ({ success: true, reply: '' }));

    const res = (await pi
      .tool(DISPATCH_TO_EMPLOYEE_TOOL_NAME)
      .execute('tc-1', { employeeId: '不存在的员工', task: '干活' }, undefined)) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(res.content[0]!.text).toContain('UNKNOWN_EMPLOYEE');

    // ⭐ 关键断言：**工具被调用过** ⇒ 闸门放行 ⇒ CEO 不会被逼着无限重派。
    expect(getDispatchState(CEO_KEY).attempted).toBe(true);
    expect(
      shouldBlockSelfWork({ isCeoSession: true, toolName: 'bash', attempted: true, blocks: 0 })
        .block,
    ).toBe(false);
  });

  test('⭐⭐⭐ G4 —— 派工请求**不继承上游信号**（异步派工）+ **排队语义**', async () => {
    resetDispatchState(CEO_KEY);
    const { pi, captured } = mountDispatch(async () => ({ success: true, reply: '干完了' }));

    const controller = new AbortController();
    await pi
      .tool(DISPATCH_TO_EMPLOYEE_TOOL_NAME)
      .execute('tc-2', { employeeId: LISA_ID, task: '干活' }, controller.signal);

    expect(captured.length).toBe(1);
    // ⭐⭐⭐ v1.0.33 / fix-43 —— **不再继承上游的中断信号**。
    //
    // ⚠️ fix-42 的旧口径是「信号必须透传」（那时派工是**同步**的：
    //   CEO 回合被占死 20 分钟 ⇒ 用户按停止必须把员工回合一起杀掉）。
    //
    // ⇒ fix-43 把派工改成**异步**：CEO 回合**立刻结束**
    //   ⇒ 若还继承上游信号，CEO 回合一结束员工就死了
    //   ⇒ **异步就毫无意义**（员工永远干不完）。
    //
    // ⇒ 新口径：**派工与 CEO 回合解耦** ⇒ 员工跑完仍会回报。
    expect(captured[0]!.signal).toBeUndefined();
    // ⭐ 排队语义 ⇒ 目标正忙时**排队**，而不是抛
    //   「Agent is already processing」（真机 08:52 实测连抛 3 次）。
    expect(captured[0]!.streamingBehavior).toBe('followUp');
  });

  test('⭐⭐⭐ G5 —— 派工**立刻返回**并明确告诉 CEO「结果会自动回报」', async () => {
    resetDispatchState(CEO_KEY);
    const { pi } = mountDispatch(async () => ({ success: true, reply: '', queued: true }));

    const res = (await pi
      .tool(DISPATCH_TO_EMPLOYEE_TOOL_NAME)
      .execute('tc-3', { employeeId: LISA_ID, task: '干活' }, undefined)) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    const payload = JSON.parse(res.content[0]!.text) as {
      ok?: boolean;
      dispatched?: boolean;
      dispatchId?: string;
      message?: string;
    };
    // ⭐ 派工**成功**（不是失败）⇒ CEO 知道「活已经交出去了」⇒ 不会盲目重派。
    expect(payload.ok).toBe(true);
    // ⭐ v1.0.33 / fix-43 —— 异步派工的标志：`dispatched` + 一个可追踪的 id。
    expect(payload.dispatched).toBe(true);
    expect(typeof payload.dispatchId).toBe('string');
    expect((payload.dispatchId ?? '').length).toBeGreaterThan(0);
    // ⭐ 回话必须**明确**说清「结果会自动回来」⇒ CEO 不会等着回话再重派。
    expect(payload.message).toContain('自动回到这个会话');
    expect(payload.message).toContain('不需要');
    expect(res.isError).toBeFalsy();
  });

  test('⭐⭐ G5b —— 派工**立刻返回**（不等员工回合）且交付权当场交出', async () => {
    resetDispatchState(CEO_KEY);
    // ⭐ 这个 promise **永远不 resolve** ⇒ 工具若还在等它 ⇒ 测试必然超时
    //   ⇒ 这条断言直接钉住「派工不阻塞 CEO 回合」这个 fix-43 的核心。
    const { pi } = mountDispatch(() => new Promise<DispatchPromptResponse>(() => {}));

    const res = (await pi
      .tool(DISPATCH_TO_EMPLOYEE_TOOL_NAME)
      .execute('tc-4', { employeeId: LISA_ID, task: '干活' }, undefined)) as {
      content: Array<{ text: string }>;
    };
    const payload = JSON.parse(res.content[0]!.text) as { ok?: boolean; reply?: string };
    expect(payload.ok).toBe(true);
    // ⭐ 员工回话**不在**工具结果里 ⇒ 它走**回报通道**（dispatch.completed）。
    expect(payload.reply).toBe('');
    // 交付权当场交出 ⇒ CEO 在等待期间不许自己再产一份交付物。
    expect(getDispatchState(CEO_KEY).dispatched).toBe(true);
  });
});
