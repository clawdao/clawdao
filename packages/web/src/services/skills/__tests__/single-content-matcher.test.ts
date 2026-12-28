/**
 * single-content-matcher.test.ts —— plan 166 W0-5 的**单一机制**守卫。
 *
 * ## 它守什么
 *
 * W0-5 之前「按内容找文件」在渲染进程有**两份**实现（`grep.ts` / `code_search.ts`
 * 各自遍历 + 逐行匹配），而且 `code_search` 那份是**空桩**（恒零结果）。
 * 现在匹配**只有 sidecar `commands/fs.ts#searchContent` 一份**，两个 skill 委托它。
 *
 * ⇒ 这条守卫钉住：**两个 skill 文件里不许再出现本地逐行匹配循环**。
 * 少一条就等于允许第三份匹配实现悄悄长出来（coding-standards §10）。
 *
 * ## ⚠️ 静态扫描前必须剥注释
 *
 * 本仓已踩同款坑 3 次：守卫匹配到**注释里的字面量** ⇒ 假红 / 假绿。
 * `stripComments` 的实现与 sidecar 的 `__tests__/helpers/strip-comments.ts` 同源
 * （web 侧不能 import sidecar 包，所以这里自带一份）。
 *
 * ## 变异验证（2026-12-05 实跑）
 *
 * 往 `grep.ts` 里塞回一行 `content.split(/\r?\n/)` ⇒ 本守卫立即变红。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const skillsDir = join(here, '..');

/**
 * 去掉 `//` 行注释与块注释；**保留**字符串 / 模板串（里面的 `//` 不是注释），
 * 并保留换行（行号语义尽量保持）。
 */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let state: 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tpl' = 'code';
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (state === 'code') {
      if (c === '/' && next === '/') {
        state = 'line';
        i += 2;
        continue;
      }
      if (c === '/' && next === '*') {
        state = 'block';
        i += 2;
        continue;
      }
      if (c === "'") {
        state = 'sq';
        out += c;
        i += 1;
        continue;
      }
      if (c === '"') {
        state = 'dq';
        out += c;
        i += 1;
        continue;
      }
      if (c === '`') {
        state = 'tpl';
        out += c;
        i += 1;
        continue;
      }
      out += c;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code';
        out += c;
      }
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && next === '/') {
        state = 'code';
        i += 2;
        continue;
      }
      if (c === '\n') out += c;
      i += 1;
      continue;
    }
    out += c;
    if (state === 'sq' && c === "'") state = 'code';
    else if (state === 'dq' && c === '"') state = 'code';
    else if (state === 'tpl' && c === '`') state = 'code';
    i += 1;
  }
  return out;
}

function read(file: string): string {
  return stripComments(readFileSync(join(skillsDir, file), 'utf-8'));
}

const SKILL_FILES = ['grep.ts', 'code_search.ts'] as const;

/** 本地逐行匹配的指纹（剥注释后仍出现即违规）。 */
const FORBIDDEN: Array<{ name: string; re: RegExp }> = [
  // ⚠️ 这里的 `\\r` / `\\n` 必须是**源码里的字面反斜杠 + 字母**，
  //   不能写成 `\n`（那是正则里的「真实换行」）—— 写错的后果是这条守卫
  //   **永远匹配不到任何东西**（2026-12-05 实测：变异塞回 split(/\r?\n/) 仍然全绿）。
  { name: '按行切分 split(/\\r?\\n/)', re: /split\(\s*\/\\r\?\\n\// },
  { name: '字面行匹配 includes(needle)', re: /includes\(\s*needle\s*\)/ },
  { name: '正则行匹配 re.test(/regex.test(', re: /\b(re|regex)\.test\(/ },
  { name: '自己枚举文件 listFiles', re: /\blistFiles\b/ },
  { name: '自己读文件 readFile(', re: /\breadFile\(/ },
];

describe('⭐ 单一机制：按内容匹配只有 sidecar 一份', () => {
  for (const file of SKILL_FILES) {
    it(`${file} 里没有本地逐行匹配循环`, () => {
      const src = read(file);
      const hits = FORBIDDEN.filter((f) => f.re.test(src)).map((f) => f.name);
      expect(hits).toEqual([]);
    });

    it(`${file} 真的委托了 sidecar（import 了共享出口）`, () => {
      const src = read(file);
      expect(src).toMatch(/from '\.\.\/search\/contentSearch'/);
      expect(src).toMatch(/searchContent\(/);
    });
  }

  it('⭐ 剥注释 + 指纹正则本身有效（否则上面两条会假红/假绿）', () => {
    // ① 指纹必须能命中**真实代码**里的按行切分
    const inCode = stripComments('const lines = content.split(/\\r?\\n/);');
    expect(FORBIDDEN[0].re.test(inCode)).toBe(true);

    // ② 同样的字面量出现在**注释**里 ⇒ 剥掉后不许命中（否则假红）
    const inComment = stripComments(
      ['const a = 1; // content.split(/\\r?\\n/) 出现在行注释里', '/* includes(needle) 块注释 */'].join(
        '\n',
      ),
    );
    expect(FORBIDDEN[0].re.test(inComment)).toBe(false);
    expect(FORBIDDEN[1].re.test(inComment)).toBe(false);

    // ③ 代码本身不能被当注释剥掉
    expect(inComment).toContain('const a = 1;');

    // ④ 其余指纹同样能在真实代码上命中
    expect(FORBIDDEN[1].re.test('if (line.includes(needle)) {}')).toBe(true);
    expect(FORBIDDEN[2].re.test('if (re.test(line)) {}')).toBe(true);
    expect(FORBIDDEN[3].re.test('await transport.listFiles(root)')).toBe(true);
    expect(FORBIDDEN[4].re.test('await transport.readFile(p)')).toBe(true);
  });
});
