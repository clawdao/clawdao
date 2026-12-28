/**
 * plan145-background-wake.test.ts —— v1.0.36 / plan 145 守卫（前端侧）
 *
 * ## 用户报的第二 个 Bug（2026-11-23）
 *
 * 「当派工返回信息的时候，**一定要手动点击那个 session 会话**，才能看到派工返回
 * 唤醒的 CEO 开始执行，而不是在后台执行（原来是可以后台执行的）」。
 *
 * ## 取证（CEO 会话 JSONL：回报时刻 vs 唤醒时刻）
 *
 * | 会话 | 回报到达 | 唤醒 | 延迟 |
 * |---|---|---|---|
 * | …-1795428185964-8 | 10:03:54.047 | 10:04:13.059 | 19 s |
 * | …-1795425882848-4 | 10:03:24.235 | 10:03:44.439 | 20 s |
 * | …-1795425882848-4 | 10:04:23.652 | 10:04:59.143 | 36 s |
 *
 * ⚠️ 真·自动唤醒是**毫秒级** ⇒ 这十几秒是**人点会话**的延迟
 * ⇒ 「手动点一下」不是触发条件，而是唤醒的**唯一入口**。
 *
 * ## 病根
 *
 * 待唤醒的派工回报**按会话存**，而唤醒 effect **只读当前会话**
 * ⇒ 别的会话的回报永远读不到 ⇒ 永远不唤醒。
 *
 * ## 这个文件守什么
 *
 * - **G6** 待唤醒的回报**任何会话**都能登记（全局表，不是只读 active）；
 * - **G7** 「被取代」的回报**不登记**（不唤醒 CEO ⇒ 不自激重派）；
 * - **G8** 定向写入：唤醒的气泡 / 占位落进**目标会话**，不落当前会话；
 * - **G9** 唤醒判据**按会话**（**行为级**：纯函数 `planAutoWakeTargets`）；
 * - **G10** hook 接线（源码级守卫，**先剥注释**再匹配）。
 *
 * ⭐ 接线部分用**源码级**守卫（与 plan 112 的既有守卫同款）：
 *   `useCeoChat` 的回合会打到真实网关 ⇒ renderHook 形态会把真网关拖进测试。
 *   行为部分由 G6/G7/G8/G9（纯 Redux / 纯桥接 / 纯判据）覆盖。
 *
 * ⭐⭐ **G9 必须是行为级**（2026-11-23 复盘）：
 *   上一版 G9 只做「源码里有没有这个字符串」⇒ 注释里提一句就算数
 *   ⇒ 守卫恒绿、变异直接漏过（本仓已踩同款坑 3 次）。
 *   ⇒ 现在把判据抽成纯函数 `planAutoWakeTargets`，**直接验行为**：
 *   「回报落在非当前会话 ⇒ 照样唤醒」「A 忙只压住 A」「A 超限只压住 A」。
 *   ⇒ G10 的源码守卫也**先剥注释**再匹配。
 *
 * @module stage/hooks/__tests__/plan145-background-wake
 */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  MAX_AUTO_WAKE_CHAIN,
  planAutoWakeTargets,
  type DispatchReportNotice,
} from '../../../services/chat/dispatchWake';
import { stripSourceComments as stripComments } from '../../../test-utils/stripSourceComments';
import reducer, {
  dispatchReportArrived,
  selectPendingDispatchReport,
  selectPendingDispatchReportsBySession,
} from '../../../store/slices/dispatchWake.slice';
import { handleDispatchCompletedEvent } from '../../../services/bus/dispatchReportBridge';
import { store } from '../../../store';
import ceoChatReducer, {
  createSession,
  setActiveSession,
  addUserMessageToSession,
  addCeoMessageToSession,
} from '../../../store/slices/ceoChat.slice';

const WEB_ROOT = resolve(__dirname, '../../../..');

function readWebSrc(rel: string): string {
  return readFileSync(resolve(WEB_ROOT, 'src', rel), 'utf-8');
}

/* ──────────────────────────────────────────────────────────────────────
 * G6 — 待唤醒的回报：任何会话都能登记（全局表）
 * ──────────────────────────────────────────────────────────────────── */

describe('G6 — 待唤醒的回报是**全局**的（不只当前会话）', () => {
  test('⭐⭐ 登记到「非当前会话」⇒ 照样选得到', () => {
    const notice = {
      dispatchId: 'd-plan145',
      sessionId: 'ceo-B',
      ok: true,
      employeeName: 'Zuckerberg',
      text: '【员工回报 · Zuckerberg】做完了',
      at: 1,
    };
    const s = reducer(undefined, dispatchReportArrived(notice));
    expect(selectPendingDispatchReport({ dispatchWake: s } as any, 'ceo-B')).toEqual(notice);
    // ⭐ 整张表都能读到（唤醒 effect 靠它遍历**所有**会话）。
    const all = selectPendingDispatchReportsBySession({ dispatchWake: s } as any);
    expect(Object.keys(all)).toEqual(['ceo-B']);
  });

  test('⭐ 两个会话各有一条 ⇒ 互不覆盖', () => {
    let s = reducer(
      undefined,
      dispatchReportArrived({
        dispatchId: 'd-A',
        sessionId: 'ceo-A',
        ok: true,
        employeeName: 'X',
        text: 'A',
        at: 1,
      }),
    );
    s = reducer(
      s,
      dispatchReportArrived({
        dispatchId: 'd-B',
        sessionId: 'ceo-B',
        ok: true,
        employeeName: 'Y',
        text: 'B',
        at: 2,
      }),
    );
    expect(Object.keys(selectPendingDispatchReportsBySession({ dispatchWake: s } as any)).sort()).toEqual(
      ['ceo-A', 'ceo-B'],
    );
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G7 — 「被取代」的回报不唤醒（防自激重派）
 * ──────────────────────────────────────────────────────────────────── */

describe('G7 — 被取代的回报**不登记**（不唤醒 CEO）', () => {
  test('⭐⭐⭐ superseded ⇒ 待唤醒表里没有它', () => {
    const s = reducer(
      undefined,
      dispatchReportArrived({
        dispatchId: 'd-superseded',
        sessionId: 'ceo-A',
        ok: false,
        employeeName: 'Zuckerberg',
        text: '【员工回报 · Zuckerberg · 已被取代】回合已被中止（被新的派工取代：旧指令作废）',
        superseded: true,
        at: 1,
      }),
    );
    expect(selectPendingDispatchReport({ dispatchWake: s } as any, 'ceo-A')).toBeNull();
  });

  test('⭐ 但**照常显示**（桥接仍投递气泡）—— 显示与唤醒是两件事', () => {
    const sessionId = 'ceo-plan145-superseded';
    store.dispatch(createSession({ id: sessionId, title: 't' }));
    store.dispatch(setActiveSession(sessionId));

    handleDispatchCompletedEvent({
      type: 'dispatch.completed',
      sessionKey: `clawdao:ceo:${sessionId}`,
      employeeId: 'emp-1',
      employeeName: 'Zuckerberg',
      ok: false,
      reply: '',
      error: '回合已被中止（被新的派工取代：旧指令作废）',
      dispatchId: 'd-plan145-super',
      text: '【员工回报 · Zuckerberg · 已被取代】回合已被中止（被新的派工取代：旧指令作废）',
      superseded: true,
      at: '2026-11-23T10:03:54.046Z',
    });

    // ① 气泡落进了那个会话（用户看得见「这单被接管了」）。
    const state = store.getState() as any;
    const session = state.ceoChat.sessions.find((s: any) => s.id === sessionId);
    expect(
      session.messages.some((m: any) => String(m.content).includes('已被取代')),
    ).toBe(true);
    // ② 但**不登记**成待唤醒（不唤醒 CEO）。
    expect(selectPendingDispatchReport(state, sessionId)).toBeNull();
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G8 — 定向写入（后台唤醒的落点）
 * ──────────────────────────────────────────────────────────────────── */

describe('G8 — 唤醒的气泡 / 占位必须落进**目标会话**', () => {
  test('⭐⭐⭐ 用户消息写进目标会话，当前会话**不受影响**', () => {
    let s = ceoChatReducer(undefined, { type: 'noop' } as never);
    const sessionA = 'ceo-A';
    const sessionB = 'ceo-B';
    s = ceoChatReducer(
      s,
      createSession({ id: sessionA, title: 'A' }) as never,
    );
    s = ceoChatReducer(
      s,
      createSession({ id: sessionB, title: 'B' }) as never,
    );
    s = ceoChatReducer(s, setActiveSession(sessionA) as never);

    s = ceoChatReducer(
      s,
      addUserMessageToSession(sessionB, '【系统自动续跑 · 派工回报 · Zuckerberg · 已完成】') as never,
    );

    const a = s.sessions.find((x) => x.id === sessionA)!;
    const b = s.sessions.find((x) => x.id === sessionB)!;
    expect(b.messages.some((m) => String(m.content).includes('系统自动续跑'))).toBe(true);
    expect(a.messages.some((m) => String(m.content).includes('系统自动续跑'))).toBe(false);
  });

  test('⭐⭐ 占位写进目标会话，且 status=thinking（渲染器认这条判据）', () => {
    let s = ceoChatReducer(undefined, { type: 'noop' } as never);
    s = ceoChatReducer(s, createSession({ id: 'ceo-A', title: 'A' }) as never);
    s = ceoChatReducer(s, createSession({ id: 'ceo-B', title: 'B' }) as never);
    s = ceoChatReducer(s, setActiveSession('ceo-A') as never);

    s = ceoChatReducer(
      s,
      addCeoMessageToSession('ceo-B', '', undefined, 'pending-xyz', 'thinking') as never,
    );

    const a = s.sessions.find((x) => x.id === 'ceo-A')!;
    const b = s.sessions.find((x) => x.id === 'ceo-B')!;
    expect(b.messages.some((m) => m.id === 'pending-xyz' && m.status === 'thinking')).toBe(true);
    expect(a.messages.some((m) => m.id === 'pending-xyz')).toBe(false);
  });

  test('⭐ 目标会话不存在 ⇒ 直接 no-op（绝不回落到当前会话）', () => {
    let s = ceoChatReducer(undefined, { type: 'noop' } as never);
    s = ceoChatReducer(s, createSession({ id: 'ceo-A', title: 'A' }) as never);
    s = ceoChatReducer(s, setActiveSession('ceo-A') as never);
    const before = s.sessions.find((x) => x.id === 'ceo-A')!.messages.length;
    const beforeVisible = s.messages.length;

    s = ceoChatReducer(
      s,
      addUserMessageToSession('ceo-does-not-exist', '不该出现在任何会话') as never,
    );

    const after = s.sessions.find((x) => x.id === 'ceo-A')!.messages.length;
    expect(after).toBe(before);
    // ⭐⭐ 必须同时盯**可见消息表**（`state.messages` = 用户眼前那份）。
    // ⚠️ 实测盲区（2026-11-23 变异验证）：`setActiveSession` 让
    //   `state.messages` 与 `sessions[active].messages` **同引用**，
    //   但 Immer **按 draft 路径记账** ⇒ 往 `state.messages` 里塞消息时，
    //   会话行**看不到**（会话行保持旧数组）⇒ 只断言会话行 ⇒ 守卫恒绿。
    //   而用户**看见的**恰恰是 `state.messages` ⇒ 这里必须一起盯。
    expect(s.messages.length).toBe(beforeVisible);
    expect(s.messages.some((m) => String(m.content).includes('不该出现在任何会话'))).toBe(false);
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G9 — 唤醒判据：**按会话**（**行为级** —— 纯函数，可变异）
 * ──────────────────────────────────────────────────────────────────── */

describe('G9 — 唤醒必须**按会话**（不再是「只管当前会话」）', () => {
  const noticeOf = (sessionId: string, dispatchId: string): DispatchReportNotice => ({
    dispatchId,
    sessionId,
    ok: true,
    employeeName: 'Jobs',
    text: `【员工回报 · Jobs】${dispatchId}`,
    at: 1,
  });

  test('⭐⭐⭐ 回报落在「**非当前会话**」⇒ 照样判为可唤醒（后台唤醒）', () => {
    // ⚠️ 旧实现只读 `activeSessionId` 那一条 ⇒ 这条回报**永远轮不到**
    //   ⇒ 用户只能手动点一下那个会话（真机 2026-11-23）。
    const targets = planAutoWakeTargets([noticeOf('ceo-B', 'd-B')], {
      isSessionBusy: () => false,
      chainDepthOf: () => 0,
    });
    expect(targets).toHaveLength(1);
    expect(targets[0].decision.wake).toBe(true);
    expect(targets[0].sessionId).toBe('ceo-B');
  });

  test('⭐⭐⭐ 空闲判据必须按**它自己的会话**判（A 在跑 ⇒ 只唤醒 B）', () => {
    const busy = new Set(['ceo-A']);
    const targets = planAutoWakeTargets(
      [noticeOf('ceo-A', 'd-A'), noticeOf('ceo-B', 'd-B')],
      { isSessionBusy: (sid) => busy.has(sid), chainDepthOf: () => 0 },
    );
    expect(targets.find((t) => t.sessionId === 'ceo-A')!.decision).toEqual({
      wake: false,
      reason: 'session-busy',
    });
    expect(targets.find((t) => t.sessionId === 'ceo-B')!.decision.wake).toBe(true);
  });

  test('⭐⭐ 链深必须按**它自己的会话**取（A 超限 ⇒ 只压住 A）', () => {
    const targets = planAutoWakeTargets(
      [noticeOf('ceo-A', 'd-A'), noticeOf('ceo-B', 'd-B')],
      {
        isSessionBusy: () => false,
        chainDepthOf: (sid) => (sid === 'ceo-A' ? MAX_AUTO_WAKE_CHAIN : 0),
      },
    );
    expect(targets.find((t) => t.sessionId === 'ceo-A')!.decision).toEqual({
      wake: false,
      reason: 'chain-exhausted',
    });
    expect(targets.find((t) => t.sessionId === 'ceo-B')!.decision.wake).toBe(true);
  });

  test('⭐ 没有会话 ⇒ 不唤醒', () => {
    const targets = planAutoWakeTargets([{ ...noticeOf('x', 'd-x'), sessionId: '' }], {
      isSessionBusy: () => false,
      chainDepthOf: () => 0,
    });
    expect(targets[0].decision).toEqual({ wake: false, reason: 'no-session' });
  });

  test('⭐⭐⭐ 判据**只有一份**（批量判据内部必须走 `decideAutoWake`）', () => {
    const plannerSrc = stripComments(readWebSrc('services/chat/dispatchWake.ts'));
    expect(plannerSrc).toContain('decideAutoWake');
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G10 — hook 接线（源码级，**先剥注释**再匹配）
 * ──────────────────────────────────────────────────────────────────── */

describe('G10 — useCeoChat 的唤醒接线', () => {
  // ⭐⭐⭐ **先剥注释**（本仓已踩同款坑 3 次）：不剥的话，
  //   注释里提到一个符号名就算「接线还在」⇒ 守卫恒绿、变异直接漏过。
  const src = stripComments(readWebSrc('stage/hooks/useCeoChat.ts'));

  test('⭐⭐⭐ 判据必须走**纯函数**（不许在 hook 里自己另写一套）', () => {
    expect(src).toContain('planAutoWakeTargets');
    expect(src).not.toContain('decideAutoWake(');
  });

  test('⭐⭐⭐ 「在跑吗」与「链深」都必须按**它自己的会话**判', () => {
    expect(src).toContain('isTurnProcessing(turnStateRef.current, sid)');
    expect(src).toContain('chatTaskRegistry.hasLivePlaceholder(sid, CEO_MODULE_KEY)');
    expect(src).toContain('autoWakeChainBySession[sid] ?? 0');
    // ⭐ 旧写法（只看当前会话）必须**不在**代码里。
    expect(src).not.toContain('isTurnProcessing(turnStateRef.current, activeSessionId)');
  });

  test('⭐⭐ 续跑必须发往**那个会话**（而不是当前会话）', () => {
    // 唤醒的最后一个参数 = 目标会话 id。
    expect(src).toMatch(/buildWakePrompt\(notice\)[\s\S]{0,400}\n\s*sid,/);
  });

  test('⭐⭐ 定向写入：气泡 / 占位落进目标会话', () => {
    // ⚠️ 必须盯**调用点**（`dispatch(...)`），不能只盯符号名：
    //   只写 `toContain('addUserMessageToSession')` 会被 **import 行**满足
    //   ⇒ 真把调用改回 `addUserMessage` 也照样全绿（实测变异验证抓到过）。
    // ⚠️ 用**正则**（容忍换行/缩进）：写死成单行字符串 ⇒ 代码一换行就假红。
    expect(src).toMatch(/dispatch\(\s*addUserMessageToSession\(/);
    expect(src).toMatch(/dispatch\(\s*addCeoMessageToSession\(/);
    // ⭐ 反向：不许在「非当前会话」分支里退回无会话参数的入口。
    expect(src).not.toMatch(/else \{\s*dispatch\(\s*addUserMessage\(/);
  });

  test('⭐⭐ 「非当前会话」的回合必须按**会话自己的绑定**解析工作目录', () => {
    expect(src).toContain('preferSessionProject');
  });

  test('⭐⭐ 回合结算要能触发一次唤醒复查（忙碌期间到达的回报不被漏掉）', () => {
    expect(src).toContain('settledTick');
    expect(src).toContain('setSettledTick(');
  });
});
