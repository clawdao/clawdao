/**
 * plan 076 W6 —— **包根解析**的守卫。
 *
 * ## 它守什么（一次真实的坑）
 *
 * `launcher.ts` 原来这样算包根：
 *
 * ```ts
 * const PKG_ROOT = resolvePath(import.meta.dir, '..', '..');
 * ```
 *
 * ⭐ 这个写法**只在源码形态成立**（`src/server/launcher.ts` ⇒ `../..` = 包根）。
 * 而桌面端跑的是**打包产物** `bin/launcher.js`
 * ⇒ `import.meta.dir` = `<资源目录>/bin` ⇒ `../..` = **资源目录的上一级**
 * ⇒ `<上一级>/web/` 不存在 ⇒ **内嵌 gateway 永远 503（没有前端）**。
 *
 * ⭐ 实测证据：新构建的 ClawDao.app 启动后
 * `[GatewayFrontend] gateway :5291 没在发前端 ⇒ 保留打包的 dist（不切换）`
 * 且 `GET /` 返回 **503**（而资源目录里 `web/index.html` 明明存在）。
 *
 * ⇒ 修法：用 `resolvePackageRoot()`（**按 `manifest.json` 向上找**）
 *   ⇒ 源码形态 / bundle 形态 / npm 安装形态**三种都对**。
 *
 * ## 两条断言
 *
 * ① 静态：`launcher.ts` **不许**再用 `import.meta.dir` + 固定层数 `..` 算包根。
 * ② 行为：`resolvePackageRoot()` 必须指到一个**有 `manifest.json`** 的目录，
 *    且 `resolveWebDist()` 在它下面能找到前端。
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

import { resolvePackageRoot } from '../schema';
import { resolveWebDist } from '../static';

const LAUNCHER = join(import.meta.dir, '..', 'launcher.ts');

/**
 * ⭐ 把注释替换成**等长空格**（偏移不变）⇒ 扫描只看到**代码**。
 *
 * ⭐ 为什么必须做：launcher.ts 里那段「为什么不能用 `import.meta.dir`」的
 * **说明注释**本身就写着 `import.meta.dir` ⇒ 不剥注释的话守卫会**被注释击中**
 * （实测踩过一次：守卫报红，而代码里其实没有这个写法了）。
 */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let state: 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tpl' = 'code';
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src.slice(i, i + 2);
    if (state === 'code') {
      if (c2 === '//') {
        out += '  ';
        i += 2;
        state = 'line';
        continue;
      }
      if (c2 === '/*') {
        out += '  ';
        i += 2;
        state = 'block';
        continue;
      }
      if (c === "'" || c === '"' || c === '`') {
        out += c;
        i += 1;
        state = c === "'" ? 'sq' : c === '"' ? 'dq' : 'tpl';
        continue;
      }
      out += c;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        out += c;
        i += 1;
        state = 'code';
        continue;
      }
      out += ' ';
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (c2 === '*/') {
        out += '  ';
        i += 2;
        state = 'code';
        continue;
      }
      out += c === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    if (c === '\\') {
      out += '  ';
      i += 2;
      continue;
    }
    if (
      (state === 'sq' && c === "'") ||
      (state === 'dq' && c === '"') ||
      (state === 'tpl' && c === '`')
    ) {
      out += c;
      i += 1;
      state = 'code';
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

describe('包根解析（plan 076 W6）', () => {
  test('① ⭐ launcher 不许用 `import.meta.dir` + 固定层数 `..` 算包根', () => {
    // ⭐ 只扫**代码**（注释里的说明文字不算）
    const src = stripComments(readFileSync(LAUNCHER, 'utf-8'));
    const bad = src.match(/import\.meta\.dir[^;\n]*(\.\.[^;\n]*){1,}/g);
    expect(bad).toBeNull();
  });

  test('① ⭐ launcher 必须用 resolvePackageRoot()', () => {
    const src = readFileSync(LAUNCHER, 'utf-8');
    expect(src).toContain('resolvePackageRoot()');
  });

  test('② resolvePackageRoot() 指向一个**有 manifest.json** 的目录', () => {
    const root = resolvePackageRoot();
    expect(existsSync(join(root, 'manifest.json'))).toBe(true);
  });

  test('② resolveWebDist() 在包根下能找到前端产物', () => {
    const root = resolvePackageRoot();
    const dist = resolveWebDist(root);
    // ⭐ 源码形态下前端产物在 `<包根>/web/`（由 `yarn build:web` 拷进去）
    expect(dist).not.toBeNull();
    expect(existsSync(join(dist!, 'index.html'))).toBe(true);
  });

  test('② ⭐ 不带 hint 的路径解析不能靠「猜几层」⇒ 找不到时必须返回 null（不瞎指）', () => {
    // 一个**不含** manifest.json 的目录 ⇒ 必须返回 null，而不是瞎猜
    expect(resolveWebDist('/tmp')).toBeNull();
  });
});
