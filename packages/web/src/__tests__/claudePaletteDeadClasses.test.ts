/**
 * __tests__/claudePaletteDeadClasses.test.ts — v1.0.33 / plan 077
 *
 * ⭐ **死类守卫**：源码里用到的每一个 `*-claude-*` 工具类，
 *   都必须在 `tailwind.config.js` 的 `claude` 调色板里**有对应键**。
 *
 * ── 为什么要这条门禁 ─────────────────────────────────────────────────
 *   v1.0.33 取证发现：`text-claude-textTertiary` 这个类
 *   **在调色板里根本不存在** ⇒ Tailwind 不生成它 ⇒
 *   样式**静默落空**（文字继承父色，看起来「不淡」）。
 *   ⇒ 全仓 **162 处 / 60 个文件**用它 ⇒ 视觉层级整体失真，
 *   而且**没有任何报错**（这正是「静默缺口」的典型形态）。
 *
 *   同批扫描还发现另外 9 个死类（`blue` / `textMuted` / `error` /
 *   `warning` / `errorSoft` / `bgPrimary` / `bgSecondary` /
 *   `accentSoft` / `surfaceSecondary`）⇒ 已一次性补齐/改正。
 *
 * ── 这条门禁守的是「类别」不是「个案」───────────────────────────────
 *   以后任何新写的 `text-claude-xxx`（调色板里没有的）⇒ CI 立刻红。
 *
 * ⭐ 量具自证：把调色板里某个键删掉 ⇒ 本测试必须变红（见 plan 077 §6）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = process.cwd(); // packages/web
const CONFIG = join(ROOT, 'tailwind.config.js');
const SRC = join(ROOT, 'src');

/** 剥注释 —— 注释里出现的类名不是「用法」。 */
const stripComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

/** 取出 `claude: { … }` 这一层的键（深度 1）。 */
function paletteKeys(): Set<string> {
  const cfg = readFileSync(CONFIG, 'utf-8');
  const start = cfg.indexOf('claude: {');
  expect(start, 'tailwind.config.js 里找不到 claude 调色板').toBeGreaterThan(-1);
  let depth = 0;
  let end = -1;
  for (let i = start + 'claude:'.length; i < cfg.length; i += 1) {
    if (cfg[i] === '{') depth += 1;
    else if (cfg[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  expect(end, 'claude 调色板的大括号没配平').toBeGreaterThan(start);

  const block = cfg.slice(start, end + 1);
  const keys = new Set<string>();
  let d = 0;
  for (const rawLine of block.split('\n')) {
    const line = rawLine.replace(/\/\/.*$/, '');
    const trimmed = line.trim();
    if (d === 1) {
      const m = /^([A-Za-z][A-Za-z0-9_]*)\s*:/.exec(trimmed);
      if (m) keys.add(m[1]);
    }
    // 深度更新（只看 { } 计数，忽略字符串里的）
    for (const ch of line) {
      if (ch === '{') d += 1;
      else if (ch === '}') d -= 1;
    }
  }
  return keys;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe('claude 调色板 · 死类守卫', () => {
  it('⭐ 源码里用到的每个 claude-* 类都能在调色板里找到对应键', () => {
    const keys = paletteKeys();
    expect(keys.size, '调色板解析失败（一个键都没读出来）').toBeGreaterThan(10);

    const used = new Map<string, Set<string>>();
    for (const file of walk(SRC)) {
      const src = stripComments(readFileSync(file, 'utf-8'));
      // `-claude-<key>`（含 dark: 前缀与 /透明度 后缀）
      for (const m of src.matchAll(/-claude-([A-Za-z][A-Za-z0-9_]*)/g)) {
        const key = m[1];
        if (!used.has(key)) used.set(key, new Set());
        // ⚠️ 仓库相对路径必须归一到 POSIX（Windows 上 path.relative 给
        //   `src\a.ts`）—— 否则断言字面量在 Windows 上恒不命中
        //   （见 src/__tests__/testPortabilityHazards.test.ts 规则 C）。
        used.get(key)!.add(relative(ROOT, file).split(sep).join('/'));
      }
    }

    const dead = [...used.entries()]
      .filter(([key]) => !keys.has(key))
      .map(([key, files]) => `${key}（${[...files].slice(0, 3).join(', ')}…）`);

    expect(
      dead,
      `❌ 发现 ${dead.length} 个**死类**（调色板里没有 ⇒ Tailwind 不生成 ⇒ 样式静默落空）：\n`
      + `  · ${dead.join('\n  · ')}\n\n`
      + '修法：① 调色板补键（tailwind.config.js 的 `claude` 调色板）；'
      + '② 或把用法改成已有键。**不要**只改这一处 —— 全仓同类问题一起清。',
    ).toEqual([]);
  });

  it('⭐ 调色板的关键键都存在（改名/删键会立刻红）', () => {
    const keys = paletteKeys();
    for (const key of [
      'bg', 'surface', 'surfaceInset', 'text', 'textSecondary',
      // v1.0.33 / plan 077 补齐的「死类」——
      'textTertiary', 'textMuted', 'error', 'errorSoft', 'warning', 'blue',
      'darkTextTertiary', 'darkTextMuted', 'darkError', 'darkWarning',
    ]) {
      expect(keys.has(key), `调色板缺「${key}」⇒ 用到它的类全部落空`).toBe(true);
    }
  });
});
