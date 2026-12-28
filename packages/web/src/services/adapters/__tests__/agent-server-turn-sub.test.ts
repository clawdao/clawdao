/**
 * agent-server-turn-sub.test.ts — 一轮订阅的生命周期（plan 137 / v1.0.36）。
 *
 * ## 守的是什么
 *
 * 旧实现里，适配器的**成功路径不退订** ⇒ 每个发过言的历史会话都永久留一条
 * `EventSource` ⇒ 真机实测（2026-11-20，桌面端已装版）WebKit 网络进程
 * **6 / 6 全是 SSE** ⇒ per-origin 连接池被吃干 ⇒ 界面「卡死」且零报错。
 *
 * ⇒ 这里把「订阅何时结束」钉成几条可证伪的规则：
 *   ① **回合终态（`session.turn_end`）送达 ⇒ 退订**；
 *   ② **终态必须先到 UI 再退订**（它是 plan 120 的第二条界面收敛通路）；
 *   ③ ⭐ **有在途派工时不退订**（fix-43：派工回报在回合**结束后**才到
 *      ⇒ 那时必须还有人在听那个 topic ⇒ 提前退订会把「员工回报」打坏）；
 *   ④ 派工回报到达 ⇒ 退订；
 *   ⑤ 终态迟迟不来 ⇒ **宽限到期兜底退订**；
 *   ⑥ 派工回报**永不到** ⇒ **硬上限**到期强制退订（防连接常驻）。
 */

import { describe, expect, test, vi, beforeEach, afterEach } from 'vitest';

// ⚠️ 必须在被测模块加载前替换（vitest 会提升 `vi.mock`）。
const subscribeMock = vi.fn();
vi.mock('../../agent-events', () => ({
  subscribeAgentEvents: (
    topic: string,
    fn: (e: unknown) => void,
    options?: { anchorToNow?: boolean },
  ) => {
    subscribeMock(topic, fn, options);
    return () => { /* 退订句柄 */ };
  },
}));

import {
  createTurnSubscription,
  TURN_TERMINAL_EVENT,
  DISPATCH_STARTED_EVENT,
  DISPATCH_COMPLETED_EVENT,
  DEFAULT_TURN_GRACE_MS,
} from '../agent-server-turn-sub';

beforeEach(() => {
  subscribeMock.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** 拿到注册进单例的那个回调 ⇒ 模拟侧写推来一帧。 */
function pushFrame(frame: unknown): void {
  const handler = subscribeMock.mock.calls[0]![1] as (e: unknown) => void;
  handler(frame);
}

describe('一轮订阅的生命周期（plan 137）', () => {
  test('① ⭐ 回合终态（`session.turn_end`）送达 ⇒ **退订**', () => {
    const sub = createTurnSubscription('clawdao:ceo:c1', () => {});
    expect(subscribeMock).toHaveBeenCalledTimes(1);
    expect(sub.released).toBe(false);

    pushFrame({ type: TURN_TERMINAL_EVENT, seq: 7 });

    expect(sub.released).toBe(true);
  });

  test('② ⭐⭐ 终态**先转发给 UI**、**再**退订（顺序是承重的）', () => {
    const seen: string[] = [];
    const sub = createTurnSubscription('clawdao:ceo:c2', (event) => {
      seen.push(event.type);
      // ⭐ 在 UI 收到终态的那一刻，订阅**还应当是活的**
      //   （先退订 = 把 plan 120 的第二条收敛通路吃掉）。
      expect(sub.released).toBe(false);
    });

    pushFrame({ type: TURN_TERMINAL_EVENT, seq: 8 });

    expect(seen).toEqual([TURN_TERMINAL_EVENT]);
    expect(sub.released).toBe(true);
  });

  test('③ ⭐ 非终态事件**不**退订（回合还在跑）', () => {
    const sub = createTurnSubscription('clawdao:ceo:c3', () => {});
    pushFrame({ type: 'text', seq: 1 });
    pushFrame({ type: 'status_change', seq: 2 });
    expect(sub.released).toBe(false);
  });

  test('④ ⭐⭐⭐ **有在途派工 ⇒ 回合结束也不退订**（fix-43：员工回报还没到）', () => {
    const sub = createTurnSubscription('clawdao:ceo:c4', () => {});

    // 回合里派了工
    pushFrame({ type: DISPATCH_STARTED_EVENT, dispatchId: 'd1' });
    expect(sub.pendingDispatches).toBe(1);

    // 回合结束 —— **不能退订**（回报会在几分钟后到）
    pushFrame({ type: TURN_TERMINAL_EVENT, seq: 9 });
    expect(sub.released).toBe(false);
    expect(sub.pendingDispatches).toBe(1);
  });

  test('⑤ ⭐⭐⭐ 派工回报到达 ⇒ **退订**（连接还给池子）', () => {
    const sub = createTurnSubscription('clawdao:ceo:c5', () => {});
    pushFrame({ type: DISPATCH_STARTED_EVENT, dispatchId: 'd1' });
    pushFrame({ type: TURN_TERMINAL_EVENT, seq: 9 });
    expect(sub.released).toBe(false);

    pushFrame({ type: DISPATCH_COMPLETED_EVENT, dispatchId: 'd1', ok: true });
    expect(sub.pendingDispatches).toBe(0);
    expect(sub.released).toBe(true);
  });

  test('⑥ ⭐ 终态迟迟不来 ⇒ **宽限到期兜底退订**（防连接常驻）', () => {
    vi.useFakeTimers();
    const sub = createTurnSubscription('clawdao:ceo:c6', () => {}, { graceMs: 1_000 });

    sub.settle();
    expect(sub.released).toBe(false);

    vi.advanceTimersByTime(999);
    expect(sub.released).toBe(false);

    vi.advanceTimersByTime(1);
    expect(sub.released).toBe(true);
  });

  test('⑦ ⭐ 终态先到 ⇒ `settle()` **不再**起宽限定时器（不重复退订）', () => {
    vi.useFakeTimers();
    const sub = createTurnSubscription('clawdao:ceo:c7', () => {});
    pushFrame({ type: TURN_TERMINAL_EVENT, seq: 10 });
    expect(sub.released).toBe(true);

    expect(() => sub.settle()).not.toThrow();
    vi.advanceTimersByTime(DEFAULT_TURN_GRACE_MS * 2);
    expect(sub.released).toBe(true);
  });

  test('⑧ ⭐⭐ 派工回报**永不到** ⇒ 硬上限到期强制退订（不常驻）', () => {
    vi.useFakeTimers();
    const sub = createTurnSubscription(
      'clawdao:ceo:c8',
      () => {},
      { graceMs: 1_000, dispatchWaitCapMs: 5_000 },
    );
    pushFrame({ type: DISPATCH_STARTED_EVENT, dispatchId: 'd1' });
    pushFrame({ type: TURN_TERMINAL_EVENT, seq: 11 });
    expect(sub.released).toBe(false);

    vi.advanceTimersByTime(4_999);
    expect(sub.released).toBe(false);

    // ⭐ 上限到了 ⇒ 强制退订（回报仍在会话 JSONL ⇒ 重载后可见）
    vi.advanceTimersByTime(1);
    expect(sub.released).toBe(true);
  });

  test('⑨ ⭐ 错误出口 `releaseWhenIdle()`：有在途派工 ⇒ 仍然等回报', () => {
    const sub = createTurnSubscription('clawdao:ceo:c9', () => {});
    pushFrame({ type: DISPATCH_STARTED_EVENT, dispatchId: 'd1' });

    sub.releaseWhenIdle();
    expect(sub.released).toBe(false);

    pushFrame({ type: DISPATCH_COMPLETED_EVENT, dispatchId: 'd1', ok: false });
    expect(sub.released).toBe(true);
  });

  test('⑩ ⭐ 退订是**幂等**的（重复调用不炸、不重复动作）', () => {
    const sub = createTurnSubscription('clawdao:ceo:c10', () => {});
    pushFrame({ type: TURN_TERMINAL_EVENT, seq: 12 });
    expect(() => sub.release()).not.toThrow();
    expect(() => sub.release()).not.toThrow();
    expect(sub.released).toBe(true);
  });

  test('⑪ ⭐⭐ 一轮订阅必须开 `anchorToNow`（只接本轮新增的事件）', () => {
    createTurnSubscription('clawdao:ceo:c11', () => {});
    expect(subscribeMock).toHaveBeenCalledTimes(1);
    // 第三个参数 = 订阅选项；不开它 ⇒ 冷启动 `?since=0` 的历史重放会被
    // 注进本轮占位气泡（用户报的「重复输出上面的信息」）。
    expect(subscribeMock.mock.calls[0]![2]).toEqual({ anchorToNow: true });
  });
});
