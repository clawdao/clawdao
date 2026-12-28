/**
 * ⭐⭐⭐ **版本号不许写死**守卫（v1.0.37）。
 *
 * ## 背景（实测偏差）
 *
 * `packages/clawdao/src/cli/index.ts` 曾写着 `const VERSION = '1.0.34'` ——
 * 从 v1.0.35 到 v1.0.37 **三次发版都没更新** ⇒ `clawdao version` 报的是
 * 三个版本之前的号（npm 消费者装的是 1.0.37，CLI 说 1.0.34）。
 *
 * ## 不变式
 *
 * 1. ⭐ **版本号只有一个出处**：`src/package-info.ts::getPackageVersion()`
 *    （读本库自己的 package.json）—— server 的 `get_app_version` 与 CLI 共用。
 * 2. ⭐ CLI 打印的版本号 **必须等于** package.json 的 `version`。
 * 3. ⭐ CLI 源码里**不许**再出现写死的版本字面量（防回归）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

import { main } from '../index';
import { getPackageVersion, resolvePackageRoot } from '../../package-info';

const PKG_ROOT = resolvePackageRoot();
const PKG_JSON = JSON.parse(
  readFileSync(join(PKG_ROOT, 'package.json'), 'utf-8'),
) as { version?: string };
/** 本库自己的版本号（真值）。 */
const LIB_VERSION = PKG_JSON.version ?? '';

const realLog = console.log;
let out: string[] = [];

beforeEach(() => {
  out = [];
  console.log = (...args: unknown[]) => {
    out.push(args.map(String).join(' '));
  };
});

afterEach(() => {
  console.log = realLog;
});

/** 抹掉注释（等长替换 ⇒ 偏移不变）—— 只看代码。 */
function codeOnly(src: string): string {
  let result = src.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length));
  result = result.replace(/^\s*\/\/.*$/gm, (m) => ' '.repeat(m.length));
  return result;
}

describe('CLI 版本号 —— 与库版本同步，绝不写死', () => {
  test('① getPackageVersion() === package.json 的 version（唯一真值）', () => {
    expect(getPackageVersion()).toBe(LIB_VERSION);
    // ⭐ '0.0.0' 是「没读到」的哨兵，不是版本号
    expect(getPackageVersion()).not.toBe('0.0.0');
    // 形状必须是 x.y.z（前端「关于」面板直接显示它）
    expect(getPackageVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  test('② ⭐ `clawdao version` 打印的就是库版本', async () => {
    const code = await main(['node', 'clawdao', 'version']);
    expect(code).toBe(0);
    expect(out.join('\n').trim()).toBe(LIB_VERSION);
  });

  test('③ ⭐ `clawdao version --json` 的 version 字段 === 库版本', async () => {
    const code = await main(['node', 'clawdao', 'version', '--json']);
    expect(code).toBe(0);
    const parsed = JSON.parse(out.join('\n').trim()) as { name: string; version: string };
    expect(parsed.version).toBe(LIB_VERSION);
    expect(parsed.name).toBe('@clawdao/clawdao');
  });

  test('④ ⭐ CLI 源码里不许有写死的版本号（防回归）', () => {
    const src = readFileSync(join(PKG_ROOT, 'src', 'cli', 'index.ts'), 'utf-8');
    // ⭐ 先剥注释再匹配（注释里提到具体版本号是允许的 —— 那不是写死）
    expect(codeOnly(src)).not.toMatch(/VERSION\s*=\s*['"]\d+\.\d+\.\d+/);
  });

  test('⑤ ⭐ server 的 get_app_version 与 CLI 是同一个值', async () => {
    const { getAppVersion } = await import('../../server/commands/host-info');
    expect(getAppVersion()).toBe(getPackageVersion());
    expect(getAppVersion()).toBe(LIB_VERSION);
  });
});
