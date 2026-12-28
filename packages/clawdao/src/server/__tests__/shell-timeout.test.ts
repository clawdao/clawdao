/**
 * shell-timeout.test.ts — v1.0.33 / fix-12（shell 工具默认超时）
 *
 * 覆盖：
 *   1. ⭐ 模型**没传** timeout ⇒ 注入默认上限（这条命令永不返回的根因）
 *   2. ⭐ 模型**传了** timeout ⇒ 原样透传（长构建要能放行）
 *   3. `defaultSeconds = null` ⇒ 完全不碰（`CLAWDAO_SHELL_TIMEOUT_SECONDS=0` 的语义）
 *   4. 环境变量：未设置 ⇒ 默认值；`0` ⇒ 关闭；非法值 ⇒ 回退默认值
 *   5. ⭐ 断言的是**注入到 Pi 的 exec 上的 timeout**，而不是「超时真的发生了」
 *      —— 真超时由 Pi 的实现负责（它自己 kill 进程树并抛 `timeout:N`），
 *      我们只保证「上限被送进去了」。
 */
import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createBashToolDefinition,
  createLocalBashOperations,
  type ExtensionToolContext,
} from '@earendil-works/pi-coding-agent';
import {
  withDefaultShellTimeout,
  readShellTimeoutSeconds,
  DEFAULT_SHELL_TIMEOUT_SECONDS,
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

describe('withDefaultShellTimeout — 默认上限注入', () => {
  test('⭐ 模型没传 timeout ⇒ 注入默认上限', async () => {
    const { ops, seen } = makeOps();
    const wrapped = withDefaultShellTimeout(ops, 300);
    await wrapped.exec('sleep 999', '/tmp', { onData: () => {} });
    expect(seen[0]?.timeout).toBe(300);
  });

  test('⭐ 模型传了 timeout ⇒ 原样透传（不覆盖）', async () => {
    const { ops, seen } = makeOps();
    const wrapped = withDefaultShellTimeout(ops, 300);
    await wrapped.exec('bun install', '/tmp', { onData: () => {}, timeout: 900 });
    expect(seen[0]?.timeout).toBe(900);
  });

  test('defaultSeconds = null ⇒ 完全不注入（保留 undefined）', async () => {
    const { ops, seen } = makeOps();
    const wrapped = withDefaultShellTimeout(ops, null);
    await wrapped.exec('sleep 999', '/tmp', { onData: () => {} });
    expect(seen[0]?.timeout).toBeUndefined();
  });

  test('其余 options（signal / env / onData）原样保留', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const ops: ShellOperations = {
      exec: async (_command, _cwd, options) => {
        calls.push(options as unknown as Record<string, unknown>);
        return { exitCode: 0 };
      },
    };
    const wrapped = withDefaultShellTimeout(ops, 60);
    const controller = new AbortController();
    await wrapped.exec('ls', '/tmp', {
      onData: () => {},
      signal: controller.signal,
      env: { FOO: 'bar' },
    });
    expect(calls[0]?.signal).toBe(controller.signal);
    expect(calls[0]?.env).toEqual({ FOO: 'bar' });
    expect(calls[0]?.timeout).toBe(60);
  });
});

describe('readShellTimeoutSeconds — 环境变量口径', () => {  test('未设置 ⇒ 默认值', () => {
    expect(readShellTimeoutSeconds({} as NodeJS.ProcessEnv)).toBe(DEFAULT_SHELL_TIMEOUT_SECONDS);
  });

  test('空串 ⇒ 默认值（不是「关闭」）', () => {
    expect(readShellTimeoutSeconds({ CLAWDAO_SHELL_TIMEOUT_SECONDS: '' } as NodeJS.ProcessEnv))
      .toBe(DEFAULT_SHELL_TIMEOUT_SECONDS);
  });

  test('⭐ 0 ⇒ null（显式关闭，回到 Pi 原生无上限）', () => {
    expect(readShellTimeoutSeconds({ CLAWDAO_SHELL_TIMEOUT_SECONDS: '0' } as NodeJS.ProcessEnv))
      .toBeNull();
  });

  test('非法值 ⇒ 回退默认值', () => {
    expect(readShellTimeoutSeconds({ CLAWDAO_SHELL_TIMEOUT_SECONDS: 'abc' } as NodeJS.ProcessEnv))
      .toBe(DEFAULT_SHELL_TIMEOUT_SECONDS);
    expect(readShellTimeoutSeconds({ CLAWDAO_SHELL_TIMEOUT_SECONDS: '-5' } as NodeJS.ProcessEnv))
      .toBe(DEFAULT_SHELL_TIMEOUT_SECONDS);
  });

  test('合法值 ⇒ 取整后生效', () => {
    expect(readShellTimeoutSeconds({ CLAWDAO_SHELL_TIMEOUT_SECONDS: '90' } as NodeJS.ProcessEnv)).toBe(90);
    expect(readShellTimeoutSeconds({ CLAWDAO_SHELL_TIMEOUT_SECONDS: '90.7' } as NodeJS.ProcessEnv)).toBe(90);
  });
});

describe('⭐ 端到端：挂死的命令真的会被上限砍掉', () => {
  // 这一条是本修复的**核心断言**：不是「timeout 被送进去了」（那是量具），
  // 而是「一条永不返回的命令，在上限到达后**真的被杀掉**并把
  // 『Command timed out after N seconds』交回给模型」——
  // 这正是用户实测里让回合永远停在「思考中」的那类命令。
  //
  // ⚠️ 用**绝对路径**跑 sleep/echo：bun test 整个进程共享一份 env，
  // 别的用例改了 PATH 就会让本用例 127 秒退 ⇒ 假红。
  const sleepBin = process.platform === 'win32' ? null : '/bin/sleep';
  const echoBin = process.platform === 'win32' ? null : '/bin/echo';

  test.skipIf(process.platform === 'win32')('sleep 30 在 1 秒上限下被砍掉，且错误信息带上限秒数', async () => {
    const ops = withDefaultShellTimeout(createLocalBashOperations(), 1);
    const tool = createBashToolDefinition(process.cwd(), { operations: ops });

    const startedAt = Date.now();
    let message = '';
    try {
      await tool.execute(
        't-timeout',
        { command: `${sleepBin} 30` },
        undefined,
        undefined,
        // ⭐ v1.0.35 —— SDK 签名是 `(id, params, signal, onUpdate, ctx)`，
        //   而 `ctx` **必填**（`ExtensionToolContext`）⇒ 但 SDK 文档明说：
        //   「**直接调用**内置工具时**没有 context**」⇒ 运行时传 `undefined`
        //   是对的，只是形参类型不允许 ⇒ 只能显式转换（并写明理由）。
        undefined as unknown as ExtensionToolContext,
      );
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    const elapsed = Date.now() - startedAt;

    expect(message).toContain('Command timed out after 1 seconds');
    // 必须在上限附近就返回（而不是等 30 秒跑完）
    expect(elapsed).toBeLessThan(15_000);
  });

  test.skipIf(process.platform === 'win32')('⭐ 不注入上限时（defaultSeconds=null）命令仍会跑完 —— 证明是我们注入的，不是 Pi 自带', async () => {
    const ops = withDefaultShellTimeout(createLocalBashOperations(), null);
    const tool = createBashToolDefinition(process.cwd(), { operations: ops });

    const result = await tool.execute(
      't-no-timeout',
      { command: `${echoBin} clawdao-timeout-probe` },
      undefined,
      undefined,
      undefined as unknown as ExtensionToolContext,
    );
    const text = JSON.stringify(result);
    expect(text).toContain('clawdao-timeout-probe');
  });
});

describe('⭐ 接线守卫：pi-runtime 真的把上限接上了吗', () => {
  // ⚠️ 上面的用例证明的是「机制可用」；这一组证明的是「**真的接上了**」。
  // 「plan 里写了 ≠ 代码里有」「设计 ≠ 落地」是本仓反复治的病，
  // 所以接线必须有一条会红的守卫盯着。
  const piRuntime = () =>
    readFileSync(join(import.meta.dir, '..', 'pi-runtime.ts'), 'utf8');

  test('① 会话装配必须把 shell 工具作为 customTools 传进去（同名覆盖内置工具）', () => {
    expect(piRuntime()).toContain('customTools: shellToolOverrides');
  });

  test('② bash 分支必须用 withDefaultShellTimeout 包装 Pi 的本地 exec', () => {
    const src = piRuntime();
    expect(src).toContain('createBashToolDefinition');
    expect(src).toContain('createLocalBashOperations');
    expect(src).toContain('withDefaultShellTimeout');
  });

  test('③ powershell 分支（Windows 无 Git）也必须有上限', () => {
    const src = piRuntime();
    expect(src).toContain('createLocalPowerShellOperations');
  });

  test('④ 上限值必须来自 readShellTimeoutSeconds（可配、可关）', () => {
    expect(piRuntime()).toContain('readShellTimeoutSeconds()');
  });
});
