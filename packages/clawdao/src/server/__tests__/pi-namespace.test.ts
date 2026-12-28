/**
 * __tests__/pi-namespace.test.ts —— v1.0.37 / plan 163
 *
 * **禁第三方项目命名空间**（global-dev-rules §7）的静态守卫。
 *
 * ── 为什么要有这条守卫（真机 bug 的副产品）─────────────────────────────
 *
 * 2026-12-01 修「桌面端装亿检链MCP 报 Executable not found」时，发现
 * `packages/clawdao/src/server/extensions/select-tenant.ts` 里**混进了一行**：
 *
 * ```ts
 * import type { ExtensionAPI } from '@mariozechner/pi-coding-agent';  // ❌ 旧包名
 * ```
 *
 * 仓内其余 42 处都用 `@earendil-works/pi-coding-agent`（Pi SDK 的正式坐标）
 * ⇒ 这行是**漏网的旧包名**。后果不止「不好看」：
 *
 * - 包名对不上 ⇒ `pi.registerTool()` 的回调参数**拿不到上下文类型**
 *   ⇒ 该文件 5 处 `TS7006`（隐式 any）。
 * - 而仓内 **`tsc` 进 build** ⇒ 类型错误**卡发版** ⇒ 这类残留会挡住发版。
 *
 * ⇒ 光修掉不够：得有一条守卫盯着，否则下一个人还会写回去。
 *
 * ── 判据 ──────────────────────────────────────────────────────────────
 *
 * `packages/clawdao/src/**` 的**代码**里（注释已剥）不许出现 `@mariozechner/`。
 *
 * ⚠️ **必须先剥注释**（用共享 helper `helpers/strip-comments.ts`）：
 *   本文件与被扫文件里都有「解释这个坑」的说明注释，里面**写着**那个旧包名
 *   ⇒ 不剥注释的话守卫会被注释击中 ⇒ 恒红（仓内已踩同款坑 3 次）。
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { stripComments } from './helpers/strip-comments';

/** 被扫根目录：`packages/clawdao/src`。 */
const SRC_ROOT = join(import.meta.dir, '..');

/** 递归收集源文件（跳过 `__tests__` —— 守卫的用例本身会提到那个包名）。 */
function collectSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      collectSourceFiles(full, acc);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!/\.(ts|tsx|mjs)$/.test(entry.name)) continue;
    acc.push(full);
  }
  return acc;
}

describe('⭐ 第三方项目命名空间守卫（global-dev-rules §7）', () => {
  test('packages/clawdao/src 的代码里不许出现 `@mariozechner/`（旧 Pi SDK 包名）', () => {
    const files = collectSourceFiles(SRC_ROOT);
    expect(files.length).toBeGreaterThan(0);

    const offenders: string[] = [];
    for (const file of files) {
      const code = stripComments(readFileSync(file, 'utf-8'));
      if (code.includes('@mariozechner/')) offenders.push(file);
    }

    // ⭐ 报错时把文件名带出来（否则下一个人还得自己找）。
    expect(
      offenders,
      `这些文件在代码里 import 了第三方项目命名空间 @mariozechner/*：\n${offenders.join('\n')}\n` +
        `⇒ 请改用 @earendil-works/pi-*（global-dev-rules §7）`,
    ).toEqual([]);
  });

  test('凡 import pi-coding-agent 的，都必须来自 @earendil-works（不许别的坐标）', () => {
    const files = collectSourceFiles(SRC_ROOT);
    const offenders: string[] = [];
    for (const file of files) {
      const code = stripComments(readFileSync(file, 'utf-8'));
      // 抓 `from 'xxx'` 形式里，模块名以 `pi-coding-agent` 结尾的那些。
      const matches = code.match(/from\s+['"][^'"]*pi-coding-agent['"]/g) ?? [];
      for (const m of matches) {
        if (!m.includes('@earendil-works/')) offenders.push(`${file}: ${m}`);
      }
    }
    expect(offenders, offenders.join('\n')).toEqual([]);
  });
});
