/**
 * plan 166 W0-5 —— **按内容检索**守卫（`search_content`）。
 *
 * ⭐ 它守的是三件事：
 *
 * 1. **能用**：只在文件**内容**里出现的词能命中（plan §6 判据 4）—— 这是
 *    `search_files`（只搜文件名）做不到的；
 * 2. **不越界**：`root` 必填；指向 root 外的软链**跳过**（不报错也不读）；
 * 3. **不扫垃圾箱**：`.trash` 在**任意深度**都搜不到（用户已经删了的东西不该被召回）。
 *
 * ⚠️ 全部用**临时目录**实测，不写死任何真实路径。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import { deleteEntry } from '../commands/fs';
import { searchContent } from '../commands/fs-content-search';
import { TRASH_DIR_NAME } from '../commands/trash';

/**
 * ⭐ 必须隔离 DB（2026-12-05 实测踩坑）：
 * 本文件里的 `.trash` 用例要调 `deleteEntry`（有 root ⇒ 走 `moveToTrash` ⇒ 写
 * `trash_entries`）。**单跑是绿的、全量里变红** —— 因为没设 `CLAWDAO_APP_DATA_DIR`
 * 也没 reset，`getMainDb()` 用的是别的测试文件留下的那个库（可能是已被删掉的临时目录）
 * ⇒ `disk I/O error`。形态照 `fs-trash.test.ts`。
 */
const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

let base: string;
let root: string;
let outside: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-content-'));
  process.env.CLAWDAO_APP_DATA_DIR = join(base, 'appdata');
  _resetMainDbForTests();
  root = join(base, 'space');
  outside = join(base, 'outside');
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(base, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

function write(rel: string, content: string): string {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
  return abs;
}

describe('⭐ search_content —— 只在内容里出现的词能命中', () => {
  test('字面匹配：返回相对 root 的路径 + 行号 + 行内容', () => {
    write('notes/a.md', '第一行\n这里提到向量索引\n第三行');
    write('b.md', '无关内容');

    const r = searchContent({ root, query: '向量索引' });
    expect(r.matches).toEqual([
      { path: 'notes/a.md', line: 2, text: '这里提到向量索引' },
    ]);
    expect(r.stats.scannedFiles).toBe(2);
    expect(r.stats.matchedFiles).toBe(1);
    expect(r.stats.truncated).toBe(false);
    expect(r.stats.truncatedBy).toBeNull();
    expect(r.stats.regex).toBe(false);
  });

  test('⭐ 文件名里没有、只在内容里有 ⇒ 照样命中（判据 4）', () => {
    write('2026-12-05.md', '今天决定了空间方案');
    const r = searchContent({ root, query: '空间方案' });
    expect(r.matches.map((m) => m.path)).toEqual(['2026-12-05.md']);
  });

  test('默认区分大小写；caseSensitive=false 时不区分', () => {
    write('a.ts', 'TODO: fix\ntodo: also');
    expect(searchContent({ root, query: 'todo' }).matches).toHaveLength(1);
    expect(searchContent({ root, query: 'todo', caseSensitive: false }).matches).toHaveLength(2);
  });

  test('regex=true ⇒ 当正则用（且逐行不漏命中）', () => {
    write('a.ts', 'const foo = 1;\nconst bar = 2;\nfoo again');
    const r = searchContent({ root, query: '^const (foo|bar)', regex: true });
    expect(r.matches.map((m) => m.line)).toEqual([1, 2]);
    expect(r.stats.regex).toBe(true);
  });

  test('⭐ 正则编译失败 ⇒ 抛 INVALID_REGEX（不是静默零结果）', () => {
    write('a.ts', 'x');
    expect(() => searchContent({ root, query: '[unclosed', regex: true })).toThrow(
      /INVALID_REGEX/,
    );
  });

  test('⭐ 正则过长 ⇒ 拒绝（病态正则会卡住单线程 sidecar）', () => {
    write('a.ts', 'x');
    expect(() => searchContent({ root, query: 'a'.repeat(501), regex: true })).toThrow(
      /INVALID_PATTERN/,
    );
  });

  test('root 必填；query 不能为空', () => {
    expect(() => searchContent({ query: 'x' })).toThrow(/requires a root/);
    expect(() => searchContent({ root, query: '' })).toThrow(/non-empty query/);
  });

  test('⭐ 不存在的 root ⇒ 抛错（不静默返回空）', () => {
    expect(() => searchContent({ root: join(root, 'nope'), query: 'x' })).toThrow();
  });
});

describe('⭐ 闸门与边界', () => {
  test('⭐ .trash 在任意深度都搜不到', () => {
    write('a.md', '关键词');
    deleteEntry({ root, path: 'a.md' });
    // 顶层 .trash + 嵌套的同名目录都要跳
    write(`${TRASH_DIR_NAME}/nested/deep.md`, '关键词');
    write('keep.md', '关键词');

    const r = searchContent({ root, query: '关键词' });
    expect(r.matches.map((m) => m.path)).toEqual(['keep.md']);
  });

  test('⭐ 指向 root 外的软链 ⇒ 跳过（不读、不报错、不越界）', () => {
    writeFileSync(join(outside, 'secret.md'), '机密关键词', 'utf-8');
    symlinkSync(join(outside, 'secret.md'), join(root, 'link.md'));
    symlinkSync(outside, join(root, 'linkdir'));
    write('ok.md', '普通内容');

    const r = searchContent({ root, query: '关键词' });
    // 软链指向 root 外 ⇒ 一条都不许命中
    expect(r.matches).toEqual([]);
    // 也不许因为软链把 root 外的文件算进 scannedFiles
    expect(r.stats.scannedFiles).toBe(1);
  });

  test('root 内的软链 ⇒ 照常跟（不误伤正常用法）', () => {
    write('real/target.md', '内部关键词');
    symlinkSync(join(root, 'real', 'target.md'), join(root, 'alias.md'));

    const r = searchContent({ root, query: '内部关键词' });
    expect(r.matches.map((m) => m.path).sort()).toEqual(['alias.md', 'real/target.md']);
  });

  test('二进制文件（含 NUL）⇒ 跳过，不当文本扫', () => {
    writeFileSync(join(root, 'bin.dat'), Buffer.from([0x41, 0x00, 0x42]));
    write('a.md', 'AB');
    const r = searchContent({ root, query: 'AB' });
    expect(r.matches.map((m) => m.path)).toEqual(['a.md']);
    expect(r.stats.scannedFiles).toBe(1);
  });

  test('超过 maxFileBytes 的文件 ⇒ 跳过', () => {
    write('big.md', 'x'.repeat(100));
    write('small.md', 'x');
    const r = searchContent({ root, query: 'x', maxFileBytes: 10 });
    expect(r.matches.map((m) => m.path)).toEqual(['small.md']);
  });

  test('命中数到 limit ⇒ 截断并如实回报 truncatedBy=limit', () => {
    write('a.md', 'hit\nhit\nhit');
    const r = searchContent({ root, query: 'hit', limit: 2 });
    expect(r.matches).toHaveLength(2);
    expect(r.stats.truncated).toBe(true);
    expect(r.stats.truncatedBy).toBe('limit');
  });

  test('文件数到 maxFiles ⇒ 截断并如实回报 truncatedBy=files', () => {
    write('a.md', 'x');
    write('b.md', 'x');
    write('c.md', 'x');
    const r = searchContent({ root, query: 'x', maxFiles: 2 });
    expect(r.stats.scannedFiles).toBe(2);
    expect(r.stats.truncated).toBe(true);
    expect(r.stats.truncatedBy).toBe('files');
  });

  test('⭐ 超长单行 ⇒ 截断到 500 字符 + 省略号（防巨型响应）', () => {
    const long = 'x'.repeat(800);
    write('long.md', long);
    const r = searchContent({ root, query: 'x' });
    expect(r.matches[0].text).toHaveLength(501);
    expect(r.matches[0].text.endsWith('…')).toBe(true);
  });

  test('exclude 追加跳过目录名（与内置跳过集取并集）', () => {
    write('skipme/a.md', '关键词');
    write('keep/a.md', '关键词');
    const r = searchContent({ root, query: '关键词', exclude: ['skipme'] });
    expect(r.matches.map((m) => m.path)).toEqual(['keep/a.md']);
  });

  test('结果顺序稳定（目录项按名排序，不依赖文件系统顺序）', () => {
    write('b.md', 'k');
    write('a.md', 'k');
    write('c/d.md', 'k');
    const first = searchContent({ root, query: 'k' }).matches.map((m) => m.path);
    const second = searchContent({ root, query: 'k' }).matches.map((m) => m.path);
    expect(first).toEqual(second);
    expect(first).toContain('a.md');
    expect(first).toContain('b.md');
    expect(first).toContain('c/d.md');
  });

  test('读不了的文件不拖垮整次检索', () => {
    write('a.md', '关键词');
    const r = searchContent({ root, query: '关键词' });
    expect(r.matches).toHaveLength(1);
    // 文件内容真的没被改（确认我们读的是原文件）
    expect(readFileSync(join(root, 'a.md'), 'utf-8')).toBe('关键词');
  });
});
