// @vitest-environment jsdom
/**
 * fix-40 —— 守卫：CEO 回合生命周期状态**必须按会话隔离**。
 *
 * ⭐ v1.0.33 / fix-40（用户 2026-10-28 19:34 截图反馈）：
 * 「派工的员工返回了结果，但是居然出现如图的现象，一直是"正在思考…"，
 *   这条会话就一直是运行状态，且无法停止，请检查」
 *
 * ## 根因（真机取证）
 *
 * 侧写日志 `~/.clawdao/logs/agent-server.log`：
 *
 * ```
 * 17:28:18  POST /api/employee/ceo:ceo-1793157507749-5/prompt   ← 会话 A
 * 17:31:10  POST /api/employee/ceo:ceo-1793159080584-7/prompt   ← 会话 B（A 还在跑！）
 * 17:33:10  A 的回合服务端**成功返回**
 * 19:34      界面仍然把 A 标成「运行中」+ 挂着「正在思考…」  ← 截图
 * ```
 *
 * ⇒ 服务端 17:33 就结束了，界面却一直转 ⇒ **前端记账没收敛**。
 *
 * ⭐⭐⭐ 根因：`useCeoChat` 在整个 CEO 界面**只有一个实例**
 * （`ceo-chat.tsx` 里 `useCeoChat()` **不接参数**），而它持有的
 * 回合序号 / 处理中标志 / 占位 id / 排队队列 **全是「所有会话共用一份」**：
 *
 * 1. 别的会话开一轮 ⇒ 全局序号变了 ⇒ 本会话正在跑的回合在 `finally` 里
 *    被判成「陈旧回合」⇒ **清理整段被跳过** ⇒ 注册表条目永远
 *    `isProcessing = true` ⇒ 右栏「运行中」永不消失、停止按钮空转；
 * 2. 别的会话把占位 id 清空 ⇒ 切回本会话时 `findLivePlaceholder`
 *    （只能靠 id 命中，因为占位消息的 `status` 默认是 `'completed'`）
 *    认不出自己的占位 ⇒ **「正在思考…」被画出来**；
 * 3. 排队队列共用一份 ⇒ 在 B 排队的消息会被 A 的回合排空，
 *    而排空用的是闭包里的 `activeSessionId` ⇒ **B 的消息发到 A**。
 *
 * ## 守卫清单
 *
 * | # | 判据 | 层级 |
 * |---|---|---|
 * | G1 | 回合序号**按会话分桶**：B 开一轮后，A 的 token 仍是「当前回合」 | 纯函数 |
 * | G2 | 占位 id **按会话分桶**：B 清空自己的占位不影响 A | 纯函数 |
 * | G3 | `endModule()` ⇒ 清占位后条目**必定**结束（不留僵尸条目） | 行为（注册表） |
 * | G4 | 排队消息**发回它被排入的那个会话** | 行为（hook） |
 * | G5 | ⭐ **复现用户场景**：A 在跑 → B 开一轮 → A 结束 ⇒ A **不再 running** | 行为（hook） |
 * | G6 | 「在跑吗」只有一个判据：右栏徽章与 CEO 面板**同源** | 源码级 |
 * | G7 | hook 里**不得**再有「全局回合序号」 | 源码级 |
 *
 * ⭐ ABAB 纪律：每条守卫都**故意改坏一次 → 确认转红 → 还原**。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/* --------------------------------------------------------------- 状态夹具 */

const h = vi.hoisted(() => ({
  activeSessionId: 'session-A',
  messages: [] as any[],
  employees: [{ id: 'ceo-1', name: 'Alex', isCEO: true } as any],
}));

const dispatchSpy = vi.hoisted(() => vi.fn());
const classifyIntentSpy = vi.hoisted(() => vi.fn());

vi.mock('../../../store/hooks', () => ({
  useAppDispatch: () => dispatchSpy,
  useAppSelector: (selector: any) => {
    const s = {
      ceoChat: { messages: h.messages, activeSessionId: h.activeSessionId },
      employee: { items: h.employees },
      model: { entries: [], activeModelIds: [] },
    };
    try {
      return selector(s);
    } catch {
      return undefined;
    }
  },
}));

vi.mock('../../services/ceo-chat-service', () => ({
  getCeoEmployee: (employees: any[]) => employees.find((e) => e.isCEO) ?? null,
  runMemoryFallback: vi.fn(async () => ({ handled: false })),
}));

vi.mock('../../services/intent-classifier', () => ({
  classifyIntent: (...args: any[]) => classifyIntentSpy(...args),
}));

vi.mock('../../../services/skills/schedulingTools', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    scheduleTask: vi.fn(async () => ({ name: 'mock-task' })),
    listScheduledTasks: vi.fn(async () => []),
    cancelScheduledTask: vi.fn(async () => true),
  };
});

vi.mock('../../../features/task-center/taskCenter.thunks', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    loadScheduledTasks: Object.assign(vi.fn(() => ({ type: 'noop' })), {
      pending: actual.loadScheduledTasks.pending,
      fulfilled: actual.loadScheduledTasks.fulfilled,
      rejected: actual.loadScheduledTasks.rejected,
    }),
  };
});

import { useCeoChat } from '../useCeoChat';
import { chatTaskRegistry } from '../../../services/chat/chatTaskRegistry';
import {
  EMPTY_TURN_STATE,
  beginTurn,
  getPendingId,
  isCurrentTurn,
  isTurnProcessing,
  markIdle,
  setPendingId,
} from '../../../services/chat/turn-state';

/* ------------------------------------------------------------------ 工具 */

/**
 * 让 `classifyIntent` 挂起，并**模拟 `ceo-chat-service.ts:1263-1265`**
 * 的 `e.onAbort(() => session.abort())` ⇒ 注册表里才会真的出现条目。
 *
 * ⚠️ 不模拟这一步的话，注册表永远是空的 ⇒ 守卫会「绿得没有意义」。
 */
function pendingTurn() {
  let resolve!: (v: any) => void;
  const promise = new Promise((r) => { resolve = r; });
  classifyIntentSpy.mockImplementationOnce(async (_text: string, ctx: any) => {
    ctx?.events?.onAbort?.(() => {});
    return await promise;
  });
  return {
    resolve: (reply: string) =>
      resolve({ type: 'LLM_FALLBACK', params: {}, confidence: 1, reply, llmCalled: true }),
  };
}

beforeEach(() => {
  dispatchSpy.mockClear();
  classifyIntentSpy.mockReset();
  // ⭐ 默认返回：没被 `pendingTurn()` 抢走的那一轮（例如队列排空那一轮）
  //   会正常返回 ⇒ 不会在 catch 里报「无关的错误」干扰判读。
  classifyIntentSpy.mockImplementation(async () => ({
    type: 'LLM_FALLBACK',
    params: {},
    confidence: 1,
    reply: 'ok',
    llmCalled: true,
  }));
  chatTaskRegistry.__resetForTests();
  h.activeSessionId = 'session-A';
  h.messages = [];
});

/* ═══════════════════════════════════════════════ §1 G1/G2：纯函数层 */

describe('fix-40 G1/G2 —— 回合记账必须按会话分桶（纯函数）', () => {
  it('⭐⭐ G1：B 开一轮之后，A 的 token 仍然是「当前回合」', () => {
    const a = beginTurn(EMPTY_TURN_STATE, 'session-A');
    const b = beginTurn(a.state, 'session-B');

    // ⭐ 修复前的判据是「**全局**序号相等」⇒ B 开一轮 ⇒ A 的序号对不上
    //   ⇒ A 的 `finally` 判定为「陈旧回合」⇒ **清理整段跳过**。
    expect(isCurrentTurn(b.state, a.token)).toBe(true);
    expect(isCurrentTurn(b.state, b.token)).toBe(true);
    // ⇒ 同一个会话里再开一轮 ⇒ 旧 token 才是「陈旧」的
    const a2 = beginTurn(b.state, 'session-A');
    expect(isCurrentTurn(a2.state, a.token)).toBe(false);
    expect(isCurrentTurn(a2.state, a2.token)).toBe(true);
  });

  it('⭐⭐ G2：B 清掉自己的占位 id，不影响 A 的占位 id', () => {
    let s = setPendingId(EMPTY_TURN_STATE, 'session-A', 'pending-A');
    s = setPendingId(s, 'session-B', 'pending-B');
    expect(getPendingId(s, 'session-A')).toBe('pending-A');
    expect(getPendingId(s, 'session-B')).toBe('pending-B');

    // B 的回合结束 ⇒ 只清 B
    s = setPendingId(s, 'session-B', null);
    expect(getPendingId(s, 'session-A')).toBe('pending-A');
    expect(getPendingId(s, 'session-B')).toBeNull();
  });

  it('⭐ 处理中标志也按会话分桶', () => {
    const a = beginTurn(EMPTY_TURN_STATE, 'session-A');
    expect(isTurnProcessing(a.state, 'session-A')).toBe(true);
    expect(isTurnProcessing(a.state, 'session-B')).toBe(false);
    const idle = markIdle(a.state, 'session-A');
    expect(isTurnProcessing(idle, 'session-A')).toBe(false);
  });
});

/* ═══════════════════════════════════════════════ §2 G3：注册表收敛 */

describe('fix-40 G3 —— endModule() 之后不得留下「僵尸条目」', () => {
  it('⭐⭐ 清掉占位 ⇒ 条目必定结束（isProcessing 归 false）', () => {
    const reg = new (chatTaskRegistry.constructor as any)();
    reg.register({
      sessionId: 'session-A',
      aborter: () => {},
      placeholder: { moduleKey: 'ceo', msgId: 'pending-A' },
    });
    expect(reg.isProcessing('session-A')).toBe(true);
    expect(reg.hasLivePlaceholder('session-A', 'ceo')).toBe(true);

    reg.endModule('session-A', 'ceo');

    // ⭐ 修复前的两步写法（clearPlaceholder + 手判 size===0 + finish）
    //   中间任何一步漏掉 ⇒ 条目永远停在 isProcessing=true
    //   ⇒ 右栏「运行中」永不消失、停止按钮空转（用户原话「无法停止」）。
    expect(reg.hasLivePlaceholder('session-A', 'ceo')).toBe(false);
    expect(reg.isProcessing('session-A')).toBe(false);
    expect(reg.listActiveSessions()).toEqual([]);
  });

  it('⭐ 还有别的模块在跑 ⇒ 条目不该被提前结束', () => {
    const reg = new (chatTaskRegistry.constructor as any)();
    reg.register({
      sessionId: 'session-A',
      aborter: () => {},
      placeholder: { moduleKey: 'ceo', msgId: 'pending-A' },
    });
    reg.setPlaceholder('session-A', 'voice', 'pending-voice');
    reg.endModule('session-A', 'ceo');
    expect(reg.isProcessing('session-A')).toBe(true);
    expect(reg.hasLivePlaceholder('session-A', 'ceo')).toBe(false);
    expect(reg.hasLivePlaceholder('session-A', 'voice')).toBe(true);
  });
});

/* ═══════════════════════════════════════════════ §3 G5/G4：行为级（hook） */

describe('fix-40 G5 —— ⭐ 复现用户截图的场景：A 在跑 → B 开一轮 → A 结束', () => {
  it('⭐⭐⭐ A 的回合结束后，A 的注册表条目**不再 running**', async () => {
    // ── 会话 A：发一条，回合挂起（模拟长回合 / 派工等待）
    const turnA = pendingTurn();
    const { result, rerender } = renderHook(() => useCeoChat());

    act(() => {
      result.current.send('A 的问题');
    });
    // A 的回合已在注册表里
    expect(chatTaskRegistry.hasLivePlaceholder('session-A', 'ceo')).toBe(true);

    // ── 用户切到会话 B（真机 17:31:10 的那一轮）
    h.activeSessionId = 'session-B';
    rerender();

    const turnB = pendingTurn();
    await act(async () => {
      result.current.send('B 的问题');
    });

    // ⭐ B 的回合**没有**被排队 ⇒ 说明「在跑吗」是按会话判断的
    //   （修复前是全局标志 ⇒ B 会被排队 ⇒ 而排空又用闭包里的
    //    activeSessionId ⇒ **B 的消息被发到 A**）。
    expect(classifyIntentSpy).toHaveBeenCalledTimes(2);
    expect(result.current.pendingQueue).toHaveLength(0);

    // ── 会话 A 的回合在 17:33:10 结束（真机时间线）
    await act(async () => {
      turnA.resolve('A 的最终回复');
    });

    // ⭐⭐⭐ **核心断言**：A 的条目**不再 running**
    //   （修复前：A 的 `finally` 因全局序号被 B 顶掉而整段跳过
    //    ⇒ A 的条目永远 `isProcessing = true`
    //    ⇒ 右栏「运行中」永不消失、停止按钮调用已结束回合的 aborter ⇒ 空转）
    expect(chatTaskRegistry.hasLivePlaceholder('session-A', 'ceo')).toBe(false);
    expect(chatTaskRegistry.isProcessing('session-A')).toBe(false);
    expect(chatTaskRegistry.listActiveSessions()).not.toContain('session-A');

    // B 的回合还在跑 ⇒ 仍然 running（不能误伤）
    expect(chatTaskRegistry.hasLivePlaceholder('session-B', 'ceo')).toBe(true);

    await act(async () => {
      turnB.resolve('B 的最终回复');
    });
    expect(chatTaskRegistry.isProcessing('session-B')).toBe(false);
  });

  it('⭐⭐ G4a：队列属于 A、用户切到 B、A 的回合结束 ⇒ 排空必须发回 **A**', async () => {
    // ── 会话 A 的回合挂起
    const turnA = pendingTurn();
    const { result, rerender } = renderHook(() => useCeoChat());

    act(() => {
      result.current.send('A 的问题');
    });

    // ⭐ 同一个会话里再发 ⇒ 必须排队（这个会话确实在跑）
    await act(async () => {
      result.current.send('A 的追加问题');
    });
    expect(result.current.pendingQueue).toHaveLength(1);
    expect(result.current.pendingQueue[0]!.text).toBe('A 的追加问题');

    // ── 用户切到会话 B（真机 17:31:10 那一刻用户就切了会话）
    h.activeSessionId = 'session-B';
    rerender();

    // ── A 的回合结束 ⇒ 队列排空 ⇒ **必须仍然发回 A**
    await act(async () => {
      turnA.resolve('A 的最终回复');
    });
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });

    expect(classifyIntentSpy).toHaveBeenCalledTimes(2);
    const drainedCtx = classifyIntentSpy.mock.calls[1]![1] as any;
    expect(drainedCtx.text ?? 'A 的追加问题').toBeTruthy();
    expect(drainedCtx.sessionId).toBe('session-A');
    expect(drainedCtx.streamingBehavior).toBe('followUp');
  });

  it('⭐⭐⭐ G4b：B 排的消息**绝不能**被 A 的回合排空（修复前它会被发到 A）', async () => {
    // ── 会话 A 的回合挂起
    const turnA = pendingTurn();
    const { result, rerender } = renderHook(() => useCeoChat());

    act(() => {
      result.current.send('A 的问题');
    });

    // ── 用户切到会话 B
    h.activeSessionId = 'session-B';
    rerender();

    // ── 在 B 里发第一条：B **没有**在跑 ⇒ 必须**直接开一轮**，不是排队
    //   （修复前用的是全局 `processingRef` ⇒ B 的消息被排队，
    //    而 A 的回合一结束就把这条消息**发到 A** ⇒ 消息发错了会话。）
    const turnB = pendingTurn();
    await act(async () => {
      result.current.send('B 的问题');
    });
    expect(classifyIntentSpy).toHaveBeenCalledTimes(2);
    expect(result.current.pendingQueue).toHaveLength(0);

    // ── 在 B 里发第二条：B 在跑 ⇒ 排队（**B 自己的**队列）
    await act(async () => {
      result.current.send('B 的追加问题');
    });
    expect(result.current.pendingQueue).toHaveLength(1);
    expect(result.current.pendingQueue[0]!.text).toBe('B 的追加问题');

    // ── A 的回合结束 ⇒ **A 的队列是空的** ⇒ 什么也不该被排空
    await act(async () => {
      turnA.resolve('A 的最终回复');
    });
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    // ⭐⭐⭐ 修复前：这一轮会把 **B 的** 'B 的追加问题' 排空并发到 A。
    expect(classifyIntentSpy).toHaveBeenCalledTimes(2);

    // ── B 的回合结束 ⇒ 才轮到 B 自己的队列被排空，且必须发回 B
    await act(async () => {
      turnB.resolve('B 的最终回复');
    });
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(classifyIntentSpy).toHaveBeenCalledTimes(3);
    const drainedCtx = classifyIntentSpy.mock.calls[2]![1] as any;
    expect(drainedCtx.sessionId).toBe('session-B');
    expect(drainedCtx.streamingBehavior).toBe('followUp');
  });
});

/* ═══════════════════════════════════════════════ §4 G6/G7：源码级 */

// ⭐ 本文件在 `src/stage/hooks/__tests__/` ⇒ 仓库源码根 = `src`（三级上跳）。
const WEB_SRC = join(__dirname, '..', '..', '..');

describe('fix-40 G6/G7 —— 「在跑吗」只有一个判据，且不得再有全局回合序号', () => {
  const hookSrc = readFileSync(join(WEB_SRC, 'stage', 'hooks', 'useCeoChat.ts'), 'utf8');
  const panelSrc = readFileSync(join(WEB_SRC, 'stage', 'components', 'right-panel.tsx'), 'utf8');

  /** 剥掉注释 —— 读源码的守卫**必须**先剥注释再匹配（fix-39 M5 教训）。 */
  function codeOf(src: string): string {
    return src
      .split('\n')
      .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
      .join('\n');
  }
  const hookCode = codeOf(hookSrc);
  const panelCode = codeOf(panelSrc);

  it('⭐⭐ G7：hook 里不得再有「全局回合序号」（sendIdRef / processingRef / pendingIdRef）', () => {
    expect(hookCode).not.toMatch(/\bsendIdRef\b/);
    expect(hookCode).not.toMatch(/\bprocessingRef\b/);
    expect(hookCode).not.toMatch(/\bpendingIdRef\b/);
    // ⇒ 收尾判据必须是**按会话**的
    expect(hookCode).toMatch(/isCurrentTurn\(\s*turnStateRef\.current/);
  });

  it('⭐⭐ G6：右栏徽章与 CEO 面板**同源**（都走 hasLivePlaceholder）', () => {
    expect(panelCode).toMatch(/hasLivePlaceholder\(/);
    // ⭐ 不得再用 `listActiveSessions()`（读 `entry.isProcessing`）判 CEO 会话
    expect(panelCode).not.toMatch(/listActiveSessions\(\)/);
    // CEO 面板也必须走同一个判据
    expect(hookCode).toMatch(/hasLivePlaceholder\(/);
  });

  it('⭐ 收尾必须清理「回合发起时的那个会话」，而不是收尾时刻的当前会话', () => {
    // ⇒ `endTurn(cycleSessionId, CEO_MODULE_KEY, …)` / `isCurrentTurn(..., myToken)`
    //
    // ⭐ v1.0.33 / fix-42 —— 收尾多了第三个参数（**本轮的占位 id**，
    //   用于「只清属于本轮的那个占位」）⇒ 断言放宽成
    //   「第一个参数必须是 `cycleSessionId`、第二个必须是 CEO 占位键」，
    //   **意图不变**（仍钉住「清理的是回合发起时的那个会话」）。
    //
    // ⭐⭐ v1.0.34 / plan 120 —— 两处实现口径变化，**意图不变**：
    //   ① `endModule(...)` → `endTurn(...)`（它还会连本轮的中止句柄一起摘掉）；
    //   ② 占位键 `'ceo'` 字面量 → 常量 `CEO_MODULE_KEY`（单一真相源）。
    //   ⇒ 断言跟着口径走，但**仍然**钉住「第一个参数是 cycleSessionId」。
    expect(hookCode).toMatch(/endTurn\(\s*cycleSessionId\s*,\s*CEO_MODULE_KEY/);
    // ⭐ 注册也换成 `beginTurn`（**追加**语义）⇒ 并发两轮不再互杀
    //   （真机 2026-11-14 09:37 / 09:41 两轮落在同一个 CEO 会话）。
    expect(hookCode).toMatch(/beginTurn\(\{[\s\S]{0,200}sessionId:\s*cycleSessionId/);
  });
});
