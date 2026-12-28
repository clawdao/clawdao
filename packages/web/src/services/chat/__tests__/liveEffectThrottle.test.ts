/**
 * `services/chat/__tests__/liveEffectThrottle.test.ts` —— v1.0.34 / plan 120
 *
 * 「实时效果合并节流器」的**行为**守卫。
 *
 * ── 它防的是什么 ────────────────────────────────────────────────────────
 * 真机 2026-11-14 08:08:52 的 `E3-19yvc1v` / React **#185**
 * （"Maximum update depth exceeded" ⇒ 整棵 React 树崩掉 ⇒ **界面冻结**）。
 * 根因：**CEO 实时路径逐 token 写 store**（员工路径早就有节流器，CEO 漏了）。
 *
 * ⇒ 这个量具要证明三件事：
 * ① **写速率有上界**（1000 帧 ⇒ 写次数远小于帧数）；
 * ② **语义等价**（合并后的增量拼接 === 逐帧的最终结果）⇒
 *    「实时视图 = 重载视图」（fix-44）不受影响；
 * ③ **边界顺序不乱**（正文重开 / 思考收尾 必须排在所有增量**之后**）。
 *
 * ⚠️ **防空抽**：第 ① 条必须**真的**会红 ——
 *   把 `intervalMs` 设成 0（即「不节流」）时，写次数必须等于帧数。
 *   否则「上界」这条断言在量具坏掉时也会恒绿。
 */
import { describe, it, expect, vi } from 'vitest';
import { createLiveEffectThrottle } from '../liveEffectThrottle';
import type { LiveEventEffect } from '../liveEventProjection';

function makeClock() {
  let t = 0;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe('liveEffectThrottle（CEO 实时效果的写 store 节流）', () => {
  it('G1 · 1000 帧增量 ⇒ 写次数远小于帧数（写速率上界）', () => {
    const clock = makeClock();
    const seen: LiveEventEffect[] = [];
    const throttle = createLiveEffectThrottle({
      dispatch: (e) => seen.push(e),
      intervalMs: 50,
      now: clock.now,
    });

    for (let i = 0; i < 1000; i++) {
      throttle.push({ kind: 'text_delta', delta: 'a' });
      clock.advance(1); // 1000 帧挤在 1000ms 内（≈ token 速率的极端情形）
    }
    throttle.flush();

    expect(seen.length).toBeLessThan(1000);
    // 1000ms / 50ms = 20 个窗口 ⇒ 上界是 21（首帧立刻发）。
    expect(seen.length).toBeLessThanOrEqual(21);
  });

  it('G2 · ⭐ 防空抽：不节流（intervalMs=0）时写次数 === 帧数', () => {
    const clock = makeClock();
    let writes = 0;
    const throttle = createLiveEffectThrottle({
      dispatch: () => {
        writes += 1;
      },
      intervalMs: 0,
      now: clock.now,
    });
    for (let i = 0; i < 50; i++) {
      throttle.push({ kind: 'text_delta', delta: 'x' });
      clock.advance(1);
    }
    throttle.flush();
    // ⭐ 没有上界就没有「节流」⇒ 这条是 G1 的对照组。
    expect(writes).toBe(50);
  });

  it('G3 · 语义等价：合并后的 delta 拼接 === 逐帧结果', () => {
    const clock = makeClock();
    const seen: LiveEventEffect[] = [];
    const throttle = createLiveEffectThrottle({
      dispatch: (e) => seen.push(e),
      intervalMs: 50,
      now: clock.now,
    });
    const parts = ['顺', '道', '大', '叔', '·', '直', '播'];
    for (const p of parts) {
      throttle.push({ kind: 'text_delta', delta: p });
      clock.advance(1);
    }
    throttle.flush();

    const merged = seen
      .filter((e): e is { kind: 'text_delta'; delta: string } => e.kind === 'text_delta')
      .map((e) => e.delta)
      .join('');
    expect(merged).toBe(parts.join(''));
  });

  it('G4 · 边界效果（正文重开）必须排在**所有**待发增量之后', () => {
    const clock = makeClock();
    const seen: string[] = [];
    const throttle = createLiveEffectThrottle({
      dispatch: (e) => seen.push(e.kind),
      intervalMs: 50,
      now: clock.now,
    });
    throttle.push({ kind: 'text_delta', delta: '前段' });
    clock.advance(1);
    throttle.push({ kind: 'text_reset' }); // 边界
    clock.advance(1);
    throttle.flush();

    expect(seen).toEqual(['text_delta', 'text_reset']);
    // ⭐ 关键：重开**不能**先于增量（否则上一段正文会被吃掉）。
    expect(seen.indexOf('text_delta')).toBeLessThan(seen.indexOf('text_reset'));
  });

  it('G5 · flush() 把尾巴发出去（回合收尾必须调用）', () => {
    const clock = makeClock();
    const seen: LiveEventEffect[] = [];
    const throttle = createLiveEffectThrottle({
      dispatch: (e) => seen.push(e),
      intervalMs: 50,
      now: clock.now,
    });
    throttle.push({ kind: 'text_delta', delta: '尾' }); // 首帧：立刻发
    expect(seen.length).toBe(1);
    throttle.push({ kind: 'text_delta', delta: '巴' }); // 第二帧：进待发
    expect(seen.length).toBe(1);
    throttle.flush();
    expect(seen.length).toBe(2);
    const deltas = seen
      .filter((e): e is { kind: 'text_delta'; delta: string } => e.kind === 'text_delta')
      .map((e) => e.delta)
      .join('');
    expect(deltas).toBe('尾巴');
  });

  it('G6 · dispose() 丢弃待发内容（中止 / 卸载）', () => {
    const clock = makeClock();
    const seen: LiveEventEffect[] = [];
    const throttle = createLiveEffectThrottle({
      dispatch: (e) => seen.push(e),
      intervalMs: 50,
      now: clock.now,
    });
    throttle.push({ kind: 'text_delta', delta: 'x' }); // 首帧：立刻发
    throttle.push({ kind: 'text_delta', delta: 'y' }); // 待发
    throttle.dispose();
    throttle.flush();
    // ⭐ 待发的那条被丢掉 ⇒ 只有首帧落地。
    expect(seen.length).toBe(1);
    const deltas = seen
      .filter((e): e is { kind: 'text_delta'; delta: string } => e.kind === 'text_delta')
      .map((e) => e.delta)
      .join('');
    expect(deltas).toBe('x');
  });

  it('G7 · 中止后不再写 store', () => {
    const clock = makeClock();
    let aborted = false;
    const seen: LiveEventEffect[] = [];
    const throttle = createLiveEffectThrottle({
      dispatch: (e) => seen.push(e),
      intervalMs: 50,
      now: clock.now,
      isAborted: () => aborted,
    });
    throttle.push({ kind: 'text_delta', delta: 'x' }); // 首帧：立刻发
    aborted = true;
    throttle.push({ kind: 'text_delta', delta: 'y' }); // 中止后：忽略
    throttle.flush();
    // ⭐ 中止后**不再**产生新的写。
    expect(seen.length).toBe(1);
  });

  it('G8 · 思考增量与正文增量**互不合并**（两类字段不同）', () => {
    const clock = makeClock();
    const seen: LiveEventEffect[] = [];
    const throttle = createLiveEffectThrottle({
      dispatch: (e) => seen.push(e),
      intervalMs: 50,
      now: clock.now,
    });
    throttle.push({ kind: 'thinking_delta', delta: '想' });
    throttle.push({ kind: 'text_delta', delta: '写' });
    throttle.flush();
    expect(seen.map((e) => e.kind)).toEqual(['thinking_delta', 'text_delta']);
  });

  it('G9 · none 效果被忽略（不产生写）', () => {
    const clock = makeClock();
    let writes = 0;
    const throttle = createLiveEffectThrottle({
      dispatch: () => {
        writes += 1;
      },
      intervalMs: 50,
      now: clock.now,
    });
    throttle.push({ kind: 'none' });
    throttle.flush();
    expect(writes).toBe(0);
  });

  it('G10 · 首帧立刻发（不等满一个窗口 ⇒ 用户看得见字在动）', () => {
    const clock = makeClock();
    const seen: LiveEventEffect[] = [];
    const throttle = createLiveEffectThrottle({
      dispatch: (e) => seen.push(e),
      intervalMs: 50,
      now: clock.now,
    });
    throttle.push({ kind: 'text_delta', delta: '第' });
    expect(seen.length).toBe(1);
  });

  it('G11 · 定时器到点也会自动发（不依赖调用方 flush）', () => {
    vi.useFakeTimers();
    try {
      const seen: LiveEventEffect[] = [];
      const throttle = createLiveEffectThrottle({
        dispatch: (e) => seen.push(e),
        intervalMs: 50,
      });
      throttle.push({ kind: 'text_delta', delta: 'a' });
      expect(seen.length).toBe(1); // 首帧
      throttle.push({ kind: 'text_delta', delta: 'b' });
      vi.advanceTimersByTime(50);
      expect(seen.length).toBe(2);
      throttle.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
