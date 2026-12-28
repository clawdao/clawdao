/**
 * 守卫：`packages/web/src` 的**生产源码**里不许出现 CommonJS 的 `require()`。
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────────────
 * v1.0.34 真机错误（指纹 E3-1wcmljm）：
 *   `ReferenceError: Can't find variable: require`
 *   @ `assets/index-BV_1-W43.js`
 *
 * 根因：`main.tsx` 的 CSP 审计函数用 `require('@/services/tauri')` 做懒加载。
 * 源码在 vitest（Node，CJS 可用）与 tsc 下都**不报错**，甚至 eslint 用
 * `no-require-imports` 豁免也放行了；但 Vite 打出来的是**纯 ESM**，Tauri
 * webview 里没有 `require` 这个绑定 ⇒ 第一条 `securitypolicyviolation`
 * 事件到达时必抛，CSP 审计一条都记不上。
 *
 * ⇒ 这类问题**不在构建期暴露**，只能靠源码级守卫。测试文件允许用 `require`
 *   （Node 环境），所以只扫非测试源码。
 *
 * ⭐ 判据先剥注释：本仓已三次踩过「守卫读到自己注释里的示例 ⇒ 恒绿/恒红」
 *   （Δ155 / Δ164 / fix-39 M5）。这里复用唯一实现 `stripSourceComments`。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { stripSourceComments } from '../test-utils/stripSourceComments';

const ROOT = path.resolve(__dirname, '../..'); // packages/web
const SRC = path.join(ROOT, 'src');

/** 生产源码的文件名判据（测试文件跑在 Node 里，允许 require）。 */
function isProductionSource(file: string): boolean {
  if (!/\.(ts|tsx)$/.test(file)) return false;
  if (/\.test\.(ts|tsx)$/.test(file)) return false;
  if (/\.spec\.(ts|tsx)$/.test(file)) return false;
  return true;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) {
      if (name === '__tests__' || name === 'node_modules') continue;
      walk(abs, out);
      continue;
    }
    if (isProductionSource(name)) out.push(abs);
  }
  return out;
}

/**
 * 在一段**已剥注释**的源码里找 `require(` 调用点。
 *
 * 注意保留字符串字面量（`stripSourceComments` 的契约）⇒ 字符串里出现
 * `require(` 也会被算作违规。这是有意的：生产源码里没有这种字符串，
 * 而「字符串里恰好有」比漏报安全。
 *
 * ⚠️ 不匹配 `import('./x')` / `foo.require(`：`\b` 已排除前一个字符是单词的
 * 情况，再显式排除属性访问的 `.` 与 `$`。
 *
 * ⚠️ **不能用 lookbehind**（`(?<!...)`）：Safari < 16.4 在**解析期**就抛
 * `SyntaxError`，模块加载即崩 —— 本仓 `legacy-regex-safety.test.ts` 专门
 * 守着这条。所以这里用「匹配后看前一个字符」的写法。
 */
const REQUIRE_CALL = /\brequire\s*\(/g;

function findRequireCalls(source: string): string[] {
  const hits: string[] = [];
  const stripped = stripSourceComments(source);
  stripped.split('\n').forEach((line, index) => {
    REQUIRE_CALL.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = REQUIRE_CALL.exec(line)) !== null) {
      const before = match.index > 0 ? line[match.index - 1] : '';
      if (before === '.' || before === '$' || /\w/.test(before)) continue;
      hits.push(`L${index + 1}: ${line.trim()}`);
      break;
    }
  });
  return hits;
}

describe('web 生产源码不许用 CommonJS require', () => {
  it('判据本身有在场对照：坏例子必须报、注释里的示例不许报', () => {
    // 正例：真的 require 调用
    expect(findRequireCalls("const mod = require('./x');\n")).toHaveLength(1);
    expect(findRequireCalls("const t = require('@/services/tauri');\n")).toHaveLength(1);

    // 反例：只有注释里提到 require（否则守卫会被自己的文档判红）
    expect(findRequireCalls("// 历史上的 require('x') 已经删掉\n")).toHaveLength(0);
    expect(findRequireCalls("/* require('x') */\n")).toHaveLength(0);

    // 反例：ESM 动态 import / 属性访问不是 CJS require
    expect(findRequireCalls("const m = await import('./x');\n")).toHaveLength(0);
    expect(findRequireCalls('mod.require("x");\n')).toHaveLength(0);
  });

  it('packages/web/src 的生产源码零 require', () => {
    const violations: string[] = [];
    for (const abs of walk(SRC)) {
      const rel = path.relative(ROOT, abs).split(path.sep).join('/');
      const hits = findRequireCalls(readFileSync(abs, 'utf8').replace(/\r\n/g, '\n'));
      for (const hit of hits) violations.push(`${rel} ${hit}`);
    }
    expect(
      violations,
      `生产源码在 Tauri webview 的纯 ESM 里没有 require 绑定：\n${violations.join('\n')}`,
    ).toEqual([]);
  });
});
