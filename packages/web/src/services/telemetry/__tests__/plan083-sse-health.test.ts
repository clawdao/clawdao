/**
 * `plan083-sse-health.test.ts` —— v1.0.34 / plan 083 · E8 判据守卫。
 *
 * ⭐ E8 的判据（「关闭 > 30s」/「10 分钟内重连 ≥ 5 次」）是**纯状态机**
 *   ⇒ 守卫必须**直接测判据本身**，而不是「等真机断流」（那要等 30s+）。
 *
 * ⭐⭐ **阈值用字面量**（30_000 / 5 / 600_000），**不引用**被测模块导出的常量 ——
 *   否则「把常量改大」这种变异**抓不住**（测试跟着常量走 ⇒ 恒绿）。
 *   这里的字面量逐字对齐 plan 083 §2 W1 的 E8 行。
 *
 * 守卫编号 E8-1 ~ E8-5，对应 ABAB 脚本里的 M6 ~ M7。
 */
import { describe, expect, it } from 'vitest';

import {
  createSseHealthState,
  evaluateSseHealth,
  isNewSseOutage,
  markSseOutageReported,
  recordSseError,
  recordSseOpen,
} from '../sseHealth';

/** plan 083 §2 W1 · E8 的三个数字（字面量 ⇒ 改实现会被抓住）。 */
const CLOSED_BROKEN_MS = 30_000;
const RECONNECT_WINDOW_MS = 10 * 60 * 1000;
const RECONNECT_THRESHOLD = 5;

const T0 = 1_700_000_000_000;

describe('plan 083 · E8 事件流断流判据', () => {
  it('E8-1a 关闭未满 30s 不算断流', () => {
    const state = recordSseError(createSseHealthState(), T0, true);
    const verdict = evaluateSseHealth(state, T0 + CLOSED_BROKEN_MS - 1);
    expect(verdict.broken).toBe(false);
    expect(verdict.reason).toBeUndefined();
  });

  it('E8-1b 关闭超过 30s 判定为断流', () => {
    const state = recordSseError(createSseHealthState(), T0, true);
    const verdict = evaluateSseHealth(state, T0 + CLOSED_BROKEN_MS + 1);
    expect(verdict.broken).toBe(true);
    expect(verdict.reason).toBe('closed-too-long');
    expect(verdict.closedForMs).toBeGreaterThan(CLOSED_BROKEN_MS);
  });

  it('E8-2a 窗口内重连 4 次不算断流', () => {
    let state = createSseHealthState();
    for (let i = 0; i < RECONNECT_THRESHOLD - 1; i += 1) {
      state = recordSseError(state, T0 + i * 1000, false);
    }
    expect(evaluateSseHealth(state, T0 + 10_000).broken).toBe(false);
  });

  it('E8-2b 窗口内重连 5 次判定为断流', () => {
    let state = createSseHealthState();
    for (let i = 0; i < RECONNECT_THRESHOLD; i += 1) {
      state = recordSseError(state, T0 + i * 1000, false);
    }
    const verdict = evaluateSseHealth(state, T0 + 10_000);
    expect(verdict.broken).toBe(true);
    expect(verdict.reason).toBe('too-many-reconnects');
    expect(verdict.reconnectsInWindow).toBe(RECONNECT_THRESHOLD);
  });

  it('E8-3 重连计数的滚动窗口会过期', () => {
    let state = createSseHealthState();
    // 5 次重连，但都发生在窗口**之外**
    for (let i = 0; i < RECONNECT_THRESHOLD; i += 1) {
      state = recordSseError(state, T0 - RECONNECT_WINDOW_MS - 1000 + i * 1000, false);
    }
    expect(evaluateSseHealth(state, T0).broken).toBe(false);
  });

  it('E8-4 边沿触发：一次断流只报一次', () => {
    const state = recordSseError(createSseHealthState(), T0, true);
    const now = T0 + CLOSED_BROKEN_MS + 1;
    expect(isNewSseOutage(state, now).broken).toBe(true);
    const reported = markSseOutageReported(state, now);
    // 再评估一次 ⇒ 不是「新」断流
    expect(isNewSseOutage(reported, now).broken).toBe(false);
    expect(evaluateSseHealth(reported, now).broken).toBe(true);
  });

  it('E8-5 恢复（onopen）后复位 ⇒ 再断流还会再报', () => {
    let state = recordSseError(createSseHealthState(), T0, true);
    const now = T0 + CLOSED_BROKEN_MS + 1;
    state = markSseOutageReported(state, now);
    state = recordSseOpen(state);
    expect(state.closedAt).toBeNull();
    expect(state.lastBroken).toBe(false);
    // 又断了一次
    const again = recordSseError(state, now + 1000, true);
    expect(isNewSseOutage(again, now + 1000 + CLOSED_BROKEN_MS + 1).broken).toBe(true);
  });
});
