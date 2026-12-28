/**
 * plan146-dispatch-wake-ux.test.tsx —— v1.0.36 / plan 146 守卫
 *
 * ## 用户反馈（2026-11-23）
 *
 * 「感觉 CEO 被唤醒的方式非常不性感，就相当于员工重新发了一条指令让 CEO 执行似的。
 *  Minimax 或 deepseek 派工之后会提示说等待员工执行，员工执行完，直接读取员工执行结果
 *  开始继续往下执行，感觉主会话一直在观察，体验很好。」
 *
 * ## 病根（三条，叠加）
 *
 * 1. **唤醒消息是「用户角色」的气泡** ⇒ 右对齐、用**用户身份**渲染
 *    ⇒ 用户看着像「有人给 CEO 下了一道指令」。
 * 2. **唤醒 prompt 的口吻是「指令」**（「系统自动把你叫醒，请据此继续推进」）
 *    ⇒ LLM 侧也读成「一条新请求」而不是「我那个活儿的回执」。
 * 3. **等待期间主会话是死的** ⇒ 派工工具立刻返回，回合结束，界面一动不动。
 *
 * ## 这个文件守什么
 *
 * - **G1** 唤醒消息的**格式**只有一份（写 = `buildWakePrompt`，读 = `parseWakeNotice`）；
 * - **G2** 唤醒消息带**系统提示标记**（实时写入 + 重载重建**两条路径都要带**）；
 * - **G3** 渲染成**居中细条**，不再冒充用户气泡；
 * - **G4** 等待期挂「**观察中**」状态条（数据源只有 `dispatch.items` 一份）。
 *
 * @module components/chat/__tests__/plan146-dispatch-wake-ux
 */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import {
  buildWakePrompt,
  parseWakeNotice,
  WAKE_NOTICE_PREFIX,
  type DispatchReportNotice,
} from '../../../services/chat/dispatchWake';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';
// ⚠️ reducer 是**默认导出**（命名导出里没有 `ceoChatReducer`）。
import ceoChatReducer, {
  addUserMessageToSession,
  createSession,
  setActiveSession,
  toCeoChatMessages,
} from '../../../store/slices/ceoChat.slice';
import {
  dispatchReducer,
  dispatchStarted,
  selectWaitingDispatchesForSession,
} from '../../../store/slices/dispatch.slice';
import { DispatchWakeStrip } from '../DispatchWakeStrip';
import { DispatchWaitingBar, formatElapsed } from '../DispatchWaitingBar';

// ⭐ `__dirname` = `packages/web/src/components/chat/__tests__` ⇒ 上溯 4 级到 `packages/web`.
const WEB_ROOT = resolve(__dirname, '../../../..');

function readWebSrc(rel: string): string {
  return readFileSync(resolve(WEB_ROOT, 'src', rel), 'utf-8');
}

const NOTICE: DispatchReportNotice = {
  dispatchId: 'd-146',
  sessionId: 'ceo-A',
  ok: true,
  employeeName: 'Zuckerberg',
  text: '【员工回报 · Zuckerberg · 已完成】封面已生成',
  at: 1,
};

/* ──────────────────────────────────────────────────────────────────────
 * G1 — 唤醒消息的格式（写与读**同一份**）
 * ──────────────────────────────────────────────────────────────────── */

describe('G1 — 唤醒消息的格式只有一份', () => {
  test('⭐⭐⭐ 以稳定前缀开头（重载后靠它认出来）', () => {
    expect(buildWakePrompt(NOTICE).startsWith(WAKE_NOTICE_PREFIX)).toBe(true);
  });

  test('⭐⭐⭐ 口吻是「**你派出去的那个任务的回执**」，不是「系统把你叫醒」', () => {
    const p = buildWakePrompt(NOTICE);
    expect(p).toContain('你派给 Zuckerberg 的任务已完成');
    expect(p).toContain('回执');
    // ⭐ 旧口吻必须消失（那正是「像一条新指令」的来源）。
    expect(p).not.toContain('自动把你叫醒');
    expect(p).not.toContain('请据此继续推进');
  });

  test('⭐⭐⭐ 仍带着回报正文（结论层）⇒ CEO 知道发生了什么', () => {
    expect(buildWakePrompt(NOTICE)).toContain('封面已生成');
  });

  test('⭐⭐⭐ parseWakeNotice 能还原员工名与结果', () => {
    expect(parseWakeNotice(buildWakePrompt(NOTICE))).toEqual({
      kind: 'dispatch-wake',
      employeeName: 'Zuckerberg',
      verdict: '已完成',
    });
    expect(
      parseWakeNotice(buildWakePrompt({ ...NOTICE, ok: false })),
    ).toEqual({ kind: 'dispatch-wake', employeeName: 'Zuckerberg', verdict: '失败' });
  });

  test('⭐⭐⭐ 普通用户消息**绝不能**被误判成系统提示', () => {
    expect(parseWakeNotice('帮我把这个视频剪一下')).toBeNull();
    expect(parseWakeNotice(undefined)).toBeNull();
    expect(parseWakeNotice('')).toBeNull();
  });

  test('⭐⭐⭐ 没有前缀 ⇒ 一律**不是**系统提示（哪怕正文长得像唤醒）', () => {
    // ⚠️ 这条钉的是「前缀是**准入条件**」：只靠正文匹配 ⇒ 用户打一句
    //   「你派给 Zuckerberg 的任务已完成。」就会把自己的话变成系统细条。
    expect(parseWakeNotice('你派给 Zuckerberg 的任务已完成。')).toBeNull();
  });

  test('⭐⭐⭐ 历史格式的唤醒消息**仍然**认得出来（前缀是协议，不能随手改）', () => {
    // ⚠️ 前缀一旦改了，**历史会话 JSONL** 里的唤醒消息就再也认不出来
    //   ⇒ 用户重载一次 ⇒ 细条又退回「用户气泡」（正是本轮要修的问题）。
    // ⇒ 这条用**字面量**（不引用常量）把线上格式钉住。
    const legacy = '【派工结果回流 · 自动续跑】\n你派给 Zuckerberg 的任务已完成。';
    expect(parseWakeNotice(legacy)).toEqual({
      kind: 'dispatch-wake',
      employeeName: 'Zuckerberg',
      verdict: '已完成',
    });
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G2 — 唤醒消息带「系统提示」标记（两条路径都要带）
 * ──────────────────────────────────────────────────────────────────── */

describe('G2 — 唤醒消息必须带系统提示标记', () => {
  test('⭐⭐⭐ 实时写入 ⇒ 消息带 systemNotice', () => {
    let s = ceoChatReducer(undefined, { type: 'noop' } as never);
    s = ceoChatReducer(s, createSession({ id: 'ceo-A', title: 'A' }) as never);
    s = ceoChatReducer(s, setActiveSession('ceo-A') as never);

    const text = buildWakePrompt(NOTICE);
    s = ceoChatReducer(
      s,
      addUserMessageToSession('ceo-A', text, undefined, parseWakeNotice(text) ?? undefined) as never,
    );

    const msg = s.sessions.find((x) => x.id === 'ceo-A')!.messages.at(-1)!;
    expect(msg.systemNotice).toEqual({
      kind: 'dispatch-wake',
      employeeName: 'Zuckerberg',
      verdict: '已完成',
    });
  });

  test('⭐⭐⭐ 重载重建 ⇒ **同样**带 systemNotice（否则刷新一次就变回用户气泡）', () => {
    const rows = [
      {
        id: 'm-1',
        role: 'user' as const,
        text: buildWakePrompt(NOTICE),
        createdAt: '2026-11-23T10:00:00.000Z',
      },
      {
        id: 'm-2',
        role: 'user' as const,
        text: '帮我把这个视频剪一下',
        createdAt: '2026-11-23T10:01:00.000Z',
      },
    ];
    const msgs = toCeoChatMessages(rows as never);
    expect(msgs[0].systemNotice?.kind).toBe('dispatch-wake');
    // ⭐ 普通用户消息**不带**标记（否则用户打的字也会变成系统条）。
    expect(msgs[1].systemNotice).toBeUndefined();
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G3 — 渲染成细条（不冒充用户气泡）
 * ──────────────────────────────────────────────────────────────────── */

describe('G3 — 唤醒消息渲染成「系统细条」', () => {
  test('⭐⭐⭐ 细条上能看到员工名与结果', () => {
    render(
      <DispatchWakeStrip
        notice={{ kind: 'dispatch-wake', employeeName: 'Zuckerberg', verdict: '已完成' }}
      />,
    );
    expect(screen.getByTestId('dispatch-wake-strip')).toBeTruthy();
    // ⭐ 词组要读得通（实测截图发现「派工结果已回流 Zuckerberg 已完成」黏在一起）。
    expect(screen.getByText(/Zuckerberg 的派工已完成/)).toBeTruthy();
    expect(screen.getByText(/自动续跑/)).toBeTruthy();
  });

  test('⭐⭐⭐ CEO 聊天必须走 systemNotice 分支（且**不再**当普通用户气泡渲染）', () => {
    const src = stripSourceComments(readWebSrc('stage/components/ceo-chat.tsx'));
    // ⚠️ 必须盯**分支条件**与**组件用法**（盯符号名会被 import 行满足 ⇒ 恒绿）。
    expect(src).toMatch(/if\s*\(\s*msg\.systemNotice\s*\)/);
    expect(src).toMatch(/<DispatchWakeStrip\s+notice=\{msg\.systemNotice\}/);
    // ⭐ 反向：不能把系统提示塞回「用户气泡」那条路。
    expect(src).not.toMatch(/systemNotice[^\n]*\n[^\n]*addUserMessage\(/);
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G4 — 等待期的「观察中」状态条
 * ──────────────────────────────────────────────────────────────────── */

describe('G4 — 等待员工干活期间要有一条「观察中」状态条', () => {
  const ITEM = {
    dispatchId: 'd-146-wait',
    sessionKey: 'clawdao:ceo:ceo-A',
    employeeId: 'zuck',
    employeeName: 'Zuckerberg',
    employeeSessionKey: 'clawdao:employee:zuck:s1',
    taskTitle: '做张封面',
    startedAt: new Date(Date.now() - 125_000).toISOString(),
    status: 'running' as const,
  };

  test('⭐⭐⭐ 选择器：按会话过滤，且只留「进行中/排队」', () => {
    const done = { ...ITEM, dispatchId: 'd-done', status: 'done' as const };
    const other = { ...ITEM, dispatchId: 'd-other', sessionKey: 'clawdao:ceo:ceo-B' };
    const state = { dispatch: { items: [ITEM, done, other] } } as never;
    const got = selectWaitingDispatchesForSession(state, 'clawdao:ceo:ceo-A');
    expect(got.map((x) => x.dispatchId)).toEqual(['d-146-wait']);
    expect(selectWaitingDispatchesForSession(state, 'clawdao:ceo:ceo-B')).toHaveLength(1);
    expect(selectWaitingDispatchesForSession(state, undefined)).toHaveLength(0);
  });

  test('⭐⭐⭐ 有等待 ⇒ 显示员工名与计时', () => {
    const store = configureStore({ reducer: { dispatch: dispatchReducer } });
    store.dispatch(dispatchStarted(ITEM as never));
    render(
      <Provider store={store}>
        <DispatchWaitingBar sessionKey="clawdao:ceo:ceo-A" />
      </Provider>,
    );
    expect(screen.getByTestId('dispatch-waiting-bar')).toBeTruthy();
    expect(screen.getByText(/正在等待/)).toBeTruthy();
    // ⭐ 员工名**只出现一次**（重复 ⇒ 「正在等待 Zuckerberg 完成派工 Zuckerberg · 2:05」）。
    expect(screen.getAllByText(/Zuckerberg/).length).toBe(1);
  });

  test('⭐⭐ 没有等待 ⇒ **不渲染**（不能留一条空条）', () => {
    const store = configureStore({ reducer: { dispatch: dispatchReducer } });
    const { container } = render(
      <Provider store={store}>
        <DispatchWaitingBar sessionKey="clawdao:ceo:ceo-A" />
      </Provider>,
    );
    expect(container.querySelector('[data-testid="dispatch-waiting-bar"]')).toBeNull();
  });

  test('⭐ 计时格式', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(125_000)).toBe('2:05');
    expect(formatElapsed(3_725_000)).toBe('1:02:05');
  });

  test('⭐⭐⭐ CEO 聊天必须挂上这条状态条', () => {
    const src = stripSourceComments(readWebSrc('stage/components/ceo-chat.tsx'));
    // ⚠️ 盯 **JSX 用法**（`toContain('DispatchWaitingBar')` 会被 import 行满足 ⇒ 恒绿）。
    expect(src).toMatch(/<DispatchWaitingBar\b/);
  });
});
