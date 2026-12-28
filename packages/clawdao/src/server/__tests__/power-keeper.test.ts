/**
 * power-keeper / stall-watchdog 休眠相关测试（v1.0.39 / plan 189）。
 *
 * 背景（真机 2026-12-13）：机器休眠把一个约 6 分钟的任务拖成 5 小时 45 分，
 * 且「回合卡死」告警连报 3 次。本文件守两件事：
 *   1. 有回合在跑且用户开启设置时，才持有「阻止休眠」；全部结束立即释放。
 *   2. 停滞判定把「机器睡着的时间」扣掉，不产生误报。
 */
import { describe, expect, test } from 'bun:test';

import {
  KeepAwakeHolder,
  resolveKeepAwakeCommand,
  resolveKeepAwakeFromEnv,
  WINDOWS_KEEP_AWAKE_SCRIPT,
} from '../power-keeper';
import { StallWatchdog } from '../stall-watchdog';

function fakeLauncher() {
  const state = { launched: [] as Array<{ command: string; args: string[] }>, killed: 0, alive: 0 };
  const launch = (command: string, args: string[]) => {
    state.launched.push({ command, args });
    state.alive += 1;
    return {
      kill: () => {
        state.killed += 1;
        state.alive -= 1;
      },
      onExit: () => {},
    };
  };
  return { state, launch };
}

describe('resolveKeepAwakeFromEnv —— 默认关闭', () => {
  test('未设置 / 其它取值 ⇒ false', () => {
    expect(resolveKeepAwakeFromEnv({})).toBe(false);
    expect(resolveKeepAwakeFromEnv({ CLAWDAO_KEEP_AWAKE: '0' })).toBe(false);
  });
  test('1 / true / yes ⇒ true', () => {
    expect(resolveKeepAwakeFromEnv({ CLAWDAO_KEEP_AWAKE: '1' })).toBe(true);
    expect(resolveKeepAwakeFromEnv({ CLAWDAO_KEEP_AWAKE: 'TRUE' })).toBe(true);
  });
});

describe('resolveKeepAwakeCommand —— 平台命令', () => {
  test('macOS 用系统自带的 caffeinate，只阻止空闲休眠', () => {
    expect(resolveKeepAwakeCommand('darwin')).toEqual({ command: 'caffeinate', args: ['-i', '-s'] });
  });
  test('Windows 必须带脚本路径', () => {
    expect(resolveKeepAwakeCommand('win32', 'C:\\tmp\\k.ps1')?.args).toContain('C:\\tmp\\k.ps1');
    expect(WINDOWS_KEEP_AWAKE_SCRIPT).toContain('SetThreadExecutionState');
  });
  test('未知平台 ⇒ null', () => {
    expect(resolveKeepAwakeCommand('freebsd')).toBeNull();
  });
});

describe('KeepAwakeHolder —— 按回合引用计数', () => {
  test('默认关闭：有回合在跑也不启动', () => {
    const { state, launch } = fakeLauncher();
    const holder = new KeepAwakeHolder(false, { launch, platform: 'darwin' });
    holder.beginTurn('a');
    expect(holder.isHolding()).toBe(false);
    expect(state.launched.length).toBe(0);
  });

  test('开启后：第一个回合开始即持有，最后一个结束即释放', () => {
    const { state, launch } = fakeLauncher();
    const holder = new KeepAwakeHolder(true, { launch, platform: 'darwin' });
    holder.beginTurn('a');
    holder.beginTurn('b');
    expect(holder.isHolding()).toBe(true);
    expect(state.launched.length).toBe(1); // 多个回合共用同一个子进程
    holder.endTurn('a');
    expect(holder.isHolding()).toBe(true);
    holder.endTurn('b');
    expect(holder.isHolding()).toBe(false);
    expect(state.killed).toBe(1);
  });

  test('运行中关掉开关 ⇒ 立即释放；再打开且仍有回合 ⇒ 重新持有', () => {
    const { state, launch } = fakeLauncher();
    const holder = new KeepAwakeHolder(true, { launch, platform: 'darwin' });
    holder.beginTurn('a');
    holder.setEnabled(false);
    expect(holder.isHolding()).toBe(false);
    expect(state.killed).toBe(1);
    holder.setEnabled(true);
    expect(holder.isHolding()).toBe(true);
    expect(state.launched.length).toBe(2);
  });

  test('平台没有可用手段 ⇒ 不启动、不抛错', () => {
    const { state, launch } = fakeLauncher();
    const holder = new KeepAwakeHolder(true, { launch, platform: 'irix' });
    holder.beginTurn('a');
    expect(holder.isHolding()).toBe(false);
    expect(state.launched.length).toBe(0);
  });

  test('启动失败 ⇒ 降级为不阻止（回合不受影响）', () => {
    const logs: string[] = [];
    const holder = new KeepAwakeHolder(true, {
      launch: () => {
        throw new Error('ENOENT');
      },
      platform: 'darwin',
      log: (_lvl, msg) => logs.push(msg),
    });
    holder.beginTurn('a');
    expect(holder.isHolding()).toBe(false);
    expect(logs.some((l) => l.includes('启动 caffeinate 失败'))).toBe(true);
  });
});

describe('StallWatchdog —— 系统休眠不算「停滞」', () => {
  const THRESHOLD = 180_000;

  test('机器睡了一觉醒来 ⇒ 不补发误报，且休眠时长不计入等待', () => {
    const suspends: number[] = [];
    const wd = new StallWatchdog({ thresholdMs: THRESHOLD, onSuspend: (s) => suspends.push(s.jumpMs) });
    wd.beginTurn('task', 0);
    let prev = 10_000;
    expect(wd.collectDueAlerts(20_000, prev)).toEqual([]);
    prev = 20_000;
    // 机器睡了 17 分钟：下一次检查直接跳到 1,040,000。
    const alerts = wd.collectDueAlerts(1_040_000, prev);
    expect(alerts).toEqual([]); // 扣掉休眠后只等了 20 秒
    expect(suspends).toEqual([1_020_000]);
    // 醒来后按正常节拍（每 50 秒）继续检查：等满阈值才告警，且等待 / 回合时长
    // 都不含休眠的那 17 分钟。
    expect(wd.collectDueAlerts(1_090_000, 1_040_000)).toEqual([]);
    expect(wd.collectDueAlerts(1_140_000, 1_090_000)).toEqual([]);
    const [alert] = wd.collectDueAlerts(1_200_000, 1_190_000);
    expect(alert.waitedMs).toBe(THRESHOLD);
    expect(alert.turnElapsedMs).toBe(THRESHOLD);
    expect(alert.suspendedMs).toBe(1_020_000);
  });

  test('不传上一次检查时刻 ⇒ 行为与之前完全一致', () => {
    const wd = new StallWatchdog({ thresholdMs: THRESHOLD });
    wd.beginTurn('task', 0);
    expect(wd.collectDueAlerts(1_000_000)[0]?.waitedMs).toBe(1_000_000);
  });

  test('开关量级的时间抖动（远小于休眠阈值）不触发休眠判定', () => {
    const suspends: number[] = [];
    const wd = new StallWatchdog({ thresholdMs: THRESHOLD, onSuspend: (s) => suspends.push(s.jumpMs) });
    wd.beginTurn('task', 0);
    wd.collectDueAlerts(100_000, 0);
    expect(suspends).toEqual([]);
  });
});
