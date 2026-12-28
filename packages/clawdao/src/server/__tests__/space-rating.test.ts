/**
 * plan 166 W2-3 / W2-4 —— **评价信号 + 成稿冻结**守卫。
 *
 * ## 它守的是五件事
 *
 * 1. **成稿判定只有一处**（`deriveSpaceMaturity` 纯函数）—— 两个信号都来自用户：
 *    手动评价 `rating` 与 frontmatter `status: final`；
 * 2. **重新索引绝不冲掉用户评价** —— `rating` 不在索引扫描的列清单里；
 * 3. **`maturity` 是派生值，永远不落库** —— 索引扫描的 SQL 里不许出现这一列，
 *    且实测该列恒为 `NULL`（否则增量表里的存量行永远补不上，见 migration 176 表头）；
 * 4. **成稿冻结在工具层强制**（W2-7 明写「不靠提示词自觉」）—— `space_write`
 *    覆盖成稿文件被拒，且文件内容一个字节都没变；
 * 5. **没进索引 ⇒ 如实回报**（`space_file_rating` 返回 `indexed: false` 不抛；
 *    `space_rate_file` 抛可读错误，不凭空造一行没有内容的索引记录）。
 *
 * ⚠️ 本文件**自带 DB 隔离**（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import { spaceSetRoot } from '../commands/space';
import { spaceIndexScan } from '../commands/space-index';
import {
  deriveSpaceMaturity,
  SPACE_RATINGS,
  spaceFileRating,
  spaceRateFile,
} from '../commands/space-rating';
import { SPACE_TOOL_EXECUTORS } from '../extensions/space-tools';
import { searchContent } from '../commands/fs-content-search';
import { stripComments } from './helpers/strip-comments';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;
let root: string;

function write(rel: string, content: string): string {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
  return abs;
}

/** 调工具 execute，拿到文本与 isError。 */
async function call(name: string, params: unknown): Promise<{ text: string; isError: boolean }> {
  const res = (await SPACE_TOOL_EXECUTORS[name](params)) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  return { text: res.content[0].text, isError: res.isError === true };
}

/** 直接读 `maturity` 列（**故意绕过派生函数** —— 守卫要证明这一列没人写）。 */
function rawMaturity(rel: string): string | null {
  const row = getMainDb()
    .prepare('SELECT maturity FROM kb_file_index WHERE root_path = ? AND file_path = ?')
    .get(root, rel) as { maturity: string | null } | undefined;
  return row?.maturity ?? null;
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-space-rating-'));
  process.env.CLAWDAO_APP_DATA_DIR = join(base, 'appdata');
  _resetMainDbForTests();
  root = join(base, 'space');
  mkdirSync(root, { recursive: true });
  spaceSetRoot({ rootPath: root });
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(base, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

describe('⭐ 成稿判定（唯一实现 deriveSpaceMaturity）', () => {
  test('① 手动标成稿 ⇒ final', () => {
    expect(deriveSpaceMaturity('final', null)).toBe('final');
    // 两个信号任一成立即可
    expect(deriveSpaceMaturity('final', 'draft')).toBe('final');
  });

  test('② frontmatter status: final ⇒ final（大小写 / 引号 / 空白都认）', () => {
    expect(deriveSpaceMaturity(null, 'final')).toBe('final');
    expect(deriveSpaceMaturity(null, 'FINAL')).toBe('final');
    expect(deriveSpaceMaturity(null, ' Final ')).toBe('final');
    expect(deriveSpaceMaturity('useful', 'final')).toBe('final');
  });

  test('③ useful ⇒ reviewed；useless / 没评过 ⇒ draft', () => {
    expect(deriveSpaceMaturity('useful', null)).toBe('reviewed');
    // ⭐ useless **不是**成稿也不是 reviewed —— 它是垃圾箱建议的强信号
    expect(deriveSpaceMaturity('useless', null)).toBe('draft');
    expect(deriveSpaceMaturity(null, null)).toBe('draft');
    expect(deriveSpaceMaturity(undefined, undefined)).toBe('draft');
    expect(deriveSpaceMaturity('', '')).toBe('draft');
  });

  test('④ 别的 frontmatter status 不算成稿', () => {
    expect(deriveSpaceMaturity(null, 'draft')).toBe('draft');
    expect(deriveSpaceMaturity(null, 'wip')).toBe('draft');
    // 「finalize」不是「final」—— 判定是全等，不是 includes
    expect(deriveSpaceMaturity(null, 'finalize')).toBe('draft');
  });

  test('⑤ 评价取值白名单就三个', () => {
    expect([...SPACE_RATINGS]).toEqual(['useful', 'useless', 'final']);
  });
});

describe('⭐ 索引抓到 frontmatter status', () => {
  test('① status: final 被解析并落库 ⇒ 派生为成稿', () => {
    write('a.md', '---\nstatus: final\n---\n正文');
    spaceIndexScan();
    const r = spaceFileRating({ filePath: 'a.md' });
    expect(r.indexed).toBe(true);
    expect(r.frontmatterStatus).toBe('final');
    expect(r.rating).toBeNull();
    expect(r.maturity).toBe('final');
  });

  test('② 没有 frontmatter / 没有 status ⇒ null', () => {
    write('b.md', '# 标题\n正文');
    write('c.md', '---\ntags: [x]\n---\n正文');
    spaceIndexScan();
    expect(spaceFileRating({ filePath: 'b.md' }).frontmatterStatus).toBeNull();
    expect(spaceFileRating({ filePath: 'c.md' }).frontmatterStatus).toBeNull();
    expect(spaceFileRating({ filePath: 'b.md' }).maturity).toBe('draft');
  });

  test('③ status 大写 / 带引号也归一成小写', () => {
    write('d.md', '---\nstatus: "FINAL"\n---\n正文');
    spaceIndexScan();
    const r = spaceFileRating({ filePath: 'd.md' });
    expect(r.frontmatterStatus).toBe('final');
    expect(r.maturity).toBe('final');
  });

  test('④ 代码围栏里的 status 不算（不是 frontmatter）', () => {
    write('e.md', '```\n---\nstatus: final\n---\n```\n正文');
    spaceIndexScan();
    expect(spaceFileRating({ filePath: 'e.md' }).frontmatterStatus).toBeNull();
  });
});

describe('⭐ space_rate_file（rating 的唯一写点）', () => {
  test('① 三个评价都能写，且派生 maturity 跟着变', () => {
    write('a.md', '正文');
    spaceIndexScan();
    expect(spaceRateFile({ filePath: 'a.md', rating: 'useful' }).maturity).toBe('reviewed');
    expect(spaceRateFile({ filePath: 'a.md', rating: 'useless' }).maturity).toBe('draft');
    expect(spaceRateFile({ filePath: 'a.md', rating: 'final' }).maturity).toBe('final');
  });

  test('② rating 传 null ⇒ 清除评价（回到 draft）', () => {
    write('a.md', '正文');
    spaceIndexScan();
    spaceRateFile({ filePath: 'a.md', rating: 'final' });
    const cleared = spaceRateFile({ filePath: 'a.md', rating: null });
    expect(cleared.rating).toBeNull();
    expect(cleared.maturity).toBe('draft');
  });

  test('③ 非法取值抛错（不静默忽略）', () => {
    write('a.md', '正文');
    spaceIndexScan();
    expect(() => spaceRateFile({ filePath: 'a.md', rating: 'great' })).toThrow(/rating 必须是/);
    expect(() => spaceRateFile({ filePath: 'a.md', rating: 1 })).toThrow(/rating 必须是/);
    expect(() => spaceRateFile({ filePath: 'a.md' })).toThrow(/rating 必须是/);
  });

  test('④ 没进索引 ⇒ 抛可读错误（不凭空造索引行）', () => {
    write('a.md', '正文');
    // 故意不扫描
    expect(() => spaceRateFile({ filePath: 'a.md', rating: 'final' })).toThrow(/还没进索引/);
  });

  test('⑤ 越界路径被拒（复用 space-links 的同一份归一）', () => {
    write('a.md', '正文');
    spaceIndexScan();
    expect(() => spaceRateFile({ filePath: '../outside.md', rating: 'final' })).toThrow(/越出空间根/);
    expect(() => spaceRateFile({ filePath: '/etc/passwd', rating: 'final' })).toThrow(/空间根之内/);
  });

  test('⑥ 绝对路径（真的在根内）也接受', () => {
    const abs = write('a.md', '正文');
    spaceIndexScan();
    expect(spaceRateFile({ filePath: abs, rating: 'final' }).filePath).toBe('a.md');
  });

  test('⑦ ⭐ 重新索引**不冲掉**用户评价', () => {
    const abs = write('a.md', '正文');
    spaceIndexScan();
    spaceRateFile({ filePath: 'a.md', rating: 'useful' });

    // 改内容 + 强制让 (size, mtime) 都变 ⇒ 一定会重新解析并 UPSERT
    writeFileSync(abs, '正文改过了，内容更长一些', 'utf-8');
    const scan = spaceIndexScan();
    expect(scan.indexed).toBeGreaterThanOrEqual(1);

    const after = spaceFileRating({ filePath: 'a.md' });
    expect(after.rating).toBe('useful');
    expect(after.maturity).toBe('reviewed');
  });
});

describe('⭐ maturity 是派生值，不落库', () => {
  test('① 评价成稿后，maturity 列仍然是 NULL', () => {
    write('a.md', '正文');
    spaceIndexScan();
    spaceRateFile({ filePath: 'a.md', rating: 'final' });
    expect(rawMaturity('a.md')).toBeNull();
    // 派生值照常算得出来
    expect(spaceFileRating({ filePath: 'a.md' }).maturity).toBe('final');
  });

  test('② frontmatter 成稿后，maturity 列仍然是 NULL', () => {
    write('a.md', '---\nstatus: final\n---\n正文');
    spaceIndexScan();
    expect(rawMaturity('a.md')).toBeNull();
    expect(spaceFileRating({ filePath: 'a.md' }).maturity).toBe('final');
  });

  test('③ ⭐ 索引扫描的 UPSERT 语句里**没有** maturity / rating 两列（读源码，剥注释）', () => {
    const src = stripComments(
      readFileSync(join(import.meta.dir, '..', 'commands', 'space-index.ts'), 'utf-8'),
    );
    const at = src.indexOf('INSERT INTO kb_file_index');
    expect(at).toBeGreaterThan(-1);
    const stmt = src.slice(at, at + 800);
    expect(stmt).toContain('frontmatter_status');
    expect(stmt).not.toContain('maturity');
    expect(stmt).not.toContain('rating');
  });

  test('④ ⭐ 评价模块的写语句只动 rating 一列', () => {
    const src = stripComments(
      readFileSync(join(import.meta.dir, '..', 'commands', 'space-rating.ts'), 'utf-8'),
    );
    expect(src).toContain('UPDATE kb_file_index SET rating = ?');
    // 没有任何一条语句写 maturity
    expect(src).not.toMatch(/UPDATE\s+kb_file_index[\s\S]{0,120}?maturity/);
    expect(src).not.toMatch(/INSERT\s+INTO\s+kb_file_index/);
  });

  test('⑤ 自测：剥注释有效（注释里的 maturity 不算代码）', () => {
    const sample = "// UPDATE kb_file_index SET maturity = ?\nconst real = 'rating';";
    const stripped = stripComments(sample);
    expect(stripped).not.toContain('maturity');
    expect(stripped).toContain("const real = 'rating';");
  });
});

describe('⭐ space_file_rating（读）', () => {
  test('① 没进索引 ⇒ indexed:false，**不抛**', () => {
    write('a.md', '正文');
    const r = spaceFileRating({ filePath: 'a.md' });
    expect(r.indexed).toBe(false);
    expect(r.rating).toBeNull();
    expect(r.maturity).toBe('draft');
    expect(r.filePath).toBe('a.md');
  });

  test('② 路径归一：绝对路径 / `./` / 反斜杠都认', () => {
    const abs = write('sub/a.md', '正文');
    spaceIndexScan();
    expect(spaceFileRating({ filePath: abs }).indexed).toBe(true);
    expect(spaceFileRating({ filePath: './sub/a.md' }).filePath).toBe('sub/a.md');
    expect(spaceFileRating({ filePath: 'sub\\a.md' }).filePath).toBe('sub/a.md');
  });

  test('③ 越界照旧抛错（读也是同一份边界）', () => {
    expect(() => spaceFileRating({ filePath: '../x.md' })).toThrow(/越出空间根/);
  });
});

describe('⭐ 检索排序加权（plan §2.2「评价用途①」）', () => {
  /** 造三个都命中「要点」的文件，按字母序 a < b < c（未加权时的自然顺序）。 */
  function seed(): void {
    write('a.md', '要点 A');
    write('b.md', '要点 B');
    write('c.md', '要点 C');
    spaceIndexScan();
  }

  test('① 默认不加权 ⇒ 顺序与 W0-5 契约一致（既有调用方逐字不变）', () => {
    seed();
    spaceRateFile({ filePath: 'c.md', rating: 'final' });
    const r = searchContent({ root, query: '要点', limit: 50 });
    expect(r.matches.map((m) => m.path)).toEqual(['a.md', 'b.md', 'c.md']);
  });

  test('② boostRated ⇒ 成稿排最前、useless 排最后', () => {
    seed();
    spaceRateFile({ filePath: 'c.md', rating: 'final' });
    spaceRateFile({ filePath: 'a.md', rating: 'useless' });
    const r = searchContent({ root, query: '要点', limit: 50, boostRated: true });
    expect(r.matches.map((m) => m.path)).toEqual(['c.md', 'b.md', 'a.md']);
  });

  test('③ useful 排在没评过的前面，但排在成稿后面', () => {
    seed();
    spaceRateFile({ filePath: 'a.md', rating: 'useful' });
    spaceRateFile({ filePath: 'b.md', rating: 'final' });
    const r = searchContent({ root, query: '要点', limit: 50, boostRated: true });
    expect(r.matches.map((m) => m.path)).toEqual(['b.md', 'a.md', 'c.md']);
  });

  test('④ ⭐ 加权是**稳定**的：同权重的命中保持原相对顺序', () => {
    seed();
    spaceRateFile({ filePath: 'a.md', rating: 'useful' });
    spaceRateFile({ filePath: 'c.md', rating: 'useful' });
    const r = searchContent({ root, query: '要点', limit: 50, boostRated: true });
    // a 与 c 同权重 ⇒ 保持 a 在 c 前；b（没评过）在最后
    expect(r.matches.map((m) => m.path)).toEqual(['a.md', 'c.md', 'b.md']);
  });

  test('⑤ frontmatter status: final 也参与加权', () => {
    write('a.md', '要点 A');
    write('b.md', '---\nstatus: final\n---\n要点 B');
    spaceIndexScan();
    const r = searchContent({ root, query: '要点', limit: 50, boostRated: true });
    expect(r.matches.map((m) => m.path)).toEqual(['b.md', 'a.md']);
  });

  test('⑥ ⭐ 加权**不改变命中集合**（只改顺序）', () => {
    seed();
    spaceRateFile({ filePath: 'c.md', rating: 'final' });
    const plain = searchContent({ root, query: '要点', limit: 50 });
    const boosted = searchContent({ root, query: '要点', limit: 50, boostRated: true });
    expect([...boosted.matches].map((m) => `${m.path}:${m.line}`).sort()).toEqual(
      plain.matches.map((m) => `${m.path}:${m.line}`).sort(),
    );
  });

  test('⑦ ⭐ 非空间根不加权（否则别的 scope 里同名相对路径会被错误加权）', () => {
    seed();
    spaceRateFile({ filePath: 'c.md', rating: 'final' });
    const other = join(base, 'other');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'a.md'), '要点 A', 'utf-8');
    writeFileSync(join(other, 'b.md'), '要点 B', 'utf-8');
    writeFileSync(join(other, 'c.md'), '要点 C', 'utf-8');
    const r = searchContent({ root: other, query: '要点', limit: 50, boostRated: true });
    expect(r.matches.map((m) => m.path)).toEqual(['a.md', 'b.md', 'c.md']);
  });

  test('⑧ ⭐ space_search 工具真的开了加权（读源码，剥注释）', () => {
    const src = stripComments(
      readFileSync(join(import.meta.dir, '..', 'extensions', 'space-tools.ts'), 'utf-8'),
    );
    expect(src).toContain('boostRated: true');
  });
});

describe('⭐ 成稿冻结在**工具层**强制（W2-7：不靠提示词自觉）', () => {
  test('① 手动标成稿后，space_write 覆盖被拒且文件内容不变', async () => {
    const abs = write('a.md', '原文');
    spaceIndexScan();
    spaceRateFile({ filePath: 'a.md', rating: 'final' });

    const r = await call('space_write', { path: 'a.md', content: '模型想改' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('成稿');
    expect(readFileSync(abs, 'utf-8')).toBe('原文');
  });

  test('② frontmatter status: final 同样被拒', async () => {
    const abs = write('b.md', '---\nstatus: final\n---\n原文');
    spaceIndexScan();

    const r = await call('space_write', { path: 'b.md', content: '模型想改' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('成稿');
    expect(readFileSync(abs, 'utf-8')).toContain('原文');
  });

  test('③ 取消成稿标记后可以正常覆盖', async () => {
    const abs = write('a.md', '原文');
    spaceIndexScan();
    spaceRateFile({ filePath: 'a.md', rating: 'final' });
    spaceRateFile({ filePath: 'a.md', rating: null });

    const r = await call('space_write', { path: 'a.md', content: '新内容' });
    expect(r.isError).toBe(false);
    expect(readFileSync(abs, 'utf-8')).toBe('新内容');
  });

  test('④ 非成稿文件照常可覆盖（不许把既有能力砍掉）', async () => {
    const abs = write('a.md', '原文');
    spaceIndexScan();
    spaceRateFile({ filePath: 'a.md', rating: 'useful' });

    const r = await call('space_write', { path: 'a.md', content: '新内容' });
    expect(r.isError).toBe(false);
    expect(readFileSync(abs, 'utf-8')).toBe('新内容');
  });

  test('⑤ 写**新**文件不受影响（哪怕索引里没有它）', async () => {
    const r = await call('space_write', { path: '全新.md', content: '内容' });
    expect(r.isError).toBe(false);
    expect(readFileSync(join(root, '全新.md'), 'utf-8')).toBe('内容');
  });

  test('⑥ ⭐ 冻结不拦删除 —— 用户显式删除是允许的', async () => {
    write('a.md', '原文');
    spaceIndexScan();
    spaceRateFile({ filePath: 'a.md', rating: 'final' });

    const r = await call('space_trash', { action: 'delete', path: 'a.md' });
    expect(r.isError).toBe(false);
  });
});
