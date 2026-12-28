/**
 * shell-path.test.ts — v1.0.34 / fix-56
 *
 * 守的是「图形界面启动的 agent-server 也能找到 bun/node/homebrew」这条底线。
 * 用户实测（2026-11-09 阶梯图改版会话）员工 bash 工具报
 * `bun: command not found` / `timeout: command not found` / `node: command not found`，
 * 根因就是 `.app` 继承最小 PATH。纯函数测试 + 接线守卫两段：
 *   · 目录只收真实存在的、追加不覆盖、去重、幂等、nvm 取最新版本；
 *   · launcher.main() 必须在起服务前调用 `ensureShellPath()`（否则模块再好也不生效）。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  appendMissingPathDirs,
  candidateShellDirs,
  ensureShellPath,
  type ShellPathDeps,
} from '../shell-path';
import { stripComments } from './helpers/strip-comments';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 造一个「只有指定目录存在」的假文件系统。 */
function fakeDeps(opts: {
  platform?: string;
  home?: string;
  existing: string[];
  nvmVersions?: string[];
}): ShellPathDeps {
  const existing = new Set(opts.existing);
  const home = opts.home ?? '/Users/tester';
  const nvmBase = join(home, '.nvm');
  return {
    platform: opts.platform ?? 'darwin',
    home,
    env: {},
    exists: (p) => existing.has(p),
    readdir: (p) => {
      if (p === join(nvmBase, 'versions', 'node')) return opts.nvmVersions ?? [];
      return [];
    },
  };
}

describe('candidateShellDirs —— 只收录真实存在的常见工具目录', () => {
  test('macOS：bun / homebrew / usr-local 存在才收录，顺序稳定', () => {
    const home = '/Users/tester';
    const dirs = candidateShellDirs(
      fakeDeps({
        home,
        existing: [
          join(home, '.bun', 'bin'),
          '/opt/homebrew/bin',
          '/usr/local/bin',
        ],
      }),
    );
    expect(dirs).toContain(join(home, '.bun', 'bin'));
    expect(dirs).toContain('/opt/homebrew/bin');
    expect(dirs).toContain('/usr/local/bin');
    // 不存在的目录（~/.volta/bin、nvm 等）不得混进来
    expect(dirs).not.toContain(join(home, '.volta', 'bin'));
    // 顺序：用户级在前，系统级在后
    expect(dirs.indexOf(join(home, '.bun', 'bin'))).toBeLessThan(dirs.indexOf('/opt/homebrew/bin'));
  });

  test('nvm 多版本：只补**最新**版本的 bin（v20.10.0 > v18.19.0）', () => {
    const home = '/Users/tester';
    const nvmNode = join(home, '.nvm', 'versions', 'node');
    const dirs = candidateShellDirs(
      fakeDeps({
        home,
        existing: [join(nvmNode, 'v20.10.0', 'bin'), join(nvmNode, 'v18.19.0', 'bin')],
        nvmVersions: ['v18.19.0', 'v20.10.0'],
      }),
    );
    expect(dirs).toContain(join(nvmNode, 'v20.10.0', 'bin'));
    expect(dirs).not.toContain(join(nvmNode, 'v18.19.0', 'bin'));
  });

  test('没装 bun / homebrew 的机器不会多出死路径', () => {
    const dirs = candidateShellDirs(fakeDeps({ home: '/Users/tester', existing: [] }));
    expect(dirs).toEqual([]);
  });
});

describe('appendMissingPathDirs —— 只追加、不覆盖、去重', () => {
  test('保留原 PATH 顺序，缺失目录追加到末尾', () => {
    const out = appendMissingPathDirs('/usr/bin:/bin', ['/opt/homebrew/bin', '/bin'], ':', 'darwin');
    expect(out.path).toBe('/usr/bin:/bin:/opt/homebrew/bin');
    expect(out.added).toEqual(['/opt/homebrew/bin']);
  });

  test('尾部分隔符不同也算同一个目录（/bin/ vs /bin）', () => {
    const out = appendMissingPathDirs('/usr/bin:/bin/', ['/bin', '/opt/homebrew/bin'], ':', 'darwin');
    expect(out.added).toEqual(['/opt/homebrew/bin']);
  });

  test('Windows：忽略大小写去重', () => {
    const out = appendMissingPathDirs(
      'C:\\Windows;C:\\Tools',
      ['c:\\tools', 'C:\\Users\\tester\\.bun\\bin'],
      ';',
      'win32',
    );
    expect(out.added).toEqual(['C:\\Users\\tester\\.bun\\bin']);
  });

  test('空 PATH 也能补齐', () => {
    const out = appendMissingPathDirs('', ['/opt/homebrew/bin'], ':', 'darwin');
    expect(out.path).toBe('/opt/homebrew/bin');
  });
});

describe('ensureShellPath —— 写回 env.PATH 且幂等', () => {
  test('第一次补全并写回，第二次不再重复追加', () => {
    const home = '/Users/tester';
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
    const deps: ShellPathDeps = {
      ...fakeDeps({
        home,
        existing: [join(home, '.bun', 'bin'), '/opt/homebrew/bin'],
      }),
      env,
    };

    const first = ensureShellPath(deps);
    expect(first.added).toContain(join(home, '.bun', 'bin'));
    expect(first.added).toContain('/opt/homebrew/bin');
    expect(env.PATH).toContain('/opt/homebrew/bin');
    // 用户原有顺序不动
    expect(env.PATH!.startsWith('/usr/bin:/bin')).toBe(true);

    const second = ensureShellPath(deps);
    expect(second.added).toEqual([]);
    expect(second.after).toBe(first.after);
  });

  test('没有可追加目录时不改写 PATH（避免无意义写回）', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
    const result = ensureShellPath({
      platform: 'darwin',
      home: '/Users/tester',
      env,
      exists: () => false,
    });
    expect(result.added).toEqual([]);
    expect(env.PATH).toBe('/usr/bin:/bin');
  });
});

describe('接线守卫 —— 模块必须在 launcher.main() 里真的被调用', () => {
  test('launcher 起服务前调用 ensureShellPath()', () => {
    const src = stripComments(readFileSync(join(SERVER, 'launcher.ts'), 'utf-8'));
    const start = src.indexOf('async function main()');
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("logger.info('Starting Pi HTTP Gateway", start);
    expect(end).toBeGreaterThan(start);
    const body = src.slice(start, end);
    expect(body).toContain('ensureShellPath()');
  });
});
