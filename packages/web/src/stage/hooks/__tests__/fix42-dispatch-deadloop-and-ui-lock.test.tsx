// @vitest-environment jsdom
/**
 * fix-42 —— 守卫：**「反复卡死在派工上」+「停止后所有状态锁死」**。
 *
 * ⭐⭐⭐ 真机取证（2026-10-29 10:00~10:25，CEO 会话 `ceo-1793238429015-5`）：
 *
 * ```
 * 10:00:59  POST …/ceo-1793238429015-5/prompt      ← 回合 1（里面 await 整个派工）
 * 10:13:31  POST …/ceo-1793238429015-5/prompt      ← 回合 2（会话正忙 ⇒ **排队**）
 * 10:16:09  回合 1 被中止 ⇒ 回合 1 的请求返回（500）
 *          ⭐ 回合 2 是**排队**进来的 ⇒ 会话被中止后它**永远不执行**
 *            ⇒ **那个 HTTP 请求永远不 resolve** ⇒ 前端 `await` 永久挂起
 *            ⇒ `finally` 永不执行 ⇒ **本地状态永远停在「在跑」**
 * 10:25:01  用户再点一次停止 ⇒ 「⚠️ 停止请求未送达（后台可能仍在运行）」
 *            —— 而后台 **10:16:09 就停了**（侧写 active_session_state 0 行）
 * ```
 *
 * ⇒ 本文件钉住**四个前端机制**：
 *
 * | 守卫 | 钉住什么 |
 * |---|---|
 * | W1 | `registry.abort()` 的**三态**（没有 entry ⇒ 「后台没在跑」，不是「未送达」） |
 * | W2 | `endModule()` **按占位 id** 精确清理（不动新一轮的占位） |
 * | W3 | `settle()`：界面收敛但**保留 aborter**（还能再点一次停止） |
 * | W4 | 重复停止 ⇒ **复述第一次的结果**（不是「未送达」） |
 * | W5 | ⭐ **行为级**：点停止 ⇒ **界面必须立刻解锁**（后台回话「不知道」也解锁） |
 *
 * @see docs/plans/v1/v1.0.33/fix-42-dispatch-deadloop-and-ui-lock.md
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
import {
  chatTaskRegistry,
  STOP_NOTE_NOT_RUNNING,
  STOP_NOTE_UNCONFIRMED,
} from '../../../services/chat/chatTaskRegistry';
import { createCancelOutcomeMemo } from '../../../services/adapters/sessionCancel';
// ⭐⭐⭐ 「读源码的守卫」必须**先剥注释**（fix-39 M5 的教训：Δ155 / Δ164 同一个坑踩两次）
//   —— 否则注释里写的符号会被当成代码 ⇒ 守卫恒绿、变异直接漏过。
import { stripSourceComments as stripComments } from '../../../test-utils/stripSourceComments';

/* ------------------------------------------------------------------ 工具 */

/**
 * 让 `classifyIntent` 挂起，并**模拟** `ceo-chat-service.ts` 里
 * `e.onAbort(() => session.abort())` ⇒ 注册表里才会真的出现条目。
 *
 * ⚠️ 不模拟这一步的话，注册表永远是空的 ⇒ 守卫会「绿得没有意义」。
 */
function pendingTurn(aborter?: () => unknown) {
  let resolve!: (v: any) => void;
  const promise = new Promise((r) => { resolve = r; });
  classifyIntentSpy.mockImplementationOnce(async (_text: string, ctx: any) => {
    ctx?.events?.onAbort?.(aborter ?? (() => {}));
    return await promise;
  });
  return {
    resolve: (reply: string) =>
      resolve({ type: 'LLM_FALLBACK', params: {}, confidence: 1, reply, llmCalled: true }),
  };
}

/** 造一个干净的注册表实例（避免跨用例污染）。 */
function freshRegistry() {
  return new (chatTaskRegistry.constructor as any)();
}

beforeEach(() => {
  dispatchSpy.mockClear();
  classifyIntentSpy.mockReset();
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

/* ═══════════════════════════════════════════════ §1 W1：停止结果三态 */

describe('fix-42 W1 —— registry.abort() 必须如实回传三态', () => {
  it('⭐⭐⭐ 没有 entry ⇒ 「后台没有运行中的任务」（**不是**「未送达」）', async () => {
    const reg = freshRegistry();
    // ⭐ 真机 2026-10-29 10:25:01：旧实现返回 `undefined`
    //   ⇒ 前端三档判据里 `cancelled === undefined` ⇒ 落到「未送达」
    //   ⇒ **语义正好反了**（真相是「早就停了」）。
    await expect(reg.abort('never-registered')).resolves.toEqual({ cancelled: false });
  });

  it('⭐⭐ aborter 抛错 ⇒ 「未送达」（不知道）', async () => {
    const reg = freshRegistry();
    reg.register({
      sessionId: 's1',
      aborter: () => {
        throw new Error('network down');
      },
      placeholder: { moduleKey: 'ceo', msgId: 'p1' },
    });
    await expect(reg.abort('s1')).resolves.toEqual({ cancelled: null });
  });

  it('⭐⭐ aborter 返回 void ⇒ 「未送达」（不知道，不是「没在跑」）', async () => {
    const reg = freshRegistry();
    reg.register({
      sessionId: 's1',
      aborter: () => undefined,
      placeholder: { moduleKey: 'ceo', msgId: 'p1' },
    });
    await expect(reg.abort('s1')).resolves.toEqual({ cancelled: null });
  });

  it('⭐⭐ 后台说「已停 / 没在跑」⇒ 原样透传', async () => {
    const reg = freshRegistry();
    reg.register({
      sessionId: 's-yes',
      aborter: async () => ({ cancelled: true }),
      placeholder: { moduleKey: 'ceo', msgId: 'p1' },
    });
    await expect(reg.abort('s-yes')).resolves.toEqual({ cancelled: true });

    reg.register({
      sessionId: 's-no',
      aborter: async () => ({ cancelled: false }),
      placeholder: { moduleKey: 'ceo', msgId: 'p1' },
    });
    await expect(reg.abort('s-no')).resolves.toEqual({ cancelled: false });
  });
});

/* ═══════════════════════════════════════════════ §2 W2：按占位 id 精确清理 */

describe('fix-42 W2 —— endModule() 只清「属于本轮」的占位', () => {
  it('⭐⭐⭐ msgId 不匹配 ⇒ **不动**新一轮的占位', () => {
    const reg = freshRegistry();
    reg.register({
      sessionId: 'session-A',
      aborter: () => {},
      placeholder: { moduleKey: 'ceo', msgId: 'pending-B' },
    });
    // 旧的一轮来收尾了（它的占位是 pending-A）⇒ 不能把新一轮的 pending-B 清掉
    reg.endModule('session-A', 'ceo', 'pending-A');
    expect(reg.hasLivePlaceholder('session-A', 'ceo')).toBe(true);
    expect(reg.getPlaceholder('session-A', 'ceo')?.msgId).toBe('pending-B');
  });

  it('⭐⭐ msgId 匹配 ⇒ 清掉并结束条目', () => {
    const reg = freshRegistry();
    reg.register({
      sessionId: 'session-A',
      aborter: () => {},
      placeholder: { moduleKey: 'ceo', msgId: 'pending-A' },
    });
    reg.endModule('session-A', 'ceo', 'pending-A');
    expect(reg.hasLivePlaceholder('session-A', 'ceo')).toBe(false);
    expect(reg.isProcessing('session-A')).toBe(false);
  });
});

/* ═══════════════════════════════════════════════ §3 W3：settle 保留 aborter */

describe('fix-42 W3 —— settle() 收敛界面但保留 aborter', () => {
  it('⭐⭐⭐ 收敛后不再「运行中」，但**还能再点一次停止**', () => {
    const reg = freshRegistry();
    let stopCount = 0;
    reg.register({
      sessionId: 'session-A',
      aborter: () => {
        stopCount += 1;
        return { cancelled: true };
      },
      placeholder: { moduleKey: 'ceo', msgId: 'pending-A' },
    });
    reg.settle('session-A');
    expect(reg.isProcessing('session-A')).toBe(false);
    expect(reg.hasLivePlaceholder('session-A', 'ceo')).toBe(false);
    // ⭐ aborter **还在** ⇒ 用户还能再点一次停止（后台可能真的还在跑）
    expect(reg.getEntry('session-A')).toBeTruthy();
    void reg.abort('session-A');
    expect(stopCount).toBe(1);
  });
});

/* ═══════════════════════════════════════════════ §4 W4：重复停止复述首次结果 */

describe('fix-42 W4 —— 重复停止 ⇒ 复述第一次的结果', () => {
  it('⭐⭐⭐ 第二次不再说「未送达」', () => {
    const memo = createCancelOutcomeMemo();
    expect(memo.asked()).toBe(false);
    // ⭐ 还没问过 ⇒ `undefined`（= 该去问后台）
    expect(memo.replay()).toBeUndefined();

    // 第一次：后台说「已停」
    memo.remember(true);
    expect(memo.asked()).toBe(true);
    expect(memo.last()).toBe(true);
    // ⭐ 第二次及以后 ⇒ 复述 ⇒ 界面仍然是「在此处停止」，
    //   而不是「⚠️ 停止请求未送达（后台可能仍在运行）」（真机 10:25:01 的误报）。
    expect(memo.replay()).toBe(true);
  });

  it('⭐⭐ 第一次「不知道」⇒ 第二次仍是「不知道」（不许改成「已停」）', () => {
    const memo = createCancelOutcomeMemo();
    memo.remember(null);
    expect(memo.last()).toBeNull();
    expect(memo.replay()).toBeNull();
  });

  it('⭐⭐⭐ 第一次「本来就没在跑」⇒ 第二次复述「没在跑」', () => {
    const memo = createCancelOutcomeMemo();
    memo.remember(false);
    expect(memo.replay()).toBe(false);
  });

  // ── 源码级（剥注释）：决策点必须**只有一处**，且调用点必须用它 ──────
  //
  // ⚠️⚠️ 为什么需要这条（ABAB 实测）：只测纯函数 ⇒ **调用点被改坏也抓不住**
  //   （M8 变异「二次停止改回 cancelled: null」⇒ 仍然全绿 ⇒ 守卫没有意义）。
  // ⇒ 所以额外钉住**调用点**：`agent-server.ts` 的 abort 必须走记忆器。
  //
  // ⚠️⚠️⚠️ **必须先剥注释再匹配**（fix-39 M5 的教训：Δ155 / Δ164 同一个坑踩两次）
  //   —— 否则注释里写的 `cancelled: null` 会被当成代码 ⇒ 守卫恒绿、变异漏过。
  it('⭐⭐⭐ 调用点必须走记忆器（不许自己写死 cancelled: null）', () => {
    const src = stripComments(
      readFileSync(join(__dirname, '../../../services/adapters/agent-server.ts'), 'utf8'),
    );
    // ① 决策点调用了记忆器
    expect(src).toContain('cancelMemo.replay()');
    // ② abort 路径里**不许**出现写死的 `cancelled: null`
    const abortIdx = src.indexOf('const abort = async (): Promise<AbortOutcome>');
    expect(abortIdx).toBeGreaterThan(-1);
    const abortBody = src.slice(abortIdx, abortIdx + 700);
    expect(abortBody).not.toContain('cancelled: null');
  });
});

/* ═══════════════════════════════════════════════ §5 W5：行为级 —— 点停止必须解锁 */

describe('fix-42 W5 —— ⭐ 复现真机：回合挂死时点停止，界面必须解锁', () => {
  it('⭐⭐⭐ 后台回话「未送达」时，界面**仍然**不再显示「运行中」', async () => {
    // ⭐ 真机场景：回合 2 是**排队**进来的 ⇒ 那个请求**永远不 resolve**
    //   ⇒ 前端的 `await` 永久挂起 ⇒ `finally` 永不执行。
    //   这里用「永不 resolve 的 promise」精确复现。
    pendingTurn(async () => ({ cancelled: null }));

    const { result } = renderHook(() => useCeoChat());
    await act(async () => {
      result.current.send('第一条');
    });

    // 回合在跑（注册表有条目、占位是活的）
    expect(chatTaskRegistry.isProcessing('session-A')).toBe(true);
    expect(chatTaskRegistry.hasLivePlaceholder('session-A', 'ceo')).toBe(true);

    // ⭐ 用户点停止 —— 后台回话是「不知道」（null）
    await act(async () => {
      result.current.abort();
      await Promise.resolve();
    });

    // ⭐⭐⭐ 断言：界面**解锁**了
    //   ① 右栏徽章（「运行中」的判据 = hasLivePlaceholder）
    expect(chatTaskRegistry.hasLivePlaceholder('session-A', 'ceo')).toBe(false);
    //   ② 会话状态徽章（判据 = isProcessing）
    expect(chatTaskRegistry.isProcessing('session-A')).toBe(false);
    //   ③ 输入栏（「处理中…」）
    expect(result.current.isProcessing).toBe(false);
  });

  it('⭐⭐ 后台说「本来就没有在跑的」⇒ 文案如实，且界面解锁', async () => {
    pendingTurn(async () => ({ cancelled: false }));

    const { result } = renderHook(() => useCeoChat());
    await act(async () => {
      result.current.send('第一条');
    });
    await act(async () => {
      result.current.abort();
      await Promise.resolve();
    });

    expect(result.current.isProcessing).toBe(false);
    // 文案：三档里的「后台没有运行中的任务」
    const noteCall = dispatchSpy.mock.calls
      .map((c) => c[0])
      .filter((a) => a && a.type === 'ceoChat/setMessageStopped')
      .pop();
    expect(noteCall?.payload?.note).toBe(STOP_NOTE_NOT_RUNNING);
  });

  it('⭐⭐ 后台说「未送达」⇒ 文案如实（不许谎报「已停」）', async () => {
    pendingTurn(async () => ({ cancelled: null }));

    const { result } = renderHook(() => useCeoChat());
    await act(async () => {
      result.current.send('第一条');
    });
    await act(async () => {
      result.current.abort();
      await Promise.resolve();
    });

    const noteCall = dispatchSpy.mock.calls
      .map((c) => c[0])
      .filter((a) => a && a.type === 'ceoChat/setMessageStopped')
      .pop();
    expect(noteCall?.payload?.note).toBe(STOP_NOTE_UNCONFIRMED);
  });
});
