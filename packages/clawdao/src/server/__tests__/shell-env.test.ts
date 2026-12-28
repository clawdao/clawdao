/**
 * shell-env.test.ts — P0-4「密钥不进 Agent 子进程 env」的守卫。
 *
 * ## 这一组测试要证明什么（且在什么情况下会**变红**）
 *
 * 1. **纯函数层**：白名单放行 / 敏感名一票否决。
 * 2. ⭐ **真实子进程探针**：用 Pi 的 `createLocalBashOperations()`（就是会话里
 *    真正用的那个执行器）跑一条 `env`，断言
 *      - `LLM_API_KEY_ENV_VARS` 里的名字**一个都不出现**；
 *      - `PI_GATEWAY_TOKEN` 不出现；
 *      - `PATH` **必须在**（否则所有命令都会挂 —— 这是「别把功能弄挂」的一半）。
 * 3. ⭐ **功能没被弄挂**：`echo hi` 能跑、能读文件。
 * 4. ⭐ **接线守卫**：`pi-runtime.ts` 三条执行路径（本地 / 沙箱 / powershell）
 *    都真的套了收窄器（「机制可用」≠「真的接上了」）。
 * 5. ⭐ **两份敏感名词表不许漂移**：直接读 Rust 的 `embedded.rs`，
 *    拿它的 `LLM_API_KEY_ENV_VARS` 与 `NEEDLES` 跟 TS 侧比对
 *    （量具纪律：不许写死历史值 ⇒ 这里现读真文件）。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createLocalBashOperations } from '@earendil-works/pi-coding-agent';

import {
  buildShellEnv,
  isAllowedShellEnvName,
  isSecretEnvName,
  sanitizeShellEnv,
  withSanitizedShellEnv,
} from '../shell-env';
import type { ShellOperations } from '../shell-timeout';

/** 仓库根（`packages/clawdao/src/server/__tests__` → 5 层上）。 */
const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..', '..');
const EMBEDDED_RS = join(
  REPO_ROOT,
  'apps',
  'desktop',
  'src-tauri',
  'src',
  'services',
  'embedded.rs',
);

/**
 * 剥掉**整行 `//` 注释**（守卫纪律：读源码的断言必须先剥注释，否则一个描述性
 * 注释就能让守卫恒绿）。
 *
 * ⚠️ 刻意**不用**「剥块注释」的正则 —— `/* … *\/` 的贪心匹配会把一大段**真代码**
 * 当成注释吃掉（本仓实测：pi-runtime.ts 剥完从 264KB 变 115KB，断言直接失效）。
 * ⇒ 只剥整行注释，并把长度用断言盯住（见守卫④）。
 */
function stripComments(src: string): string {
  return src
    .split('\n')
    .map((line) => (/^\s*\/\//.test(line) ? '' : line))
    .join('\n');
}

/** 从 `embedded.rs` 现读 `LLM_API_KEY_ENV_VARS`（**不写死**历史清单）。 */
function llmKeyEnvVarsFromRust(): string[] {
  const src = stripComments(readFileSync(EMBEDDED_RS, 'utf8'));
  const block = src.match(/const LLM_API_KEY_ENV_VARS:\s*&\[&str\]\s*=\s*&\[([\s\S]*?)\];/);
  if (!block) throw new Error('embedded.rs 里找不到 LLM_API_KEY_ENV_VARS');
  return [...block[1].matchAll(/"([A-Z0-9_]+)"/g)].map((m) => m[1] as string);
}

/** 从 `embedded.rs` 现读 `is_secret_env_name` 的 NEEDLES。 */
function secretNeedlesFromRust(): string[] {
  const src = stripComments(readFileSync(EMBEDDED_RS, 'utf8'));
  const block = src.match(/const NEEDLES:\s*&\[&str\]\s*=\s*&\[([\s\S]*?)\];/);
  if (!block) throw new Error('embedded.rs 里找不到 NEEDLES');
  return [...block[1].matchAll(/"([A-Z0-9_]+)"/g)].map((m) => m[1] as string);
}

describe('isSecretEnvName / isAllowedShellEnvName — 两道闸门', () => {
  test('⭐ LLM_API_KEY_ENV_VARS（现读 Rust 侧清单）里的每一个都必须被拒', () => {
    const keys = llmKeyEnvVarsFromRust();
    expect(keys.length).toBeGreaterThan(10); // 清单没读空
    for (const key of keys) {
      expect(isSecretEnvName(key)).toBe(true);
      expect(isAllowedShellEnvName(key)).toBe(false);
    }
  });

  test('PI_GATEWAY_TOKEN 必须被拒（sidecar 自己要用，但**不给**子进程）', () => {
    expect(isSecretEnvName('PI_GATEWAY_TOKEN')).toBe(true);
    expect(isAllowedShellEnvName('PI_GATEWAY_TOKEN')).toBe(false);
  });

  test('模式口径：*_API_KEY / *TOKEN* / *SECRET* / *PASSWORD* 全覆盖', () => {
    for (const name of [
      'SOME_API_KEY',
      'SOME_APIKEY',
      'GITHUB_TOKEN',
      'MY_SECRET_SAUCE',
      'DB_PASSWORD',
      'MYSQL_PASSWD',
      'AWS_ACCESS_KEY_ID',
      'GOOGLE_APPLICATION_CREDENTIALS',
    ]) {
      expect(isSecretEnvName(name)).toBe(true);
    }
  });

  test('白名单项必须放行（PATH 在 ⇒ 命令才不会全挂）', () => {
    for (const name of ['PATH', 'HOME', 'LANG', 'SHELL', 'TERM', 'TMPDIR', 'USER', 'PWD']) {
      expect(isAllowedShellEnvName(name)).toBe(true);
    }
    // `LC_*` 前缀族（LANG 之外最常被工具链读的一组）
    expect(isAllowedShellEnvName('LC_ALL')).toBe(true);
    expect(isAllowedShellEnvName('LC_CTYPE')).toBe(true);
    // Windows（大小写不敏感 ⇒ 判据必须是 toUpperCase 后再比）
    expect(isAllowedShellEnvName('SystemRoot')).toBe(true);
    expect(isAllowedShellEnvName('Path')).toBe(true);
  });

  test('不在白名单的「新变量」默认丢弃（黑名单做不到这件事）', () => {
    expect(isAllowedShellEnvName('SOME_FUTURE_SDK_SETTING')).toBe(false);
  });

  test('敏感名否决权优先于白名单：即使它被写进白名单也必须被拒', async () => {
    const mod = await import('../shell-env');
    const allow = mod.SHELL_ENV_ALLOWLIST as readonly string[];
    // 只读断言：白名单里**不许**出现任何敏感名（等于给「有人手抖加进去」上了锁）
    for (const name of allow) {
      expect(isSecretEnvName(name)).toBe(false);
    }
  });
});

describe('sanitizeShellEnv — 收窄结果', () => {
  test('只留白名单非敏感项，且值一定是 string', () => {
    const out = sanitizeShellEnv({
      PATH: '/usr/bin:/bin',
      HOME: '/Users/x',
      LANG: 'en_US.UTF-8',
      ANTHROPIC_API_KEY: 'sk-ant-leak',
      PI_GATEWAY_TOKEN: 'tok-leak',
      SOME_FUTURE_SDK_SETTING: 'x',
      EMPTY: undefined,
    });
    expect(out).toEqual({ PATH: '/usr/bin:/bin', HOME: '/Users/x', LANG: 'en_US.UTF-8' });
  });

  test('buildShellEnv 在 env 为 undefined 时仍返回含 PATH 的对象（防静默回退到全量 env）', () => {
    const out = buildShellEnv(undefined);
    const pathKey = Object.keys(out).find((k) => k.toUpperCase() === 'PATH');
    expect(pathKey).toBeDefined();
    expect(out[pathKey as string]?.length).toBeGreaterThan(0);
  });

  test('⭐ 收窄器永远交回一个 env（绝不交 undefined ⇒ 否则 Pi 回退到全量 process.env）', async () => {
    const seen: Array<Record<string, string> | undefined> = [];
    const fake: ShellOperations = {
      exec: async (_cmd, _cwd, options) => {
        seen.push(options.env as Record<string, string> | undefined);
        return { exitCode: 0 };
      },
    };
    const wrapped = withSanitizedShellEnv(fake);
    await wrapped.exec('true', process.cwd(), { onData: () => {} }); // env: undefined
    expect(seen[0]).toBeDefined();
    expect(typeof seen[0]).toBe('object');
  });
});

describe('⭐ 真实子进程探针 —— agent 执行 env 也搬不走密钥', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'clawdao-shell-env-'));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  /** 用**会话里真正用的那个执行器**（Pi 的本地 bash）+ 收窄器跑一条命令。 */
  async function runProbe(
    command: string,
    extraEnv?: Record<string, string>,
  ): Promise<{ output: string; exitCode: number | null }> {
    const ops = withSanitizedShellEnv(createLocalBashOperations());
    let output = '';
    const result = await ops.exec(command, tmp, {
      onData: (d: Buffer) => {
        output += d.toString('utf8');
      },
      timeout: 60,
      env: extraEnv,
    });
    return { output, exitCode: result.exitCode };
  }

  test('① `env` 输出里没有 provider key / gateway token 的名字', async () => {
    // ⚠️ 关键：把哨兵放进**真的 process.env**（这才是原始泄露路径的源头），
    //   同时再通过 Pi 的 options.env 放一份（两条来源都必须被过滤）。
    const rustKeys = llmKeyEnvVarsFromRust();
    const saved = new Map<string, string | undefined>();
    const inject: Record<string, string> = { PI_GATEWAY_TOKEN: 'sentinel-gateway-token' };
    for (const key of rustKeys) inject[key] = `sentinel-${key}`;
    for (const [k, v] of Object.entries(inject)) {
      saved.set(k, process.env[k]);
      process.env[k] = v;
    }
    try {
      const { output, exitCode } = await runProbe('env');
      expect(exitCode).toBe(0);
      // 名字级断言（值也不该出现 —— 双保险）
      for (const key of [...rustKeys, 'PI_GATEWAY_TOKEN']) {
        expect(output).not.toContain(`${key}=`);
        expect(output).not.toContain(`sentinel-${key}`);
      }
      expect(output).not.toContain('sentinel-gateway-token');
      // ⭐ PATH 必须在（否则「安全」的代价是命令全挂）
      expect(output).toMatch(/^PATH=/m);
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test('② 功能没被弄挂：能 echo、能读文件、能拿到 PATH', async () => {
    const file = join(tmp, 'probe.txt');
    writeFileSync(file, 'hello-from-file\n');
    const echo = await runProbe('echo hi');
    expect(echo.output.trim()).toBe('hi');
    const cat = await runProbe(`cat ${JSON.stringify(file)}`);
    expect(cat.output.trim()).toBe('hello-from-file');
    const which = await runProbe('command -v sh');
    expect(which.exitCode).toBe(0);
  });

  test('③ 白名单里的会话上下文仍然可见（PI_SESSION_ID），非白名单项不可见', async () => {
    const { output } = await runProbe('env', {
      PI_SESSION_ID: 'sess-123',
      SOME_FUTURE_SDK_SETTING: 'should-be-dropped',
    });
    expect(output).toContain('PI_SESSION_ID=sess-123');
    expect(output).not.toContain('SOME_FUTURE_SDK_SETTING');
  });
});

describe('⭐ 接线守卫：pi-runtime 真的把收窄器接上了吗', () => {
  const piRuntime = () =>
    stripComments(readFileSync(join(import.meta.dir, '..', 'pi-runtime.ts'), 'utf8'));

  test('① bash / 沙箱执行器必须经 withSanitizedShellEnv 包一层', () => {
    const src = piRuntime();
    // 量具自检：剥注释不许把真代码吃掉（本仓实测过那种假绿）
    expect(src.length).toBeGreaterThan(100_000);
    // 本地 / docker 沙箱两条分支都汇到同一个执行器，再由收窄器包一层
    expect(src).toContain('createSandboxBashOperations(sandboxConfig)');
    expect(src).toContain('createLocalBashOperations()');
    expect(src).toMatch(/bashOperations = withSanitizedShellEnv\(\s*sandboxedBashOperations\s*\)/);
  });

  test('② Windows powershell 分支也必须收窄（别只修 POSIX）', () => {
    expect(piRuntime()).toContain('withSanitizedShellEnv(createLocalPowerShellOperations())');
  });

  test('③ 交进工具定义的必须是**收窄后**的 operations（不是裸执行器）', () => {
    const src = piRuntime();
    // 缩进/换行不写死（守卫不该数空格）——断言的是「谁包在谁里面」这件事。
    expect(src).toMatch(/withDefaultShellTimeout\(\s*bashOperations,/);
    expect(src).toMatch(/withDefaultShellTimeout\(\s*withSanitizedShellEnv\(/);
  });

  test('④ 不许出现「裸执行器直接进 createBashToolDefinition」的旧写法', () => {
    const src = piRuntime();
    expect(src).not.toMatch(/operations: withDefaultShellTimeout\(\s*createLocalBashOperations\(\)/);
    expect(src).not.toMatch(/operations: withDefaultShellTimeout\(\s*createSandboxBashOperations\(/);
  });
});

describe('⭐ Rust ↔ TS 敏感名词表不许漂移（量具纪律：现读真文件）', () => {
  test('TS 侧的判定必须覆盖 Rust 侧 NEEDLES 的每一项', () => {
    const needles = secretNeedlesFromRust();
    expect(needles.length).toBeGreaterThan(5);
    for (const needle of needles) {
      // 用「前缀 + needle + 后缀」造一个名字 ⇒ TS 侧也必须判为敏感
      const sample = `X_${needle}_Y`;
      expect(isSecretEnvName(sample)).toBe(true);
    }
  });

  test('Rust 侧 NEEDLES 必须覆盖 TS 侧全部模式的语义（反向）', () => {
    const needles = secretNeedlesFromRust();
    for (const [name, expectNeedle] of [
      ['FOO_API_KEY', 'API_KEY'],
      ['FOO_TOKEN', 'TOKEN'],
      ['FOO_SECRET', 'SECRET'],
      ['FOO_PASSWORD', 'PASSWORD'],
    ] as const) {
      expect(isSecretEnvName(name)).toBe(true);
      expect(needles).toContain(expectNeedle);
    }
  });
});
