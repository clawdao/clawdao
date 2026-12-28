/**
 * `dispatchReportBridge.test.ts` —— **异步派工回报的前端接线**（v1.0.33 / fix-43）。
 *
 * ⭐ 它守住三件事：
 *
 * | # | 不变量 |
 * |---|---|
 * | W1 | ⭐ **跨端契约**：侧写发的 type 名 / 字段名 = 前端认的（两端各写一份 ⇒ 没有任何类型保护） |
 * | W2 | 合法回报 ⇒ CEO 会话里**多一条**消息；不是当前会话 ⇒ **不串台** |
 * | W3 | 畸形帧 ⇒ **静默丢弃**（SSE 上的帧来源不可信） |
 *
 * @module services/bus/__tests__/dispatchReportBridge
 */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  DISPATCH_COMPLETED_EVENT_TYPE,
  handleDispatchCompletedEvent,
  isDispatchCompletedEvent,
} from '../dispatchReportBridge';
import { store } from '../../../store';
import { createSession, setActiveSession } from '../../../store/slices/ceoChat.slice';

// ⭐ plan 076 S1.1：核心主程序搬到 `packages/clawdao/src/server/`。
const PACKAGES_ROOT = resolve(__dirname, '../../../../..');
const SIDECAR_ROOT = resolve(PACKAGES_ROOT, 'clawdao/src/server');
const WEB_ROOT = resolve(PACKAGES_ROOT, 'web');

/** 造一个 CEO 会话并设为当前会话，返回它的 FE 会话 id。 */
function activateCeoSession(id: string): string {
  store.dispatch(createSession({ id, title: `t-${id}` }));
  store.dispatch(setActiveSession(id));
  return id;
}

describe('⭐ W1 —— 跨端契约（sidecar ↔ FE）', () => {
  const sidecarSrc = readFileSync(
    resolve(SIDECAR_ROOT, 'extensions/dispatch-async.ts'),
    'utf-8',
  );
  const adapterSrc = readFileSync(
    resolve(WEB_ROOT, 'src/services/adapters/agent-server.ts'),
    'utf-8',
  );

  test('事件 type 名两端一致', () => {
    expect(sidecarSrc).toContain("DISPATCH_COMPLETED_EVENT_TYPE = 'dispatch.completed'");
    expect(adapterSrc).toContain('DISPATCH_COMPLETED_EVENT_TYPE');
  });

  test('⭐ 常量住在**常驻订阅**里（回合结束后回报也能收到）', () => {
    // ⚠️ 回报到达时 CEO 回合**早就结束**了 ⇒ 回合级回调已注销
    // ⇒ 回报必须挂在**常驻**的 per-topic 订阅上。
    expect(adapterSrc).toContain('handleDispatchCompletedEvent(data)');
  });

  test('字段名两端一致', () => {
    for (const field of ['sessionKey', 'employeeId', 'employeeName', 'ok', 'reply', 'text']) {
      expect(sidecarSrc, `sidecar 应产出 ${field}`).toContain(field);
    }
  });
});

describe('fix-43 —— 回报桥（前端）', () => {
  test('W2 —— 合法回报 ⇒ CEO 会话里多一条「员工回报」', () => {
    const sessionId = activateCeoSession('ceo-fix43-report-1');
    const topic = `clawdao:ceo:${sessionId}`;
    const before = store.getState().ceoChat.messages.length;

    const ok = handleDispatchCompletedEvent({
      type: DISPATCH_COMPLETED_EVENT_TYPE,
      sessionKey: topic,
      dispatchId: 'd-1',
      employeeId: 'lisa',
      employeeName: 'Lisa',
      ok: true,
      reply: '干完了',
      text: '【员工回报 · Lisa】干完了',
      at: '2026-10-29T00:00:00.000Z',
    });

    expect(ok).toBe(true);
    const after = store.getState().ceoChat.messages;
    expect(after.length).toBe(before + 1);
    expect(after[after.length - 1]!.content).toContain('员工回报');
    expect(after[after.length - 1]!.content).toContain('Lisa');
  });

  test('⭐ W2b —— 不是当前会话的回报 ⇒ **不串台**（落到它自己的会话，不进当前面板）', () => {
    // ⭐ v1.0.34 / plan 109 —— **语义变了**（旧行为：不是当前会话就**整条丢弃**）。
    //
    // 旧行为的问题：用户切到别的会话后，派工回报**哪儿都不去**（既不在派工会话，
    // 也不在当前会话）⇒ 用户看到「派工了，但结果不见了」。
    //
    // 新行为：回报写回**它自己的**会话（= 派工时的那次对话）；
    //           **当前**面板一条都不多 ⇒ 「不串台」这条不变量**仍然成立**。
    activateCeoSession('ceo-fix43-report-2');
    const otherId = 'ceo-fix43-report-2-other';
    store.dispatch(createSession({ id: otherId, title: 'other' }));
    // 切回「当前会话」（= 另一个会话）
    store.dispatch(setActiveSession('ceo-fix43-report-2'));

    const before = store.getState().ceoChat.messages.length;
    const ok = handleDispatchCompletedEvent({
      type: DISPATCH_COMPLETED_EVENT_TYPE,
      sessionKey: `clawdao:ceo:${otherId}`,
      dispatchId: 'd-2',
      employeeId: 'lisa',
      employeeName: 'Lisa',
      ok: true,
      reply: 'x',
      text: '【员工回报 · Lisa】x',
      at: '2026-10-29T00:00:00.000Z',
    });

    expect(ok).toBe(true);
    // ① 当前面板（当前会话）**一条都不该多** ⇒ 不串台。
    expect(store.getState().ceoChat.messages.length).toBe(before);
    // ② 回报落进**它自己的**会话。
    const other = store.getState().ceoChat.sessions.find((s) => s.id === otherId);
    expect(other?.messages.length).toBe(1);
    expect(other?.messages[0]!.content).toContain('员工回报');
  });

  test('W3 —— 畸形帧 ⇒ 静默丢弃', () => {
    expect(isDispatchCompletedEvent(null)).toBe(false);
    expect(isDispatchCompletedEvent({})).toBe(false);
    expect(isDispatchCompletedEvent({ type: 'dispatch.completed' })).toBe(false);
    expect(
      isDispatchCompletedEvent({ type: 'dispatch.completed', sessionKey: 'x' }),
    ).toBe(false);
    expect(handleDispatchCompletedEvent({ type: 'text', text: 'x' })).toBe(false);
  });
});
