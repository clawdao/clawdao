/**
 * __tests__/plan081-turn-lifecycle.test.ts —— v1.0.34 / plan 081 / W2 + W3
 *
 * 盯的是两件事：
 *
 *   ① **回合终态必发**（W2）—— 每个回合结束（正常 / 中止 / 结算 / 异常 / 超时）
 *      都**必定**发一次终态；真机上过去 100 次里只有 **2** 次有终态（运气）。
 *   ② **消息配对**（W3）—— 每条 `message_start` 都必须有配对的 `message_end`。
 *
 * ⚠️ 静态扫描**先剥注释再匹配** —— 本仓在这个坑上栽过三次
 *   （fix-26 G7 / fix-27 G16 / fix-39 M5），详见 `helpers/strip-comments.ts`。
 */

import { describe, expect, test, beforeEach } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  __resetTurnLifecycle,
  activeTurn,
  beginTurn,
  buildTurnEndEvents,
  endTurn,
  onMessageEnd,
  onMessageStart,
} from '../turn-lifecycle';
import { stripComments } from './helpers/strip-comments';

const SRC_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'pi-runtime.ts');

beforeEach(() => {
  __resetTurnLifecycle();
});

describe('G1 —— `message_start` 必须有配对的 `message_end`', () => {
  test('start, start, end ⇒ 未配对数 === 1', () => {
    const turn = beginTurn('s1');
    onMessageStart('s1');
    onMessageStart('s1');
    onMessageEnd('s1');
    const info = endTurn(turn, 'completed');
    expect(info?.unpaired).toBe(1);
  });

  test('start, end ⇒ 未配对数 === 0', () => {
    const turn = beginTurn('s1');
    onMessageStart('s1');
    onMessageEnd('s1');
    const info = endTurn(turn, 'completed');
    expect(info?.unpaired).toBe(0);
  });

  test('⭐ 配对按 **FIFO**（vendor 的 `AgentMessage` 没有 id 字段）', () => {
    const turn = beginTurn('s1');
    onMessageStart('s1');   // m1
    onMessageStart('s1');   // m2
    onMessageEnd('s1');     // 配掉 m1 ⇒ m2 仍未配对
    expect(endTurn(turn, 'completed')?.unpaired).toBe(1);
  });

  test('⭐ 回合正常结束却有未配对消息 ⇒ 判据能抓到（这是 081 §2 W3 的主判据）', () => {
    const turn = beginTurn('s1');
    onMessageStart('s1');
    const info = endTurn(turn, 'completed');
    // 正常结束 + unpaired > 0 ⇒ 这是**异常形态**，守卫必须能看见。
    expect(info?.unpaired).toBeGreaterThan(0);
    expect(info?.outcome).toBe('completed');
  });

  test('没有在途回合时记消息不抛错（静默忽略）', () => {
    expect(() => {
      onMessageStart('nobody');
      onMessageEnd('nobody');
    }).not.toThrow();
  });
});

describe('G5 —— 终态**幂等**（一个回合只发一次）', () => {
  test('endTurn 调两次 ⇒ 第二次返回 null', () => {
    const turn = beginTurn('s1');
    expect(endTurn(turn, 'completed')).not.toBeNull();
    expect(endTurn(turn, 'completed')).toBeNull();
  });

  test('⭐ 终态载荷带齐「为什么结束 / 多久 / 未配对多少」', () => {
    const turn = beginTurn('s1');
    const info = endTurn(turn, 'aborted');
    expect(info?.outcome).toBe('aborted');
    expect(typeof info?.turnSeq).toBe('number');
    expect(typeof info?.durationMs).toBe('number');
    expect(info?.unpaired).toBe(0);
  });

  test('⭐ 终态事件是**两条且顺序固定**（`status_change{idle}` 在前）', () => {
    const turn = beginTurn('s1');
    const info = endTurn(turn, 'completed')!;
    const events = buildTurnEndEvents(info);
    expect(events).toHaveLength(2);
    expect(events[0].type).toBe('status_change');
    expect((events[0].payload as { status?: string }).status).toBe('idle');
    expect(events[1].type).toBe('session.turn_end');
    expect(events[1].payload).toMatchObject({
      outcome: 'completed',
      turnSeq: info.turnSeq,
    });
  });

  test('⭐ `session.turn_end` 的载荷里带 `unpaired`（083 的崩溃采集要用）', () => {
    const turn = beginTurn('s1');
    onMessageStart('s1');
    const info = endTurn(turn, 'error')!;
    const events = buildTurnEndEvents(info);
    expect((events[1].payload as { unpaired?: number }).unpaired).toBe(1);
  });
});

describe('并发 —— 同会话的多个回合不得互相收尾', () => {
  test('⭐ 先发起的回合收尾时，**不得**关掉后一个回合的账本', () => {
    const first = beginTurn('s1');
    const second = beginTurn('s1');
    expect(first.turnSeq).not.toBe(second.turnSeq);
    // 事件归属：最早未结束的回合
    onMessageStart('s1');
    expect(activeTurn('s1')).toBe(first);
    endTurn(first, 'completed');
    expect(activeTurn('s1')).toBe(second);
    onMessageEnd('s1');
    expect(endTurn(second, 'completed')?.unpaired).toBe(0);
  });

  test('不同会话互不影响', () => {
    const a = beginTurn('sa');
    const b = beginTurn('sb');
    onMessageStart('sa');
    expect(endTurn(a, 'completed')?.unpaired).toBe(1);
    expect(endTurn(b, 'completed')?.unpaired).toBe(0);
  });
});

describe('G6 —— 接线级：三条出口都发终态', () => {
  const code = stripComments(readFileSync(SRC_PATH, 'utf-8'));

  function sliceOf(startNeedle: string, endNeedle: string): string {
    const start = code.indexOf(startNeedle);
    expect(start, `锚点未命中：${startNeedle}`).toBeGreaterThan(-1);
    const end = code.indexOf(endNeedle, start);
    expect(end, `锚点未命中：${endNeedle}`).toBeGreaterThan(-1);
    return code.slice(start, end);
  }

  const promptEmployee = sliceOf(
    'export async function promptEmployee(',
    'async function promptEmployeeInner(',
  );

  test('回合账本开在 `promptEmployee`（覆盖「准备阶段就失败」的出口）', () => {
    expect(promptEmployee).toContain('beginTurn(sessionKey)');
  });

  test('⭐ 三条出口都在同一个 `finally` 里收尾 ⇒ 终态必发', () => {
    expect(promptEmployee).toContain('finally {');
    const finallyIdx = promptEmployee.lastIndexOf('finally {');
    const publishIdx = promptEmployee.indexOf('publishTurnTerminal(turn, outcome)');
    expect(publishIdx).toBeGreaterThan(-1);
    expect(publishIdx).toBeGreaterThan(finallyIdx);
  });

  test('⭐ 三条出口各自改写「为什么结束」', () => {
    // ① 结算（用户点停止 / 客户端断连 / 超时）
    expect(promptEmployee).toContain("raced.settlement.kind === 'timeout'");
    expect(promptEmployee).toContain("'client-disconnected'");
    // ② 内层把 provider 报错翻成 `{success:false}`（不是抛异常）
    expect(promptEmployee).toContain("raced.value?.success === false");
    // ③ 抛异常
    expect(promptEmployee).toContain("outcome = 'error'");
  });

  test('⭐ 消息配对接在订阅回调里（判的是**顶层**事件类型）', () => {
    expect(code).toContain("event.type === 'message_start'");
    expect(code).toContain("event.type === 'message_end'");
    expect(code).toContain('onMessageStart(sessionKey)');
    expect(code).toContain('onMessageEnd(sessionKey)');
  });

  test('⭐ 配对必须排在**任何丢帧判据之前**（否则丢一帧就破坏配对）', () => {
    const onStartIdx = code.indexOf('onMessageStart(sessionKey)');
    const noiseIdx = code.indexOf('isNoiseEvent(finalEvent');
    expect(onStartIdx).toBeGreaterThan(-1);
    expect(noiseIdx).toBeGreaterThan(-1);
    expect(onStartIdx).toBeLessThan(noiseIdx);
  });
});
