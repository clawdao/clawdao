/**
 * ⭐⭐ onboarding/serviceGate —— **启动闸门**的行为级守卫（v1.0.33 fix-33）。
 *
 * ## 为什么这些断言值得守
 *
 * 闸门的语义是**「等本地服务真的起来，再放行」**。它替换掉的是 fix-29 那块
 * 「正在等待本地服务」错误页（用户实测：启动弹一整页红色报错，体验像应用坏了）。
 *
 * 这些断言用**注入的时钟与 sleep**写成 ⇒ 全是确定性的，不依赖真等。
 *
 * 守卫盯的是三条**曾经出过事**的语义：
 *
 * - G2「starting 时不插手」—— Rust 的 `setup()` 已经在自动启动 sidecar，
 *   渲染层这时再 start 一次就是**抢跑**（两个 start 并发 ⇒ 可能双开子进程）。
 * - G5「unknown 时绝不 start」—— 状态查询失败**不等于**服务没起来，
 *   盲目 start 会把一个**正在跑**的服务杀掉。
 * - G3「失败不放弃」—— 启动失败时闸门必须**继续等 + 重试**，
 *   绝不静默放弃（放弃 = 放行到空界面 = fix-29 那个老 bug）。
 */

import { describe, it, expect } from 'vitest';
import {
  waitForLocalService,
  describeServiceStatus,
  type LocalServiceSnapshot,
  type ServiceGateUpdate,
} from '../serviceGate';

/** 一枚可控的假时钟 + 假 sleep（测试里不真等）。 */
function makeClock() {
  let now = 0;
  const sleeps: number[] = [];
  return {
    now: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      now += ms;
    },
    advance: (ms: number) => {
      now += ms;
    },
    sleeps,
  };
}

describe('onboarding/serviceGate —— 启动闸门（v1.0.33 fix-33）', () => {
  // ── G1 ────────────────────────────────────────────────────────────
  it('G1 ⭐ 服务一开始就是 running ⇒ 立刻放行，且**一次都不调 start**', async () => {
    const clock = makeClock();
    const start = async () => {
      throw new Error('不该被调用');
    };
    const updates: ServiceGateUpdate[] = [];

    const result = await waitForLocalService({
      getStatus: async (): Promise<LocalServiceSnapshot> => ({ status: 'running' }),
      start,
      onUpdate: (u) => updates.push(u),
      sleep: clock.sleep,
      now: clock.now,
    });

    expect(result.ready).toBe(true);
    expect(result.attempts).toBe(1);
    expect(updates.at(-1)?.action).toBe('ready');
  });

  // ── G2 ────────────────────────────────────────────────────────────
  it('G2 ⭐⭐ starting 时**只等、不 start**（别跟 Rust 的自动启动抢跑）', async () => {
    const clock = makeClock();
    let startCalls = 0;
    let polls = 0;

    const result = await waitForLocalService({
      getStatus: async () => {
        polls += 1;
        // 前两轮 starting，第三轮 running
        return polls <= 2 ? { status: 'starting' } : { status: 'running' };
      },
      start: async () => {
        startCalls += 1;
        return { success: true };
      },
      // 宽限期给 0 ⇒ 「只要不是 starting 就可能 start」⇒ 于是这条断言
      // 真正盯的是 **starting 本身**会不会触发 start。
      startGraceMs: 0,
      sleep: clock.sleep,
      now: clock.now,
    });

    expect(result.ready).toBe(true);
    expect(startCalls).toBe(0);
    expect(polls).toBe(3);
  });

  // ── G3 ────────────────────────────────────────────────────────────
  it('G3 ⭐⭐ stopped 且过了宽限期 ⇒ 主动拉起一次；拉起失败也**继续等**', async () => {
    const clock = makeClock();
    let startCalls = 0;
    let polls = 0;

    const result = await waitForLocalService({
      getStatus: async () => {
        polls += 1;
        return polls <= 3 ? { status: 'stopped' } : { status: 'running' };
      },
      start: async () => {
        startCalls += 1;
        return { success: false, error: 'port 5291 held by another process' };
      },
      startGraceMs: 0,
      maxStartAttempts: 2,
      sleep: clock.sleep,
      now: clock.now,
    });

    expect(result.ready).toBe(true);
    // 拉起失败也不放弃 ⇒ 继续轮询 ⇒ 最终 running
    expect(startCalls).toBeGreaterThanOrEqual(1);
    expect(result.error).toContain('port 5291');
  });

  // ── G4 ────────────────────────────────────────────────────────────
  it('G4 ⭐⭐ 宽限期内**不**主动 start（Rust 正在起，别抢）', async () => {
    const clock = makeClock();
    let startCalls = 0;
    let polls = 0;

    await waitForLocalService({
      getStatus: async () => {
        polls += 1;
        return polls === 1 ? { status: 'stopped' } : { status: 'running' };
      },
      start: async () => {
        startCalls += 1;
        return { success: true };
      },
      // 宽限期 60s，而假时钟只走了 pollMs(1ms) ⇒ 永远到不了宽限期
      startGraceMs: 60_000,
      pollMs: 1,
      sleep: clock.sleep,
      now: clock.now,
    });

    expect(startCalls).toBe(0);
  });

  // ── G5 ────────────────────────────────────────────────────────────
  it('G5 ⭐⭐⭐ 状态查询失败（unknown）⇒ **绝不** start（不许杀掉在跑的服务）', async () => {
    const clock = makeClock();
    let startCalls = 0;
    let polls = 0;

    const result = await waitForLocalService({
      getStatus: async () => {
        polls += 1;
        if (polls === 1) throw new Error('IPC 通道暂时不可用');
        return { status: 'running' };
      },
      start: async () => {
        startCalls += 1;
        return { success: true };
      },
      startGraceMs: 0,
      maxStartAttempts: 5,
      sleep: clock.sleep,
      now: clock.now,
    });

    expect(result.ready).toBe(true);
    expect(startCalls).toBe(0);
  });

  // ── G6 ────────────────────────────────────────────────────────────
  it('G6 ⭐ 取消 ⇒ 提前返回 ready:false（组件卸载时不许继续轮询）', async () => {
    const clock = makeClock();
    let cancelled = false;

    const result = await waitForLocalService({
      getStatus: async () => ({ status: 'starting' }),
      start: async () => ({ success: true }),
      sleep: async () => {
        cancelled = true;
        await clock.sleep(1);
      },
      isCancelled: () => cancelled,
      now: clock.now,
    });

    expect(result.ready).toBe(false);
  });

  // ── G7 ────────────────────────────────────────────────────────────
  it('G7 ⭐ 主动拉起**最多 N 次**（别无限重来）', async () => {
    const clock = makeClock();
    let startCalls = 0;

    await waitForLocalService({
      getStatus: async () => ({ status: 'stopped', error: '一直起不来' }),
      start: async () => {
        startCalls += 1;
        return { success: false, error: '还是不行' };
      },
      startGraceMs: 0,
      maxStartAttempts: 2,
      pollMs: 1,
      sleep: clock.sleep,
      now: clock.now,
      isCancelled: (() => {
        // 第 6 轮之后取消（够跑满 maxStartAttempts 又有余量）
        let n = 0;
        return () => {
          n += 1;
          return n > 6;
        };
      })(),
    });

    expect(startCalls).toBe(2);
  });

  // ── G8 ────────────────────────────────────────────────────────────
  it('G8 ⭐ 文案：error 状态必须带上**真因**（用户要看到「为什么还没好」）', () => {
    expect(describeServiceStatus('running')).toBe('本地服务已就绪');
    expect(describeServiceStatus('starting')).toContain('启动');
    expect(describeServiceStatus('error', 'port 5291 被占用')).toContain('port 5291 被占用');
    expect(describeServiceStatus('unknown')).toContain('检测');
  });
});
