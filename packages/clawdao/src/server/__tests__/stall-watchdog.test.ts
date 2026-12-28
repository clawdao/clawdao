/**
 * stall-watchdog.test.ts — v1.0.33 / plan 074 W4（停滞看门狗）
 *
 * 覆盖：
 *   1. 阈值内**不**告警
 *   2. 超阈值 ⇒ 告警（带已等待秒数 + 告警次数）
 *   3. ⭐ **只告警、绝不 abort**（模块里根本没有 abort 入口 —— 断言 API 面）
 *   4. ⭐ 有输出 ⇒ 重置计时
 *   5. 告警后要等 `reAlertEveryMs` 才重复告警（不刷屏）
 *   6. 回合结束 ⇒ 忘掉会话（不泄漏、不沿用旧计时）
 *   7. 阈值可从环境变量读；`0` ⇒ 关闭
 */
import { describe, test, expect } from 'bun:test';
import {
  StallWatchdog,
  readStallThresholdFromEnv,
  DEFAULT_STALL_THRESHOLD_MS,
} from '../stall-watchdog';

const T = 1000; // 假装 1 秒 = 1000ms，方便算

describe('StallWatchdog — 判定', () => {
  test('阈值内不告警', () => {
    const w = new StallWatchdog({ thresholdMs: 3 * T });
    w.beginTurn('s1', 0);
    expect(w.isStalled('s1', 2 * T)).toBe(false);
    expect(w.collectDueAlerts(2 * T)).toEqual([]);
  });

  test('超阈值 ⇒ 告警，且带上已等待时长与次数', () => {
    const w = new StallWatchdog({ thresholdMs: 3 * T });
    w.beginTurn('s1', 0);
    const alerts = w.collectDueAlerts(5 * T);
    expect(alerts.length).toBe(1);
    expect(alerts[0]!.sessionKey).toBe('s1');
    expect(alerts[0]!.waitedMs).toBe(5 * T);
    expect(alerts[0]!.turnElapsedMs).toBe(5 * T);
    expect(alerts[0]!.alertCount).toBe(1);
  });

  test('⭐ 有输出 ⇒ 重置计时（不再算停滞）', () => {
    const w = new StallWatchdog({ thresholdMs: 3 * T });
    w.beginTurn('s1', 0);
    w.noteOutput('s1', 2 * T); // 2 秒时有输出
    // 2+2 = 4 秒时距上次输出 2 秒 ⇒ 没到阈值
    expect(w.isStalled('s1', 4 * T)).toBe(false);
    expect(w.collectDueAlerts(4 * T)).toEqual([]);
    // 再过 3 秒 ⇒ 距上次输出 3 秒 ⇒ 停滞
    expect(w.isStalled('s1', 5 * T)).toBe(true);
  });

  test('告警后要等 reAlertEveryMs 才重复告警（不刷屏）', () => {
    const w = new StallWatchdog({ thresholdMs: 3 * T, reAlertEveryMs: 10 * T });
    w.beginTurn('s1', 0);
    expect(w.collectDueAlerts(4 * T).length).toBe(1);
    // 同一周期内再查 ⇒ 不再告警
    expect(w.collectDueAlerts(5 * T).length).toBe(0);
    expect(w.collectDueAlerts(13 * T).length).toBe(0);
    // 超过 reAlert 间隔 ⇒ 再告警一次，次数 +1
    const again = w.collectDueAlerts(14 * T);
    expect(again.length).toBe(1);
    expect(again[0]!.alertCount).toBe(2);
  });

  test('输出恢复后告警计数归零（下次停滞是「第一次」）', () => {
    const w = new StallWatchdog({ thresholdMs: 3 * T, reAlertEveryMs: 3 * T });
    w.beginTurn('s1', 0);
    w.collectDueAlerts(4 * T);
    w.noteOutput('s1', 4 * T);
    const next = w.collectDueAlerts(8 * T);
    expect(next.length).toBe(1);
    expect(next[0]!.alertCount).toBe(1);
  });

  test('回合结束 ⇒ 忘掉会话（不再告警、不泄漏）', () => {
    const w = new StallWatchdog({ thresholdMs: 3 * T });
    w.beginTurn('s1', 0);
    w.endTurn('s1');
    expect(w.isTracking('s1')).toBe(false);
    expect(w.isStalled('s1', 10 * T)).toBe(false);
    expect(w.collectDueAlerts(10 * T)).toEqual([]);
  });

  test('多个会话互不干扰', () => {
    const w = new StallWatchdog({ thresholdMs: 3 * T });
    w.beginTurn('a', 0);
    w.beginTurn('b', 0);
    w.noteOutput('a', 2 * T);
    const alerts = w.collectDueAlerts(4 * T);
    expect(alerts.length).toBe(1);
    expect(alerts[0]!.sessionKey).toBe('b');
  });

  test('未跟踪的会话 noteOutput 不报错', () => {
    const w = new StallWatchdog();
    expect(() => w.noteOutput('ghost', 0)).not.toThrow();
  });
});

describe('⭐ 只告警、绝不 abort', () => {
  test('看门狗的公开 API 里没有任何 abort / cancel 入口', () => {
    const w = new StallWatchdog() as unknown as Record<string, unknown>;
    const names = Object.getOwnPropertyNames(Object.getPrototypeOf(w));
    for (const n of names) {
      expect(n.toLowerCase()).not.toContain('abort');
      expect(n.toLowerCase()).not.toContain('cancel');
    }
  });
});

describe('readStallThresholdFromEnv', () => {
  test('默认 3 分钟', () => {
    expect(readStallThresholdFromEnv({})).toBe(DEFAULT_STALL_THRESHOLD_MS);
    expect(DEFAULT_STALL_THRESHOLD_MS).toBe(180_000);
  });

  test('可被环境变量覆盖', () => {
    expect(readStallThresholdFromEnv({ CLAWDAO_STALL_THRESHOLD_MS: '5000' })).toBe(5000);
  });

  test('0 ⇒ 关闭看门狗', () => {
    expect(readStallThresholdFromEnv({ CLAWDAO_STALL_THRESHOLD_MS: '0' })).toBe(0);
  });

  test('非法值 ⇒ 回落到默认', () => {
    expect(readStallThresholdFromEnv({ CLAWDAO_STALL_THRESHOLD_MS: 'abc' })).toBe(
      DEFAULT_STALL_THRESHOLD_MS,
    );
  });
});
