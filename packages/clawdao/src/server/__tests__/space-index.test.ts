/**
 * plan 166 W1-1 —— **空间文件索引**守卫。
 *
 * ## 它守的是四件事
 *
 * 1. **切分只有一处、且索引与查询共用**（W0-7 裁决）—— 漏掉查询侧切分 = 静默零结果；
 * 2. **增量真的增量**：没变的文件**连读都不读**（`indexed === 0`）；
 * 3. **FTS 只是候选筛选**：命中文件仍由 `search_content` 的唯一行匹配实现复核
 *    ⇒ 索引陈旧 / 语义更宽**都不会**产生假命中；
 * 4. **ASCII 查询不加速**（子串语义 FTS 表达不了 ⇒ 走索引会漏结果）。
 *
 * ⚠️ 本文件**自带 DB 隔离**（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`）——
 * W0-5 踩过「单跑绿、全量红」的坑：会写库的测试不隔离，结果就取决于套件顺序。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import { spaceSetRoot } from '../commands/space';
import {
  SPACE_INDEXABLE_EXTENSIONS,
  SPACE_INDEX_EXTENSIONS,
  SPACE_INDEX_MAX_FILE_BYTES,
  buildFtsMatchQuery,
  ftsCandidatePaths,
  hasAsciiAlnum,
  parseSpaceFile,
  segmentCjk,
  spaceIndexScan,
  spaceIndexStatus,
} from '../commands/space-index';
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

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-space-index-'));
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

/* ───────────────────────────── 切分 ───────────────────────────── */

describe('⭐ 切分（索引与查询共用同一份）', () => {
  test('① CJK 逐字切开、ASCII 词保持整词', () => {
    expect(segmentCjk('空间索引')).toBe('空 间 索 引');
    expect(segmentCjk('hello world')).toBe('hello world');
    expect(segmentCjk('空间v2索引')).toBe('空 间 v2 索 引');
    expect(segmentCjk('')).toBe('');
  });

  test('② 查询串切分后与索引切分**逐字一致**（否则 FTS 静默零结果）', () => {
    const doc = '这是一份关于空间索引的笔记';
    const q = '空间索引';
    const docTokens = segmentCjk(doc).split(' ');
    const qTokens = segmentCjk(q).split(' ');
    // 查询的 token 序列必须是文档 token 序列的**连续子序列**
    const joined = docTokens.join('|');
    expect(joined).toContain(qTokens.join('|'));
  });

  test('③ 含 ASCII 字母/数字 ⇒ 不给 FTS 表达式（子串语义表达不了 ⇒ 不能加速）', () => {
    expect(hasAsciiAlnum('ell')).toBe(true);
    expect(buildFtsMatchQuery('ell')).toBeNull(); // 'hello' 的子串，FTS 查不到
    expect(buildFtsMatchQuery('v1.0.38')).toBeNull();
    expect(buildFtsMatchQuery('空间v2')).toBeNull();
    expect(buildFtsMatchQuery('')).toBeNull();
    expect(buildFtsMatchQuery('   ')).toBeNull();
  });

  test('④ 纯中文 ⇒ 短语查询（比 LIKE 更宽：标点被 tokenizer 忽略）', () => {
    expect(buildFtsMatchQuery('空间索引')).toBe('"空 间 索 引"');
    expect(buildFtsMatchQuery(' 空间索引 ')).toBe('"空 间 索 引"');
    // 引号会破坏短语语法 ⇒ 丢掉（只留能产生 token 的片段）
    expect(buildFtsMatchQuery('空间"索引')).toBe('"空 间 索 引"');
  });
});

/* ───────────────────────────── 解析 ───────────────────────────── */

describe('⭐ 解析（frontmatter / 标签 / 标题 / 链接）', () => {
  test('① frontmatter tags 的三种写法', () => {
    expect(parseSpaceFile('---\ntags: [a, b]\n---\n正文').tags).toEqual(['a', 'b']);
    expect(parseSpaceFile('---\ntags: a, b\n---\n正文').tags).toEqual(['a', 'b']);
    expect(parseSpaceFile('---\ntags:\n  - a\n  - b\n---\n正文').tags).toEqual(['a', 'b']);
    // 别的键结束 tags 块
    expect(parseSpaceFile('---\ntags:\n  - a\ntitle: x\n---\n正文').tags).toEqual(['a']);
  });

  test('② 行内 #tag：不算标题、不算锚点链接、不算 URL 片段', () => {
    const parsed = parseSpaceFile('# 标题\n正文 #知识库 #ai\n[锚](#anchor)\nhttps://x.com#frag');
    expect(parsed.tags).toEqual(['知识库', 'ai']);
    expect(parsed.headings).toEqual([{ level: 1, text: '标题', line: 1 }]);
  });

  test('③ 标题层级与行号（1-based）', () => {
    const parsed = parseSpaceFile('正文\n## 二级\n### 三级 ###\n####### 不是标题');
    expect(parsed.headings).toEqual([
      { level: 2, text: '二级', line: 2 },
      { level: 3, text: '三级', line: 3 },
    ]);
  });

  test('④ 两种显式链接：[[wiki]]（含别名/锚点）与相对 markdown 链接', () => {
    const parsed = parseSpaceFile(
      '见 [[目标笔记]]、[[目标笔记|别名]]、[[目标#节]] 与 [文档](./sub/doc.md)、[外链](https://x.com)、[锚](#a)',
    );
    expect(parsed.links).toEqual([
      { target: '目标笔记', kind: 'wiki', line: 1 },
      { target: '目标笔记', kind: 'wiki', line: 1 },
      { target: '目标', kind: 'wiki', line: 1 },
      { target: './sub/doc.md', kind: 'md', line: 1 },
    ]);
  });

  test('⑤ 代码围栏里的标题 / 标签 / 链接**不解析**', () => {
    const parsed = parseSpaceFile('```\n# 假标题\n#tag\n[[假链接]]\n```\n# 真标题');
    expect(parsed.headings).toEqual([{ level: 1, text: '真标题', line: 6 }]);
    expect(parsed.tags).toEqual([]);
    expect(parsed.links).toEqual([]);
  });
});

/* ───────────────────────────── 扫描 ───────────────────────────── */

describe('⭐ 增量扫描', () => {
  test('① 首次扫描写库；第二次**什么都不读**（indexed=0）', () => {
    write('a.md', '# A\n内容');
    write('b.txt', '纯文本');

    const first = spaceIndexScan();
    expect(first.scanned).toBe(2);
    expect(first.indexed).toBe(2);
    expect(first.unchanged).toBe(0);
    expect(first.ftsAvailable).toBe(true);

    const second = spaceIndexScan();
    expect(second.scanned).toBe(2);
    expect(second.indexed).toBe(0);
    expect(second.unchanged).toBe(2);
  });

  test('② 改内容 ⇒ 只重解析那一个；删文件 ⇒ 行被清掉', () => {
    write('a.md', '# A');
    write('b.md', '# B');
    spaceIndexScan();

    write('a.md', '# A 改过\n#新标签');
    const afterEdit = spaceIndexScan();
    expect(afterEdit.indexed).toBe(1);
    expect(afterEdit.unchanged).toBe(1);

    rmSync(join(root, 'b.md'));
    const afterDelete = spaceIndexScan();
    expect(afterDelete.removed).toBe(1);

    const status = spaceIndexStatus();
    expect(status.fileCount).toBe(1);
    // ⭐ W1-6：可索引的类型比「链接可解析的类型」多 CSV / DOCX。
    expect(status.extensions).toEqual([...SPACE_INDEXABLE_EXTENSIONS]);
    expect([...SPACE_INDEXABLE_EXTENSIONS]).toEqual([...SPACE_INDEX_EXTENSIONS, '.csv', '.docx']);
  });

  test('③ 解析结果真的落库（headings / tags / links / hash）', () => {
    write('note.md', '---\ntags: [x]\n---\n# 标题\n正文 #y\n[[别的]]');
    spaceIndexScan();

    const row = getMainDb()
      .prepare('SELECT * FROM kb_file_index WHERE file_path = ?')
      .get('note.md') as Record<string, unknown>;

    expect(JSON.parse(String(row.headings_json))).toEqual([
      { level: 1, text: '标题', line: 4 },
    ]);
    expect(JSON.parse(String(row.tags_json))).toEqual(['x', 'y']);
    expect(JSON.parse(String(row.links_json))).toEqual([
      { target: '别的', kind: 'wiki', line: 6 },
    ]);
    expect(String(row.content_hash)).toMatch(/^[0-9a-f]{64}$/);
    expect(String(row.indexed_at)).toContain('T');
  });

  test('④ 白名单外 / 跳过目录 / 垃圾箱 / 超大 / 二进制 都不进索引', () => {
    write('ok.md', '内容');
    write('skip.png', 'binary-ish');
    write('node_modules/pkg/readme.md', '不该被索引');
    write('.trash/2024/x.md', '已删除的东西');
    write('big.md', 'x'.repeat(SPACE_INDEX_MAX_FILE_BYTES + 1));
    write('bin.md', 'a\u0000b');

    const r = spaceIndexScan();
    expect(r.scanned).toBe(3); // ok.md / big.md / bin.md（node_modules 与 .trash 被跳）
    expect(r.skippedTooLarge).toBe(1);
    expect(r.skippedBinary).toBe(1);
    expect(r.indexed).toBe(1);
    expect(spaceIndexStatus().fileCount).toBe(1);
  });

  test('⑤ 超大 / 二进制 文件**变大或变脏后**旧行被清掉（不留幽灵索引）', () => {
    write('big.md', '小内容');
    spaceIndexScan();
    expect(spaceIndexStatus().fileCount).toBe(1);

    write('big.md', 'x'.repeat(SPACE_INDEX_MAX_FILE_BYTES + 1));
    spaceIndexScan();
    expect(spaceIndexStatus().fileCount).toBe(0);
  });

  test('⑥ 根不存在 ⇒ 不抛、什么都不删（瞬时故障不许清空索引）', () => {
    write('a.md', '内容');
    spaceIndexScan();
    expect(spaceIndexStatus().fileCount).toBe(1);

    rmSync(root, { recursive: true, force: true });
    const r = spaceIndexScan();
    expect(r.scanned).toBe(0);
    expect(r.removed).toBe(0);
    expect(spaceIndexStatus().fileCount).toBe(1); // 索引还在
  });

  test('⑦ 换空间根 ⇒ 老根的行被清掉（复合主键防互相覆盖 + 防无限增长）', () => {
    write('same.md', '老根的内容');
    spaceIndexScan();
    expect(spaceIndexStatus().fileCount).toBe(1);

    const root2 = join(base, 'space2');
    mkdirSync(root2, { recursive: true });
    writeFileSync(join(root2, 'same.md'), '新根的内容', 'utf-8');
    spaceSetRoot({ rootPath: root2 });
    spaceIndexScan();

    const rows = getMainDb()
      .prepare('SELECT root_path, file_path FROM kb_file_index')
      .all() as Array<{ root_path: string; file_path: string }>;
    expect(rows.length).toBe(1);
    expect(rows[0]!.file_path).toBe('same.md');
    expect(rows[0]!.root_path).toContain('space2');
  });
});

/* ───────────────────── FTS 候选 + search_content ───────────────────── */

describe('⭐ FTS 候选筛选（真值仍是 search_content 的行匹配）', () => {
  test('① 中文查询走索引：只读候选文件（scannedFiles 远小于全扫）', () => {
    for (let i = 0; i < 8; i++) write(`n${i}.md`, `无关内容 ${i}`);
    write('hit.md', '这里讲空间索引的实现');

    const r = searchContent({ root, query: '空间索引' });
    expect(r.matches.length).toBe(1);
    expect(r.matches[0]!.path).toBe('hit.md');
    // ⭐ 8 个无关文件一个都没读 ⇒ 真的走了索引
    expect(r.stats.scannedFiles).toBe(1);
  });

  test('② ASCII 查询**不**走索引（否则子串 ell 命中不了 hello）', () => {
    write('a.md', 'hello world');
    write('b.md', '别的内容');

    const r = searchContent({ root, query: 'ell' });
    expect(r.matches.length).toBe(1);
    expect(r.matches[0]!.path).toBe('a.md');
    expect(r.stats.scannedFiles).toBe(2); // 全扫
  });

  test('③ 正则查询不走上索引（候选筛选对正则无意义）', () => {
    write('a.md', '空间索引');
    write('b.md', '别的');
    const r = searchContent({ root, query: '空间.*引', regex: true });
    expect(r.matches.length).toBe(1);
    expect(r.stats.scannedFiles).toBe(2);
  });

  test('④ ⭐ FTS 比 LIKE 更宽时**不许**产生假命中（逐行复核兜住）', () => {
    // 「空间，索引」切分后与「空间索引」的 token 序列相同 ⇒ FTS 会把它当候选，
    // 但字面匹配**不命中** ⇒ 结果必须为空。
    write('tricky.md', '这里讲空间，索引的实现');
    const r = searchContent({ root, query: '空间索引' });
    expect(r.matches).toEqual([]);
  });

  test('⑤ 新建文件后立刻搜得到（候选提供者会先增量刷新）', () => {
    write('old.md', '旧内容');
    searchContent({ root, query: '空间索引' }); // 触发一次索引
    write('new.md', '全新的空间索引笔记');
    const r = searchContent({ root, query: '空间索引' });
    expect(r.matches.map((m) => m.path)).toEqual(['new.md']);
  });

  test('⑥ 非空间根 ⇒ 提供者返回 null ⇒ 全扫照常工作', () => {
    const other = join(base, 'other');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'x.md'), '空间索引', 'utf-8');
    expect(ftsCandidatePaths(other, '空间索引', { regex: false })).toBeNull();
    const r = searchContent({ root: other, query: '空间索引' });
    expect(r.matches.length).toBe(1);
    expect(r.stats.scannedFiles).toBe(1);
  });

  test('⑦ 索引命中数与候选集一致（候选 = 相对路径、已排序）', () => {
    write('b.md', '空间索引');
    write('a.md', '空间索引');
    write('c.md', '无关');
    spaceIndexScan();
    const candidates = ftsCandidatePaths(root, '空间索引', { regex: false });
    expect(candidates).toEqual(['a.md', 'b.md']);
  });
});

/* ───────────────────────────── 接线守卫 ───────────────────────────── */

describe('⭐ 接线守卫（剥注释后扫源码）', () => {
  const serverDir = join(import.meta.dir, '..');
  const indexSrc = stripComments(readFileSync(join(serverDir, 'commands', 'space-index.ts'), 'utf-8'));
  const fsSrc = stripComments(readFileSync(join(serverDir, 'commands', 'fs.ts'), 'utf-8'));
  const contentSearchSrc = stripComments(
    readFileSync(join(serverDir, 'commands', 'fs-content-search.ts'), 'utf-8'),
  );
  const registrySrc = stripComments(
    readFileSync(join(serverDir, 'commands', 'registry.ts'), 'utf-8'),
  );

  test('① 切分实现只有一处，且索引写入与查询构造都调它', () => {
    // 全仓唯一实现
    expect(indexSrc.match(/export function segmentCjk/g)?.length).toBe(1);
    // 写入侧
    expect(indexSrc).toContain('segmentCjk(content)');
    // 查询侧（buildFtsMatchQuery 里）
    expect(indexSrc).toMatch(/export function buildFtsMatchQuery[\s\S]{0,600}?segmentCjk\(trimmed\)/);
  });

  test('② FTS MATCH 只在 space-index.ts 里构造（别处不许自己拼查询）', () => {
    expect(indexSrc).toContain('kb_file_fts MATCH ?');
    expect(fsSrc).not.toContain('kb_file_fts');
    expect(fsSrc).not.toContain('MATCH ');
    expect(contentSearchSrc).not.toContain('kb_file_fts');
  });

  test('③ search_content 的行匹配实现仍然只有一份（候选路径复用它）', () => {
    // ⭐ W1-1 把整块内容检索拆到了 `fs-content-search.ts`（fs.ts 撞 800 行门禁），
    //   实现**只有这一份**，两条路径（全扫 / 索引候选）都调它。
    expect(contentSearchSrc.match(/const matchContent = /g)?.length).toBe(1);
    expect(contentSearchSrc.match(/matchContent\(content, rel\)/g)?.length).toBe(2);
    // 拆出去之后 fs.ts 里不许再留第二份
    expect(fsSrc).not.toContain('matchContent');
  });

  test('④ 索引命令不接 root（空间根唯一真值）', () => {
    expect(indexSrc).toContain('resolveSpaceRoot()');
    expect(indexSrc).not.toMatch(/args\.root/);
    expect(registrySrc).toContain('space_index_scan: spaceIndexCommands.spaceIndexScan');
    expect(registrySrc).toContain('space_index_status: spaceIndexCommands.spaceIndexStatus');
  });

  test('⑤ 提供者注册在模块尾（fs.ts 不 import space-index ⇒ 无循环依赖）', () => {
    expect(indexSrc).toContain('setContentCandidateProvider(ftsCandidatePaths)');
    expect(fsSrc).not.toContain('space-index');
  });
});
