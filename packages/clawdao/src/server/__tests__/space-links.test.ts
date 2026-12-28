/**
 * plan 166 W1-3 —— **链接 / 标签 / 大纲查询**守卫。
 *
 * ## 它守的是五件事
 *
 * 1. **链接解析是确定性的、且两套写法规则不同**（`[[wiki]]` 有 basename 兜底，
 *    markdown 相对链接**没有** —— 给它加兜底会把 `../notes/a.md` 错连到别处同名文件）；
 * 2. **未解析的链接如实列出**（笔记里写一个还没建的 `[[以后要写的]]` 是常态，
 *    面板不许假装它不存在，也不许把它算成边）；
 * 3. **越界不许静默改判**：`../../x.md` 逃出根 ⇒ `outside-root`，不是「当作根相对」；
 * 4. **边只有一份实现**：反向链接与图谱都从 `buildSpaceEdges()` 派生；
 * 5. **查询不接 `root`、不读文件系统**（索引是唯一数据源；新鲜度归 W1-2 的 watcher + cron）。
 *
 * ⚠️ 本文件**自带 DB 隔离**（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`）——
 * W0-5 踩过「单跑绿、全量红」的坑。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import { spaceSetRoot } from '../commands/space';
import { spaceIndexScan } from '../commands/space-index';
import {
  SPACE_TAG_FILES_LIMIT,
  buildSpaceEdges,
  resolveSpaceLinkTarget,
  spaceBacklinks,
  spaceFileMeta,
  spaceTags,
  toRelativeSpacePath,
} from '../commands/space-links';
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

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-space-links-'));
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

/* ───────────────────────────── 入参归一 ───────────────────────────── */

describe('⭐ 入参归一（绝对 / 相对 / 越界）', () => {
  test('① 相对路径、绝对路径、Windows 反斜杠都归一成「相对根 + /」', () => {
    expect(toRelativeSpacePath(root, 'notes/a.md')).toBe('notes/a.md');
    expect(toRelativeSpacePath(root, './notes//a.md')).toBe('notes/a.md');
    expect(toRelativeSpacePath(root, 'notes\\a.md')).toBe('notes/a.md');
    expect(toRelativeSpacePath(root, join(root, 'notes', 'a.md'))).toBe('notes/a.md');
  });

  test('② 根的 realpath 形态也认（macOS /var vs /private/var）', () => {
    const real = realpathSync(root);
    expect(toRelativeSpacePath(root, join(real, 'notes', 'a.md'))).toBe('notes/a.md');
  });

  test('③ 越界一律抛错（不静默截断、不悄悄改判）', () => {
    expect(() => toRelativeSpacePath(root, '../outside.md')).toThrow();
    expect(() => toRelativeSpacePath(root, join(base, 'elsewhere', 'a.md'))).toThrow();
    expect(() => toRelativeSpacePath(root, '/etc/passwd')).toThrow();
    // ⭐ 前导 `/` **不**当作根相对（与 W1-9 工具面同一条裁决：绝不静默剥前导 `/`）
    expect(() => toRelativeSpacePath(root, '/notes/a.md')).toThrow();
    expect(() => toRelativeSpacePath(root, root)).toThrow(); // 根自身不是文件
    expect(() => toRelativeSpacePath(root, '')).toThrow();
    expect(() => toRelativeSpacePath(root, 42 as unknown as string)).toThrow();
  });
});

/* ───────────────────────────── 链接解析 ───────────────────────────── */

describe('⭐ 链接解析（wiki 与 md 两套规则）', () => {
  const known = {
    exact: new Set(['a.md', 'notes/b.md', 'deep/notes/b.md', 'c.markdown']),
    lower: new Map<string, string[]>([
      ['a.md', ['a.md']],
      ['notes/b.md', ['notes/b.md']],
      ['deep/notes/b.md', ['deep/notes/b.md']],
      ['c.markdown', ['c.markdown']],
    ]),
    basenames: new Map<string, string[]>([
      ['a', ['a.md']],
      ['b', ['notes/b.md', 'deep/notes/b.md']],
      ['c', ['c.markdown']],
    ]),
  };

  test('① wiki：basename 兜底 + 多个同名取最短路径并如实标 ambiguous', () => {
    expect(resolveSpaceLinkTarget('x.md', 'a', 'wiki', known)).toMatchObject({
      filePath: 'a.md',
      ambiguous: false,
    });
    // 两个同名 ⇒ 段数少的胜出，且**必须**如实标歧义并给候选
    const amb = resolveSpaceLinkTarget('x.md', 'b', 'wiki', known);
    expect(amb.filePath).toBe('notes/b.md');
    expect(amb.ambiguous).toBe(true);
    expect(amb.candidates).toEqual(['notes/b.md', 'deep/notes/b.md']);
  });

  test('② wiki：锚点 / 别名 / 查询串 / 百分号编码都不影响目标', () => {
    expect(resolveSpaceLinkTarget('x.md', 'a#小节', 'wiki', known).filePath).toBe('a.md');
    expect(resolveSpaceLinkTarget('x.md', 'notes/b.md', 'wiki', known).filePath).toBe(
      'notes/b.md',
    );
    expect(resolveSpaceLinkTarget('x.md', 'notes%2Fb.md', 'wiki', known).filePath).toBe(
      'notes/b.md',
    );
  });

  test('③ wiki：扩展名补全只补白名单；写了非白名单扩展名 ⇒ 不做 basename 兜底', () => {
    expect(resolveSpaceLinkTarget('x.md', 'c', 'wiki', known).filePath).toBe('c.markdown');
    // `[[a.pdf]]` 不许退化成 basename 命中 `a.md`
    expect(resolveSpaceLinkTarget('x.md', 'a.pdf', 'wiki', known)).toMatchObject({
      filePath: null,
      reason: 'missing',
    });
  });

  test('④ md：只按相对当前目录解析，**不做** basename 兜底', () => {
    expect(resolveSpaceLinkTarget('notes/x.md', 'b.md', 'md', known).filePath).toBe('notes/b.md');
    expect(resolveSpaceLinkTarget('notes/x.md', '../a.md', 'md', known).filePath).toBe('a.md');
    // 根下有 `a.md`，但从 notes/ 出发写 `a.md` 指的是 notes/a.md（不存在）⇒ 缺失
    //   ⚠️ 若这里做了 basename 兜底就会错连到根下的 a.md
    expect(resolveSpaceLinkTarget('notes/x.md', 'a.md', 'md', known)).toMatchObject({
      filePath: null,
      reason: 'missing',
    });
  });

  test('⑤ md：逃出根 ⇒ outside-root（不许改判成根相对）', () => {
    expect(resolveSpaceLinkTarget('a.md', '../outside.md', 'md', known)).toMatchObject({
      filePath: null,
      reason: 'outside-root',
    });
  });

  test('⑥ md：锚点 / 查询串剥掉；大小写不敏感兜底', () => {
    expect(resolveSpaceLinkTarget('notes/x.md', 'b.md#节', 'md', known).filePath).toBe(
      'notes/b.md',
    );
    expect(resolveSpaceLinkTarget('notes/x.md', 'B.MD', 'md', known).filePath).toBe('notes/b.md');
  });

  test('⑦ 大小写不敏感兜底命中多个 ⇒ 同样如实标 ambiguous', () => {
    // 真实磁盘上（大小写不敏感的 FS）建不出这种库，但**索引/网络盘/跨平台同步**都可能产生
    const k = {
      exact: new Set(['Notes/A.md', 'notes/a.md']),
      lower: new Map<string, string[]>([['notes/a.md', ['Notes/A.md', 'notes/a.md']]]),
      basenames: new Map<string, string[]>([['a', ['Notes/A.md', 'notes/a.md']]]),
    };
    const r = resolveSpaceLinkTarget('x.md', 'NOTES/A.MD', 'md', k);
    expect(r.filePath).not.toBeNull();
    expect(r.ambiguous).toBe(true);
    expect(r.candidates).toHaveLength(2);
  });
});

/* ───────────────────────────── 反向链接 ───────────────────────────── */

describe('⭐ 反向链接 / 出链', () => {
  test('① 谁链到它、链到谁、未解析的如实列出（走真实索引）', () => {
    write('target.md', '# 目标\n\n内容');
    write('a.md', '看 [[target]]\n\n还有 [相对](target.md)\n');
    write('notes/b.md', '也看 [[target|别名]]\n');
    write('dangling.md', '指向 [[还没写的]]\n');
    spaceIndexScan();

    const r = spaceBacklinks({ filePath: 'target.md' });
    expect(r.indexed).toBe(true);
    expect(r.backlinks.map((e) => e.from).sort()).toEqual(['a.md', 'a.md', 'notes/b.md']);
    expect(r.backlinks.find((e) => e.from === 'a.md' && e.kind === 'wiki')?.line).toBe(1);
    expect(r.backlinks.find((e) => e.from === 'a.md' && e.kind === 'md')?.line).toBe(3);

    const d = spaceBacklinks({ filePath: 'dangling.md' });
    expect(d.outgoing).toEqual([]);
    expect(d.unresolvedOutgoing).toHaveLength(1);
    expect(d.unresolvedOutgoing[0]).toMatchObject({
      from: 'dangling.md',
      target: '还没写的',
      reason: 'missing',
    });
  });

  test('② 绝对路径入参也能查（FE 文件树拿的是绝对路径）', () => {
    write('t.md', 'x');
    write('s.md', '链 [[t]]');
    spaceIndexScan();
    const r = spaceBacklinks({ filePath: join(root, 't.md') });
    expect(r.filePath).toBe('t.md');
    expect(r.backlinks).toHaveLength(1);
  });

  test('③ 没进索引的文件 ⇒ indexed: false，backlinks 为空（不假装有）', () => {
    write('only.md', '内容');
    spaceIndexScan();
    const r = spaceBacklinks({ filePath: 'not-indexed.md' });
    expect(r.indexed).toBe(false);
    expect(r.backlinks).toEqual([]);
  });

  test('④ 索引里出现坏 JSON ⇒ 当作空，不让一个文件把面板打挂', () => {
    write('ok.md', '# 标题\n\n[[ok]]');
    spaceIndexScan();
    const db = getMainDb();
    db.prepare(
      "UPDATE kb_file_index SET links_json = '{ 不是 JSON' WHERE file_path = 'ok.md'",
    ).run();
    const r = spaceBacklinks({ filePath: 'ok.md' });
    expect(r.indexed).toBe(true);
    expect(r.outgoing).toEqual([]);
  });
});

/* ───────────────────────────── 标签 / 大纲 ───────────────────────────── */

describe('⭐ 标签', () => {
  test('① frontmatter + 行内 #tag 合并去重；按文件数降序、同数按标签字典序', () => {
    write('a.md', '---\ntags: [项目, 想法]\n---\n\n正文 #项目 #新\n');
    write('b.md', '---\ntags:\n  - 项目\n  - 想法\n---\n\n正文\n');
    write('c.md', '只有行内 #新\n');
    spaceIndexScan();

    const r = spaceTags();
    expect(r.fileCount).toBe(3);
    expect(r.tags.map((t) => [t.tag, t.count])).toEqual([
      ['想法', 2],
      ['新', 2],
      ['项目', 2],
    ]);
    expect(r.tags.find((t) => t.tag === '项目')?.files).toEqual(['a.md', 'b.md']);
  });

  test('② files 被截断时如实回报（count 仍是真实值）', () => {
    const n = SPACE_TAG_FILES_LIMIT + 3;
    for (let i = 0; i < n; i++) write(`f${i}.md`, '#t\n');
    spaceIndexScan();
    const r = spaceTags();
    const t = r.tags.find((x) => x.tag === 't');
    expect(t?.count).toBe(n);
    expect(t?.files).toHaveLength(SPACE_TAG_FILES_LIMIT);
    expect(t?.filesTruncated).toBe(true);
  });
});

describe('⭐ 大纲 / 标签（space_file_meta）', () => {
  test('① 标题层级与行号如实回报；本文件标签一并给出；没进索引 ⇒ indexed: false', () => {
    write('o.md', '---\ntags: [项目]\n---\n\n# 一级\n\n正文\n\n## 二级\n\n### 三级\n\n行内 #想法\n');
    spaceIndexScan();
    const r = spaceFileMeta({ filePath: 'o.md' });
    expect(r.indexed).toBe(true);
    expect(r.headings).toEqual([
      { level: 1, text: '一级', line: 5 },
      { level: 2, text: '二级', line: 9 },
      { level: 3, text: '三级', line: 11 },
    ]);
    expect(r.tags).toEqual(['项目', '想法']);

    const miss = spaceFileMeta({ filePath: 'nope.md' });
    expect(miss.indexed).toBe(false);
    expect(miss.headings).toEqual([]);
    expect(miss.tags).toEqual([]);
  });
});

/* ───────────────────────────── 单一机制 / 接线 ───────────────────────────── */

describe('⭐ 接线守卫（剥注释后扫源码）', () => {
  const src = stripComments(
    readFileSync(join(import.meta.dir, '..', 'commands', 'space-links.ts'), 'utf8'),
  );
  const registrySrc = stripComments(
    readFileSync(join(import.meta.dir, '..', 'commands', 'registry.ts'), 'utf8'),
  );

  test('① 边只有一份实现：反向链接调 buildSpaceEdges()（图谱侧 kg_graph 复用同一份）', () => {
    expect(src).toContain('export function buildSpaceEdges(');
    const calls = src.match(/buildSpaceEdges\(/g) ?? [];
    // 1 处定义 + 1 处调用（backlinks）。
    // ⚠️ 2026-12-07 / plan 167 W0-1：原本还有第 2 处调用（spaceLinkGraph），该命令已删。
    //    图谱侧的 `kg_graph` 在 `commands/space-kg.ts` 里 import 同一份 ⇒ 仍是一份实现。
    expect(calls.length).toBe(2);
  });

  test('② 查询命令不接 root（索引与查询都只对 resolveSpaceRoot() 生效）', () => {
    expect(src).not.toMatch(/args\.root\b/);
    expect(src).not.toMatch(/args\?\.\s*root\b/);
  });

  test('③ 查询不读文件系统（数据源只有索引表）', () => {
    expect(src).not.toMatch(/readFileSync|readdirSync|statSync|existsSync/);
    expect(src).toContain('FROM kb_file_index');
  });

  test('④ 三条命令都真的注册进了注册表（`space_link_graph` 已于 plan 167 W0-1 删除）', () => {
    for (const cmd of ['space_backlinks', 'space_tags', 'space_file_meta']) {
      expect(registrySrc).toContain(`${cmd}: spaceLinkCommands.`);
    }
    // ⭐ 反向守卫：僵尸命令不许复活（它 2026-12-06 起渲染侧零调用）
    expect(registrySrc).not.toContain('space_link_graph');
    expect(src).not.toContain('spaceLinkGraph');
  });
});

/* ───────────────────────────── 边集纯函数 ───────────────────────────── */

describe('⭐ buildSpaceEdges（纯函数）', () => {
  test('① 同一文件里的重复链接不去重（行号对用户有意义）', () => {
    const metas = [
      {
        filePath: 'a.md',
        headings: [],
        tags: [],
        links: [
          { target: 'b', kind: 'wiki' as const, line: 1 },
          { target: 'b', kind: 'wiki' as const, line: 9 },
        ],
      },
      { filePath: 'b.md', headings: [], tags: [], links: [] },
    ];
    const { edges, unresolved } = buildSpaceEdges(metas);
    expect(edges).toHaveLength(2);
    expect(edges.map((e) => e.line)).toEqual([1, 9]);
    expect(unresolved).toEqual([]);
  });
});
