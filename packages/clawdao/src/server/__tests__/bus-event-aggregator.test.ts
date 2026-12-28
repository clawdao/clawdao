/**
 * `__tests__/bus-event-aggregator.test.ts` —— v1.0.34 / plan 105 W7
 *
 * ## 守卫清单
 *
 * | # | 量什么 | 为什么 |
 * |---|---|---|
 * | G1 | 连续增量合并成**一条**，文本**逐字保留** | 合并必须无损 |
 * | G2 | **非增量**事件打断聚合链 | 事件边界不能被吃掉 |
 * | G3 | `thinking` 与 `text` **不互相合并** | 两条不同的渲染通道 |
 * | G4 | 聚合块带 `aggregated` 计数 | 消费者要知道「这是聚合过的」 |
 * | G5 | 时间戳取链的**第一条** | 保持与原始序列一致 |
 * | G6 | **纯函数**：无模块级状态（两次调用互不干扰） | 并发安全 |
 * | G7 | 空输入 ⇒ 空输出 | 边界 |
 * | G8 | 落库路径**真的调用**了聚合器（源码级，剥注释） | 没接线 = 零 |
 *
 * Run: `bun test src/server/__tests__/bus-event-aggregator.test.ts` from `packages/clawdao`.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { AGGREGATED_MARKER, aggregateBusEvents } from '../bus-event-aggregator';

/** 造一条增量事件。 */
const delta = (type: string, text: string, ts: string) => ({
  type,
  timestamp: ts,
  payload: { text },
});

describe('bus-event-aggregator · 基本语义', () => {
  test('G1: 连续增量合并成一条，文本逐字保留', () => {
    const input = [
      delta('thinking', 'Let', '2026-11-10T00:00:00.000Z'),
      delta('thinking', ' me', '2026-11-10T00:00:00.001Z'),
      delta('thinking', ' understand', '2026-11-10T00:00:00.002Z'),
    ];
    const r = aggregateBusEvents(input);
    expect(r.events.length).toBe(1);
    expect(r.stats.before).toBe(3);
    expect(r.stats.after).toBe(1);
    expect(r.stats.merged).toBe(2);
    const ev = r.events[0] as { type: string; payload: { text: string } };
    expect(ev.type).toBe('thinking');
    // ⭐ 文本**逐字**保留（拼接顺序不变）
    expect(ev.payload.text).toBe('Let me understand');
  });

  test('G2: 非增量事件打断聚合链', () => {
    const input = [
      delta('thinking', 'a', '2026-11-10T00:00:00.000Z'),
      delta('thinking', 'b', '2026-11-10T00:00:00.001Z'),
      { type: 'tool_event', timestamp: '2026-11-10T00:00:00.002Z', payload: { tool: 'bash' } },
      delta('thinking', 'c', '2026-11-10T00:00:00.003Z'),
    ];
    const r = aggregateBusEvents(input);
    // ⇒ 聚合块 + tool_event + 聚合块 = 3 条
    expect(r.events.length).toBe(3);
    expect((r.events[0] as { payload: { text: string } }).payload.text).toBe('ab');
    expect((r.events[1] as { type: string }).type).toBe('tool_event');
    expect((r.events[2] as { payload: { text: string } }).payload.text).toBe('c');
  });

  test('G3: thinking 与 text 不互相合并（两条渲染通道）', () => {
    const input = [
      delta('thinking', 'T1', '2026-11-10T00:00:00.000Z'),
      delta('text', 'X1', '2026-11-10T00:00:00.001Z'),
      delta('text', 'X2', '2026-11-10T00:00:00.002Z'),
    ];
    const r = aggregateBusEvents(input);
    expect(r.events.length).toBe(2);
    expect((r.events[0] as { type: string }).type).toBe('thinking');
    expect((r.events[1] as { type: string }).type).toBe('text');
    expect((r.events[1] as { payload: { text: string } }).payload.text).toBe('X1X2');
  });

  test('G4: 聚合块带 aggregated 计数', () => {
    const r = aggregateBusEvents([
      delta('thinking', 'a', '2026-11-10T00:00:00.000Z'),
      delta('thinking', 'b', '2026-11-10T00:00:00.001Z'),
    ]);
    const payload = (r.events[0] as { payload: Record<string, unknown> }).payload;
    expect(payload[AGGREGATED_MARKER]).toBe(2);
  });

  test('G5: 时间戳取链的第一条', () => {
    const r = aggregateBusEvents([
      delta('thinking', 'a', '2026-11-10T00:00:00.000Z'),
      delta('thinking', 'b', '2026-11-10T00:00:00.999Z'),
    ]);
    expect((r.events[0] as { timestamp: string }).timestamp).toBe('2026-11-10T00:00:00.000Z');
  });

  test('G6: 纯函数 —— 两次调用互不干扰（无模块级状态）', () => {
    const input = [delta('thinking', 'a', '2026-11-10T00:00:00.000Z')];
    const first = aggregateBusEvents(input);
    const second = aggregateBusEvents(input);
    expect(first.events.length).toBe(second.events.length);
    expect((first.events[0] as { payload: { text: string } }).payload.text).toBe(
      (second.events[0] as { payload: { text: string } }).payload.text,
    );
  });

  test('G7: 空输入 ⇒ 空输出', () => {
    const r = aggregateBusEvents([]);
    expect(r.events.length).toBe(0);
    expect(r.stats.merged).toBe(0);
  });

  test('⭐ 真机量级：30,000 条词级增量 ⇒ 1 条', () => {
    const words = Array.from({ length: 30_000 }, (_, i) =>
      delta('thinking', `w${i}`, '2026-11-10T00:00:00.000Z'),
    );
    const r = aggregateBusEvents(words);
    expect(r.events.length).toBe(1);
    expect(r.stats.merged).toBe(29_999);
    // 文本逐字保留（长度守恒）
    expect((r.events[0] as { payload: { text: string } }).payload.text.length).toBe(
      words.reduce((n, w) => n + (w.payload.text as string).length, 0),
    );
  });
});

describe('bus-event-aggregator · 落库接线（G8 · 源码级 · 剥注释）', () => {
  test('G8: flushSliceToDb 真的调用了聚合器，且在 appendBusEvents 之前', () => {
    const src = readFileSync(join(import.meta.dir, '..', 'ws-bus.ts'), 'utf-8');
    // ⭐ 先剥注释（fix-39 M5 的教训：源码级判据必须先剥注释）
    const stripped = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|\s)\/\/.*$/gm, '$1');
    expect(stripped.length).toBeGreaterThan(2000); // 防空抽
    expect(stripped).toContain('aggregateBusEvents');
    const aggAt = stripped.indexOf('aggregateBusEvents(');
    const appendAt = stripped.indexOf('appendBusEvents(topic,');
    expect(aggAt).toBeGreaterThan(-1);
    expect(appendAt).toBeGreaterThan(-1);
    // ⭐ **必须先聚合再落库**（顺序反了 = 聚合器形同虚设）
    expect(aggAt).toBeLessThan(appendAt);
  });
});
