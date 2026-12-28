/**
 * `process-group.ts` 的守卫 —— 进程组原语的**唯一实现**（§10）。
 *
 * 钉的是「detached 子进程不随父死 ⇒ 必须整组 kill」这条语义，
 * 以及 Windows 分支存在（`taskkill /T /F`）—— 旧的两份实现里只有一份有它。
 */

import { describe, expect, test } from 'bun:test';
import { spawn } from 'child_process';

import { isProcessAlive, killProcessGroup, waitProcessGone } from '../process-group';

/** 起一个 detached 的 `sleep`（进程组组长），返回 pid。 */
function spawnDetachedSleep(): number {
  const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
  child.unref();
  return child.pid ?? -1;
}

describe('isProcessAlive', () => {
  test('自己活着；非法 / 不存在的 pid ⇒ false', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(0)).toBe(false);
    expect(isProcessAlive(-1)).toBe(false);
    expect(isProcessAlive(Number.NaN)).toBe(false);
    expect(isProcessAlive(2 ** 30)).toBe(false);
  });
});

describe('killProcessGroup / waitProcessGone', () => {
  test('⭐ detached 子进程：整组 kill 后真的死掉', async () => {
    const pid = spawnDetachedSleep();
    expect(pid).toBeGreaterThan(0);
    expect(isProcessAlive(pid)).toBe(true);

    killProcessGroup(pid);
    expect(await waitProcessGone(pid, 3000)).toBe(true);
    expect(isProcessAlive(pid)).toBe(false);
  }, 10000);

  test('已经死了的 pid ⇒ kill 不抛、wait 立刻 true（幂等）', async () => {
    killProcessGroup(2 ** 30);
    expect(await waitProcessGone(2 ** 30, 200)).toBe(true);
  });

  test('非法 pid ⇒ 不抛', () => {
    expect(() => killProcessGroup(0)).not.toThrow();
    expect(() => killProcessGroup(-1)).not.toThrow();
    expect(() => killProcessGroup(Number.NaN)).not.toThrow();
  });
});
