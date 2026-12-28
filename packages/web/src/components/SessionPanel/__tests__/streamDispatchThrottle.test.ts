/**
 * plan 065 W3.5 — 逐字渲染 dispatch 节流。
 *
 * 钉三件事：
 *   1. ⭐ **突发千次增量只发少数几次** —— 这就是它存在的理由；
 *   2. ⭐ **收尾 flush 一定发出最后那截** —— 流结束之后没有别的终态更新，
 *      漏掉就等于丢尾巴（而丢尾巴是静默的：UI 停在一半，没有报错）；
 *   3. 中止后不 dispatch；且**累积文本始终精确**（节流的只是 dispatch）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createStreamDispatchThrottle } from '../streamDispatchThrottle';

const INTERVAL = 50;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** 建一个受控的节流器，并记录每一次发出去的文本。 */
function setup(intervalMs = INTERVAL) {
  let text = '';
  let aborted = false;
  const sent: string[] = [];
  const t = createStreamDispatchThrottle({
    intervalMs,
    getText: () => text,
    isAborted: () => aborted,
    dispatch: (s) => sent.push(s),
  });
  return {
    t,
    sent,
    append: (c: string) => {
      text += c;
      t.push();
    },
    abort: () => {
      aborted = true;
    },
  };
}

describe('streamDispatchThrottle', () => {
  it('⭐ 真正的突发（同瞬间 1000 个增量）只发 1 次', () => {
    const { t, append, sent } = setup();

    // 1000 个增量在**同一瞬间**到达（时钟不动）。
    // 这是节流最该赢的场景：第一个字立刻发出去，后续全部合并。
    for (let i = 0; i < 1000; i += 1) append('字');
    t.flush();

    expect(t.dispatchCount).toBe(2); // 首帧 + flush
    expect(sent[sent.length - 1]).toHaveLength(1000);
  });

  it('⭐ 稳态流：dispatch 次数由**时间**决定，不由增量条数决定', () => {
    const { t, append } = setup();
    const DELTAS = 1000;
    const EVERY_MS = 10;   // 每 10ms 来一个增量
    const TOTAL_MS = DELTAS * EVERY_MS; // 共 10 秒

    for (let i = 0; i < DELTAS; i += 1) {
      vi.advanceTimersByTime(EVERY_MS);
      append('字');
    }
    t.flush();

    // 上界：总时长 / 间隔（= 20fps），允许 ±2 的首尾余量。
    // ⚠️ 我第一版这里写的是 "< 30" —— 那是**错的预期**：
    // 10 秒 / 50ms 间隔本来就该发 200 次。**20fps 打字效果就该是 200 次。**
    const expected = TOTAL_MS / INTERVAL;
    expect(t.dispatchCount).toBeLessThanOrEqual(Math.ceil(expected) + 2);
    // 关键性质：远少于「每个增量一次」的 1000 次。
    expect(t.dispatchCount).toBeLessThan(DELTAS / 4);
  });

  it('⭐ flush 一定发出最后一截（流结束没有别的终态更新）', () => {
    const { t, append, sent } = setup();

    append('前半');
    t.flush();
    append('后半'); // 落在节流窗口内，尚未发出
    expect(sent).toEqual(['前半']);

    t.flush();
    expect(sent[sent.length - 1]).toBe('前半后半');
  });

  it('没有待发内容时 flush 不会空刷（否则计数虚高、指标失真）', () => {
    const { t, append, sent } = setup();

    append('a');
    t.flush();
    const after = t.dispatchCount;
    t.flush();
    t.flush();

    expect(t.dispatchCount).toBe(after);
    expect(sent).toEqual(['a']);
  });

  it('首帧立刻发（不能让用户等满一个 interval 才看到第一个字）', () => {
    const { t, sent, append } = setup();

    append('你');

    expect(sent).toEqual(['你']);
    expect(t.dispatchCount).toBe(1);
  });

  it('⭐ 每次 dispatch 带的是**当时**的完整文本（累积保持精确）', () => {
    const { t, sent, append } = setup();

    append('a'); t.flush();
    append('b'); t.flush();
    append('c'); t.flush();

    expect(sent).toEqual(['a', 'ab', 'abc']);
  });

  it('中止后不再 dispatch', () => {
    const { t, sent, append, abort } = setup();

    append('一');
    abort();
    append('二');
    t.flush();
    vi.advanceTimersByTime(200);

    expect(sent).toEqual(['一']);
    expect(t.dispatchCount).toBe(1);
  });

  it('dispose 丢掉待发内容，且不再补发', () => {
    const { t, sent, append } = setup();

    append('一'); // 首帧立刻发出
    append('二'); // 落在窗口内，待发
    t.dispose();
    vi.advanceTimersByTime(500);
    t.flush();

    expect(sent).toEqual(['一']);
  });

  it('窗口到期后自动补发（不依赖调用方再 push）', () => {
    const { sent, append } = setup();

    append('一');   // 首帧，立即发
    append('二');   // 窗口内，定时器已挂
    expect(sent).toEqual(['一']);

    vi.advanceTimersByTime(INTERVAL);

    expect(sent[sent.length - 1]).toBe('一二');
  });
});
