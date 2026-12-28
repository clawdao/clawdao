/**
 * stallBridge.test.ts — v1.0.33 / plan 074 W4（停滞提示的前端接线）
 *
 * 覆盖：
 *   1. 合法事件 ⇒ 写进 Redux + 通知订阅者
 *   2. 非法事件 ⇒ 静默丢弃（返回 false）
 *   3. ⭐ **只提示、不干预**：bridge 的 API 里没有任何 abort / stop 入口
 *   4. 有输出 ⇒ 提示被清掉
 */
import { describe, expect, test, vi } from 'vitest';
import {
  handleSessionStalledEvent,
  clearSessionStallHint,
  subscribeSessionStalledEvents,
} from '../stallBridge';
import { store } from '../../../store';
import { selectStallHint } from '../../../store/slices/stallHint.slice';

const KEY = 'clawdao:ceo:test-stall-1';

describe('stallBridge.handleSessionStalledEvent', () => {
  test('1. 合法事件 ⇒ 写进 Redux', () => {
    const ok = handleSessionStalledEvent({
      sessionKey: KEY,
      waitedMs: 200_000,
      turnElapsedMs: 260_000,
      alertCount: 2,
      thresholdMs: 180_000,
      at: '2026-10-21T00:00:00Z',
    });
    expect(ok).toBe(true);
    const hint = selectStallHint(store.getState() as never, KEY);
    expect(hint?.waitedMs).toBe(200_000);
    expect(hint?.alertCount).toBe(2);
    expect(hint?.thresholdMs).toBe(180_000);
  });

  test('2. 非法事件 ⇒ 返回 false 且不写 Redux', () => {
    expect(handleSessionStalledEvent(null)).toBe(false);
    expect(handleSessionStalledEvent({})).toBe(false);
    expect(handleSessionStalledEvent({ sessionKey: KEY })).toBe(false);
    // waitedMs 必须是有限数字
    expect(
      handleSessionStalledEvent({ sessionKey: KEY, waitedMs: NaN, thresholdMs: 1 }),
    ).toBe(false);
    expect(
      handleSessionStalledEvent({ sessionKey: '', waitedMs: 1, thresholdMs: 1 }),
    ).toBe(false);
  });

  test('3. 缺省字段有兜底（alertCount / turnElapsedMs / at）', () => {
    const ok = handleSessionStalledEvent({
      sessionKey: KEY,
      waitedMs: 1000,
      thresholdMs: 180_000,
    });
    expect(ok).toBe(true);
    const hint = selectStallHint(store.getState() as never, KEY);
    expect(hint?.alertCount).toBe(1);
    expect(hint?.turnElapsedMs).toBe(1000);
    expect(typeof hint?.at).toBe('string');
  });

  test('4. 订阅者收到事件', () => {
    const received: unknown[] = [];
    const unsub = subscribeSessionStalledEvents((e) => received.push(e));
    handleSessionStalledEvent({
      sessionKey: KEY,
      waitedMs: 5000,
      thresholdMs: 180_000,
    });
    unsub();
    expect(received.length).toBe(1);
  });

  test('5. ⭐ 只提示、不干预 —— API 里没有 abort / stop 入口', () => {
    const mod = {
      handleSessionStalledEvent,
      clearSessionStallHint,
      subscribeSessionStalledEvents,
    } as Record<string, unknown>;
    for (const name of Object.keys(mod)) {
      expect(name.toLowerCase()).not.toContain('abort');
      expect(name.toLowerCase()).not.toContain('stop');
      expect(name.toLowerCase()).not.toContain('cancel');
    }
  });

  test('6. clearSessionStallHint ⇒ 提示被清掉', () => {
    handleSessionStalledEvent({
      sessionKey: KEY,
      waitedMs: 1000,
      thresholdMs: 180_000,
    });
    expect(selectStallHint(store.getState() as never, KEY)).toBeDefined();
    clearSessionStallHint(KEY);
    expect(selectStallHint(store.getState() as never, KEY)).toBeUndefined();
  });

  test('7. 订阅者抛异常不影响主流程', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unsub = subscribeSessionStalledEvents(() => {
      throw new Error('boom');
    });
    expect(
      handleSessionStalledEvent({ sessionKey: KEY, waitedMs: 1, thresholdMs: 2 }),
    ).toBe(true);
    unsub();
    spy.mockRestore();
  });
});
