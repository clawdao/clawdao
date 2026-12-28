/**
 * 沙箱 exec 的 **TTY 兼容性**守卫（plan 076 R12）。
 *
 * ⭐⭐⭐ R12 原文：「`docker exec` 的 TTY 兼容性 —— PTY 需要伪终端分配；
 *   `docker exec -it` 与 Node `child_process` 的配合**未验证**」。
 * ⇒ 本文件就是那个验证（2026-10-22 实测 docker 得出结论）。
 *
 * ## 实测结论（`debian:bookworm-slim` 容器 + Node `spawnSync`，stdin = 管道）
 *
 * | `docker exec` 的 flag | stdin 形态 | 实测结果 |
 * |---|---|---|
 * | `-t`                  | 管道 | ✅ **成功**（docker 自己分配 pts；**不要求**调用方有真 TTY）|
 * | `-i`                  | 管道 | ❌ `not a tty`（命令本身要 TTY 时）|
 * | `-t -i`               | 管道 | ❌ **`the input device is not a TTY`** |
 *
 * ⇒ 两条结论：
 * ① **`-t` 与 `-i` 互斥** ⇒ 同时给必炸（且报错与上下文无关 ⇒ 极难定位）。
 * ② `-t` 单独用**可以**配管道 stdin ⇒ 但**交互式**命令要的是**真 TTY**
 *    ⇒ 那就必须 `stdio: 'inherit'`（`input` 与 `inherit` 互斥）。
 *
 * ⭐ 原代码是「有 stdin 就 `-i`」+「要 tty 就 `-t`」⇒ **同时要 stdin 和 TTY 时必炸**。
 */

import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';

import {
  buildDockerExecArgv,
  DEFAULT_SANDBOX_CONFIG,
  type SandboxConfig,
} from '../sandbox/config';

const cfg: SandboxConfig = { ...DEFAULT_SANDBOX_CONFIG, mode: 'docker' };

describe('⭐⭐⭐ 沙箱 exec 的 TTY flag（R12）', () => {
  test('① ⭐ 要 TTY ⇒ 有 -t、**没有** -i（两者互斥）', () => {
    const argv = buildDockerExecArgv(
      { command: ['bash'], cwd: '/w', tty: true, stdin: 'echo hi\n' },
      cfg,
    );
    expect(argv).toContain('-t');
    expect(argv).not.toContain('-i');
  });

  test('② ⭐ 不要 TTY 但有 stdin ⇒ 有 -i、没有 -t', () => {
    const argv = buildDockerExecArgv(
      { command: ['cat'], cwd: '/w', stdin: 'echo hi\n' },
      cfg,
    );
    expect(argv).toContain('-i');
    expect(argv).not.toContain('-t');
  });

  test('③ 两者都不要 ⇒ 两个 flag 都没有', () => {
    const argv = buildDockerExecArgv({ command: ['ls'], cwd: '/w' }, cfg);
    expect(argv).not.toContain('-t');
    expect(argv).not.toContain('-i');
  });

  test('④ ⭐⭐ **任何组合都不会同时出现 -t 与 -i**（docker 会报 not a TTY）', () => {
    const combos = [
      { tty: true, stdin: 'x' },
      { tty: true },
      { stdin: 'x' },
      {},
    ] as const;
    for (const extra of combos) {
      const argv = buildDockerExecArgv({ command: ['ls'], cwd: '/w', ...extra }, cfg);
      expect(argv.includes('-t') && argv.includes('-i')).toBe(false);
    }
  });
});

describe('⭐⭐ 真容器实测（无 docker 时跳过）', () => {
  const hasDocker = (() => {
    try {
      return spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], {
        encoding: 'utf8',
        timeout: 8000,
      }).status === 0;
    } catch {
      return false;
    }
  })();

  const IMAGE = 'clawdao-sandbox:latest';

  test('① ⭐ docker exec -t 配**管道** stdin ⇒ 成功（不会 "not a TTY"）', () => {
    if (!hasDocker) return;
    const name = 'clawdao-tty-probe';
    const rm = spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8' });
    void rm;
    const run = spawnSync('docker', ['run', '-d', '--name', name, IMAGE, 'sleep', '60'], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    if (run.status !== 0) return; // 镜像不在 ⇒ 跳过（本条只是补充证据）
    try {
      const r = spawnSync('docker', ['exec', '-t', name, 'tty'], {
        encoding: 'utf8',
        input: 'hello\n',
        timeout: 30_000,
      });
      expect(r.status).toBe(0);
      expect((r.stderr || '')).not.toContain('not a TTY');
    } finally {
      spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8' });
    }
  });

  test('② ⭐ docker exec -t -i 配**管道** stdin ⇒ 确实会炸（这就是原 bug 的现场）', () => {
    if (!hasDocker) return;
    const name = 'clawdao-tty-probe2';
    spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8' });
    const run = spawnSync('docker', ['run', '-d', '--name', name, IMAGE, 'sleep', '60'], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    if (run.status !== 0) return;
    try {
      const r = spawnSync('docker', ['exec', '-t', '-i', name, 'tty'], {
        encoding: 'utf8',
        input: 'hello\n',
        timeout: 30_000,
      });
      expect(r.status).not.toBe(0);
      expect((r.stderr || '')).toContain('not a TTY');
    } finally {
      spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8' });
    }
  });
});
