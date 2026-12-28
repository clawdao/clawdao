/**
 * `services/__tests__/agent-events-mirror.test.ts`
 * —— v1.0.34 / plan 091：SSE → Redux 镜像**写合并器**的契约。
 *
 * ## 为什么这组测试是「量具」而不是「描述」
 *
 * 它守的是 2026-11-05 生产崩溃（`E3-19yvc1v` / React #185）的**根因**：
 * 「SSE 每个 token 一帧 ⇒ 逐帧 dispatch ⇒ store 写速率 == token 速率
 *   ⇒ React 追不上 ⇒ nestedUpdateCount 只增不减 ⇒ 51 次 ⇒ #185」。
 *
 * ⇒ 守的不变量是**写速率有上界**，不是「某个函数返回了什么」。
 *   任何「逐帧直发」的改法都会让 G2/G6 转红（见 plan 091 的 ABAB 变异记录）。
 *
 * ⭐ 全程**假时钟**：合并窗口是时间相关的，用真定时器就会变成
 *   「恰好跨过窗口边界」的概率性断言（AGENTS.md 明令禁止）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createMirrorWriter,
  MIRROR_MERGE_WINDOW_MS,
  type MirrorRecord,
} from '../agent-events-mirror';

/** ⭐ 假时钟：自己管定时器，推进时才真正触发。 */
function createFakeClock() {
  let now = 0;
  let nextId = 1;
  let timers: Array<{ id: number; at: number; fn: () => void }> = [];
  const setTimeoutFn = (fn: () => void, ms: number) => {
    const id = nextId++;
    timers.push({ id, at: now + ms, fn });
    return id;
  };
  const clearTimeoutFn = (handle: unknown) => {
    timers = timers.filter((t) => t.id !== handle);
  };
  const advance = (ms: number) => {
    now += ms;
    const due = timers.filter((t) => t.at <= now).sort((a, b) => a.at - b.at);
    for (const t of due) {
      timers = timers.filter((x) => x.id !== t.id);
      t.fn();
    }
  };
  return { setTimeoutFn, clearTimeoutFn, advance };
}

describe('agent-events 镜像写合并器（plan 091 · #185 根因）', () => {
  let written: MirrorRecord[];
  let clock: ReturnType<typeof createFakeClock>;

  beforeEach(() => {
    written = [];
    clock = createFakeClock();
  });

  const makeWriter = (mergeWindowMs = MIRROR_MERGE_WINDOW_MS) =>
    createMirrorWriter({
      dispatch: (r) => written.push(r),
      mergeWindowMs,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
    });

  it('G1 —— 不可展示类型（token 增量帧）**一个都不进 store**', () => {
    const w = makeWriter();
    // 模拟一次 CEO 回合的 token 增量（sidecar 每个 delta 一帧）
    for (let i = 0; i < 1000; i += 1) {
      w.record({ topic: 't1', type: 'other', seq: i });
    }
    clock.advance(10_000);
    expect(written).toHaveLength(0);
    expect(w.stats().skipped).toBe(1000);
    expect(w.stats().writes).toBe(0);
  });

  it('G2 —— 同一窗口内的 N 条 thinking 只写 1 次，且写的是**最新**那条', () => {
    const w = makeWriter(100);
    for (let i = 0; i < 500; i += 1) {
      w.record({ topic: 't1', type: 'thinking', seq: i });
    }
    // 窗口还没到 ⇒ 还没写
    expect(written).toHaveLength(0);
    clock.advance(100);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ topic: 't1', type: 'thinking', seq: 499 });
  });

  it('G3 —— 终态（complete / error）**立即写**，不等窗口', () => {
    const w = makeWriter(100);
    w.record({ topic: 't1', type: 'complete', seq: 7 });
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ type: 'complete', seq: 7 });
    // 窗口到期也不该再写第二条
    clock.advance(1000);
    expect(written).toHaveLength(1);
  });

  it('G4 —— 多 topic 互不吞：每个 topic 各写自己那条', () => {
    const w = makeWriter(100);
    w.record({ topic: 'a', type: 'thinking', seq: 1 });
    w.record({ topic: 'b', type: 'thinking', seq: 2 });
    clock.advance(100);
    expect(written.map((r) => r.topic).sort()).toEqual(['a', 'b']);
  });

  it('G5 —— drop 之后不再写回（配合 slice 的 forget，避免复活已忘掉的条目）', () => {
    const w = makeWriter(100);
    w.record({ topic: 't1', type: 'thinking', seq: 1 });
    w.drop('t1');
    clock.advance(1000);
    expect(written).toHaveLength(0);
  });

  it('G6 —— ⭐写速率有上界：1000 帧 ⇒ 写次数 = 窗口数，而不是 1000', () => {
    const w = makeWriter(100);
    // 10 秒内来了 1000 帧（真实场景：token 速率）
    for (let i = 0; i < 1000; i += 1) {
      w.record({ topic: 't1', type: 'thinking', seq: i });
      if (i % 100 === 99) clock.advance(100); // 每 100 帧过 100ms ⇒ 共 10 个窗口
    }
    clock.advance(100);
    // 关键断言：**不是** 1000 次。React 追得上 ⇒ nestedUpdateCount 会归零
    // ⇒ #185 不可能由这条路径产生。
    expect(written.length).toBeLessThanOrEqual(11);
    expect(written.length).toBeGreaterThan(0);
  });

  it('G7 —— flush() 立即写掉所有缓冲（退出前 / 测试收尾）', () => {
    const w = makeWriter(100);
    w.record({ topic: 't1', type: 'thinking', seq: 3 });
    expect(written).toHaveLength(0);
    w.flush();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ topic: 't1', seq: 3 });
  });
});
