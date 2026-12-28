/**
 * plan190-shell-timeout-policy.test.ts — v1.0.39 / plan 190 ①
 * **命令时间预算**（硬顶 + 按命令分类上限）。
 *
 * ## 真机取证（本测试的判据来源）
 *
 * 2026-12-13 解析 `~/ClawDao/sessions/*.jsonl` 的 `durationMs`：
 * 模型显式传 `timeout: 2400` 的命令跑了 2110s / 2020s；
 * `timeout: 1800` / `1700` 的跑了 1800s / 1700s（被砍）。
 * ⇒ 旧口径「模型给的 timeout 一律尊重」= **把闸门交给模型自己开**。
 *
 * ## 覆盖
 *
 *   1. ⭐ 硬顶生效：模型给 2400 ⇒ 压回 600
 *   2. ⭐ 分类上限生效：`grep -rn` ⇒ 90s（扫得慢就是用错工具）
 *   3. `defaultSeconds = null` ⇒ **完全不注入**（连硬顶一起关）
 *   4. ⭐ 旧 2 参调用行为**逐字不变**（模型给的 900 原样透传）
 *   5. 分类纯函数：真机样本逐条断言
 *   6. env 口径：硬顶 / 分类上限可配、`0` = 关闭
 *   7. 接线守卫：pi-runtime 真的把 policy 传进去了 + 提示词里真的有预算说明
 */
import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  withDefaultShellTimeout,
  readShellTimeoutSeconds,
  readShellTimeoutMaxSeconds,
  readShellTimeoutClassSeconds,
  readShellTimeoutPolicy,
  resolveEffectiveTimeout,
  classifyShellCommand,
  buildShellTimeoutNote,
  DEFAULT_SHELL_TIMEOUT_SECONDS,
  MAX_SHELL_TIMEOUT_SECONDS,
  type ShellOperations,
} from '../shell-timeout';

/** 造一个记录收到的 options 的假 exec。 */
function makeOps() {
  const seen: Array<{ timeout?: number; command: string }> = [];
  const ops: ShellOperations = {
    exec: async (command, _cwd, options) => {
      seen.push({ command, timeout: options.timeout });
      return { exitCode: 0 };
    },
  };
  return { ops, seen };
}

describe('① 硬顶：模型给的 timeout 会被压回来', () => {
  test('⭐ 模型传 2400 ⇒ 压回硬顶 600（真机上它跑了 2110s）', async () => {
    const { ops, seen } = makeOps();
    const policy = readShellTimeoutPolicy({} as NodeJS.ProcessEnv);
    const wrapped = withDefaultShellTimeout(ops, DEFAULT_SHELL_TIMEOUT_SECONDS, policy);
    await wrapped.exec('git push github dev', '/tmp', { onData: () => {}, timeout: 2400 });
    expect(seen[0]?.timeout).toBe(MAX_SHELL_TIMEOUT_SECONDS);
  });

  test('模型没传 timeout ⇒ 仍是默认 300（不是硬顶）', async () => {
    const { ops, seen } = makeOps();
    const policy = readShellTimeoutPolicy({} as NodeJS.ProcessEnv);
    const wrapped = withDefaultShellTimeout(ops, DEFAULT_SHELL_TIMEOUT_SECONDS, policy);
    await wrapped.exec('git status', '/tmp', { onData: () => {} });
    expect(seen[0]?.timeout).toBe(DEFAULT_SHELL_TIMEOUT_SECONDS);
  });

  test('⭐ resolveEffectiveTimeout：三层取最小（纯函数口径）', () => {
    const policy = readShellTimeoutPolicy({} as NodeJS.ProcessEnv);
    // 模型给 100（小于一切）⇒ 100
    expect(resolveEffectiveTimeout(policy, { modelTimeoutSeconds: 100, command: 'git status' })).toBe(100);
    // 模型给 2400 ⇒ 硬顶 600
    expect(resolveEffectiveTimeout(policy, { modelTimeoutSeconds: 2400, command: 'git status' })).toBe(600);
    // scan 类 ⇒ 分类上限 90（比硬顶更紧）
    expect(resolveEffectiveTimeout(policy, { command: 'grep -rn foo .' })).toBe(90);
  });
});

describe('① 分类上限：扫得慢就是用错工具', () => {
  test('⭐ `grep -rn`（真机 300s 撞超时）⇒ 90s', async () => {
    const { ops, seen } = makeOps();
    const policy = readShellTimeoutPolicy({} as NodeJS.ProcessEnv);
    const wrapped = withDefaultShellTimeout(ops, DEFAULT_SHELL_TIMEOUT_SECONDS, policy);
    await wrapped.exec(
      'cd "\\\\Mac\\Home\\Documents\\projects\\Hub\\clawdao"; grep -rn --include=*.md -E "RELEASE" . | grep -v node_modules',
      '/tmp',
      { onData: () => {}, timeout: 600 },
    );
    expect(seen[0]?.timeout).toBe(90);
  });

  test('⭐ 全量 vitest（真机 2110s）⇒ 600s（硬顶）', async () => {
    const { ops, seen } = makeOps();
    const policy = readShellTimeoutPolicy({} as NodeJS.ProcessEnv);
    const wrapped = withDefaultShellTimeout(ops, DEFAULT_SHELL_TIMEOUT_SECONDS, policy);
    await wrapped.exec(
      'node node_modules/vitest/vitest.mjs run --globals',
      '/tmp',
      { onData: () => {}, timeout: 2400 },
    );
    expect(seen[0]?.timeout).toBe(600);
  });

  test('⭐ 分类纯函数：真机样本逐条断言', () => {
    // 真机样本 ⇒ scan
    expect(classifyShellCommand('grep -rn --include=*.md -E "X" .')).toBe('scan');
    expect(classifyShellCommand('cd "/x"; find . -type d -name "pi-ai"')).toBe('scan');
    expect(classifyShellCommand('Get-ChildItem -Recurse -File .')).toBe('scan');
    expect(classifyShellCommand('Select-String -Path src -Recurse "foo"')).toBe('scan');
    // 真机样本 ⇒ test
    expect(classifyShellCommand('node node_modules/vitest/vitest.mjs run --globals')).toBe('test');
    expect(classifyShellCommand('cd packages/web; yarn test')).toBe('test');
    expect(classifyShellCommand('cd packages/clawdao; bun test src')).toBe('test');
    expect(classifyShellCommand('npm exec --yes bun@1.4.2 -- test src')).toBe('test');
    // ⇒ build
    expect(classifyShellCommand('node ../../node_modules/typescript/bin/tsc --noEmit')).toBe('build');
    expect(classifyShellCommand('docker build -t x .')).toBe('build');
    // ⇒ other
    expect(classifyShellCommand('git push github dev')).toBe('other');
    expect(classifyShellCommand('git status --porcelain')).toBe('other');
    expect(classifyShellCommand('')).toBe('other');
  });

  test('⭐ `git grep`（快的那条）不该被当成扫描 ⇒ other', () => {
    // 真机：`git grep -n` 1.7s 拿到与 `grep -rn` 相同的结果 ⇒ 不该被套 90s。
    expect(classifyShellCommand('git grep -n -E "RELEASE" -- ":(exclude)node_modules"')).toBe('other');
  });
});

describe('① 兼容性：旧 2 参调用行为逐字不变', () => {
  test('⭐ 不传 policy ⇒ 模型给的 900 原样透传（既有单测的口径）', async () => {
    const { ops, seen } = makeOps();
    const wrapped = withDefaultShellTimeout(ops, 300);
    await wrapped.exec('bun install', '/tmp', { onData: () => {}, timeout: 900 });
    expect(seen[0]?.timeout).toBe(900);
  });

  test('不传 policy ⇒ 模型没给 timeout ⇒ 默认 300', async () => {
    const { ops, seen } = makeOps();
    const wrapped = withDefaultShellTimeout(ops, 300);
    await wrapped.exec('ls', '/tmp', { onData: () => {} });
    expect(seen[0]?.timeout).toBe(300);
  });

  test('⭐ 默认上限关闭 ⇒ 不注入默认，但硬顶对「模型自设的 timeout」仍生效', async () => {
    const { ops, seen } = makeOps();
    const policy = readShellTimeoutPolicy({ CLAWDAO_SHELL_TIMEOUT_SECONDS: '0' } as NodeJS.ProcessEnv);
    expect(policy.defaultSeconds).toBeNull();

    // ① 模型没给 timeout ⇒ 完全不注入（回到 Pi 原生）
    const wrapped = withDefaultShellTimeout(ops, null, policy);
    await wrapped.exec('grep -rn foo .', '/tmp', { onData: () => {} });
    expect(seen[0]?.timeout).toBeUndefined();

    // ② 模型给了 2400 ⇒ 仍被硬顶压回 600（关掉「默认」不等于关掉「硬顶」）
    const { ops: ops2, seen: seen2 } = makeOps();
    const wrapped2 = withDefaultShellTimeout(ops2, null, policy);
    await wrapped2.exec('git push github dev', '/tmp', { onData: () => {}, timeout: 2400 });
    expect(seen2[0]?.timeout).toBe(MAX_SHELL_TIMEOUT_SECONDS);

    // ③ 分类上限**照样**生效（scan 90s 比硬顶更紧）
    const { ops: ops3, seen: seen3 } = makeOps();
    const wrapped3 = withDefaultShellTimeout(ops3, null, policy);
    await wrapped3.exec('grep -rn foo .', '/tmp', { onData: () => {}, timeout: 2400 });
    expect(seen3[0]?.timeout).toBe(90);
  });

  test('⭐ 硬顶关闭 ⇒ 模型自设的 2400 原样透传（显式关闭不静默降级）', async () => {
    const { ops, seen } = makeOps();
    const policy = readShellTimeoutPolicy({
      CLAWDAO_SHELL_TIMEOUT_MAX_SECONDS: '0',
    } as NodeJS.ProcessEnv);
    const wrapped = withDefaultShellTimeout(ops, DEFAULT_SHELL_TIMEOUT_SECONDS, policy);
    await wrapped.exec('git push', '/tmp', { onData: () => {}, timeout: 2400 });
    expect(seen[0]?.timeout).toBe(2400);
  });
});

describe('① env 口径', () => {
  test('硬顶：未设置 ⇒ 600；0 ⇒ 关闭；非法 ⇒ 回默认', () => {
    expect(readShellTimeoutMaxSeconds({} as NodeJS.ProcessEnv)).toBe(MAX_SHELL_TIMEOUT_SECONDS);
    expect(readShellTimeoutMaxSeconds({ CLAWDAO_SHELL_TIMEOUT_MAX_SECONDS: '0' } as NodeJS.ProcessEnv)).toBeNull();
    expect(readShellTimeoutMaxSeconds({ CLAWDAO_SHELL_TIMEOUT_MAX_SECONDS: 'abc' } as NodeJS.ProcessEnv))
      .toBe(MAX_SHELL_TIMEOUT_SECONDS);
    expect(readShellTimeoutMaxSeconds({ CLAWDAO_SHELL_TIMEOUT_MAX_SECONDS: '120' } as NodeJS.ProcessEnv)).toBe(120);
  });

  test('分类上限可配；0 ⇒ 该类不设分类上限', () => {
    expect(readShellTimeoutClassSeconds('scan', {} as NodeJS.ProcessEnv)).toBe(90);
    expect(readShellTimeoutClassSeconds('scan', { CLAWDAO_SHELL_TIMEOUT_CLASS_SECONDS_SCAN: '0' } as NodeJS.ProcessEnv))
      .toBeNull();
    expect(readShellTimeoutClassSeconds('scan', { CLAWDAO_SHELL_TIMEOUT_CLASS_SECONDS_SCAN: '45' } as NodeJS.ProcessEnv))
      .toBe(45);
  });

  test('默认上限口径未被改动（既有单测仍应成立）', () => {
    expect(readShellTimeoutSeconds({} as NodeJS.ProcessEnv)).toBe(DEFAULT_SHELL_TIMEOUT_SECONDS);
    expect(readShellTimeoutSeconds({ CLAWDAO_SHELL_TIMEOUT_SECONDS: '0' } as NodeJS.ProcessEnv)).toBeNull();
  });
});

describe('① 给模型看的预算说明', () => {
  test('说明里必须写清：硬顶 + 「不要加大 timeout 再试」', () => {
    const policy = readShellTimeoutPolicy({} as NodeJS.ProcessEnv);
    const note = buildShellTimeoutNote(policy);
    expect(note).toContain('600');
    expect(note).toContain('git grep');
    expect(note).toContain('不要');
  });

  test('⭐ 三个开关全关 ⇒ 不注入任何说明', () => {
    const policy = readShellTimeoutPolicy({
      CLAWDAO_SHELL_TIMEOUT_SECONDS: '0',
      CLAWDAO_SHELL_TIMEOUT_MAX_SECONDS: '0',
      CLAWDAO_SHELL_TIMEOUT_CLASS_SECONDS_SCAN: '0',
      CLAWDAO_SHELL_TIMEOUT_CLASS_SECONDS_TEST: '0',
      CLAWDAO_SHELL_TIMEOUT_CLASS_SECONDS_BUILD: '0',
    } as NodeJS.ProcessEnv);
    expect(buildShellTimeoutNote(policy)).toBe('');
  });

  test('只关默认上限 ⇒ 说明里仍要写出硬顶（模型才知道自己传多大都没用）', () => {
    const policy = readShellTimeoutPolicy({
      CLAWDAO_SHELL_TIMEOUT_SECONDS: '0',
    } as NodeJS.ProcessEnv);
    const note = buildShellTimeoutNote(policy);
    expect(note).toContain('600');
    expect(note).toContain('没有默认上限');
  });
});

describe('① 接线守卫：pi-runtime 真的接上了吗', () => {
  const piRuntime = () =>
    readFileSync(join(import.meta.dir, '..', 'pi-runtime.ts'), 'utf8');

  test('① 两个 shell 分支都必须把 policy 传进 withDefaultShellTimeout', () => {
    const src = piRuntime();
    expect(src).toContain('readShellTimeoutPolicy(');
    expect(src).toContain('withDefaultShellTimeout');
    // 两个分支（powershell / bash）各一处 ⇒ policy 变量至少出现两次
    const uses = src.match(/shellTimeoutPolicyForTools/g) ?? [];
    expect(uses.length).toBeGreaterThanOrEqual(3); // 1 次定义 + 2 次传参
  });

  test('② system prompt 必须带上预算说明（否则模型会盲目重试）', () => {
    const src = piRuntime();
    expect(src).toContain('buildShellTimeoutNote');
    expect(src).toContain('${shellTimeoutNote}');
  });
});
