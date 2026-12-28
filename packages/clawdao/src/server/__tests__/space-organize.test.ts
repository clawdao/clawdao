/**
 * plan 166 W2-3 —— **L1 规则层**守卫。
 *
 * ## 它守的是六件事
 *
 * 1. ⭐ **成稿永不进候选集**（plan §6 判据 5）—— 手动标的与 frontmatter 写的都算，
 *    而且**成稿优先于「无用」**（`rating=useless` + `status: final` 仍不进候选集）；
 * 2. **五条规则各自命中**（`empty` / `duplicate` / `temp-artifact` / `stale-orphan` /
 *    `rated-useless`），且「不孤立」的四种形态（入链 / 出链 / **未解析出链** / 标签）
 *    一个都不会被误判成孤立草稿；
 * 3. **判重的三个边界**：只对纯文本扩展名、空文件不判重、每组留一份（留的那份不是候选）；
 * 4. **预算闸门**：候选数上限如实回报 `truncated` / `truncatedBy`；参数非法抛错；
 * 5. ⭐ **只建议、不落盘、零模型** —— `modelCalls` 恒 0；扫完文件一个不少、索引行数不变、
 *    垃圾箱不存在；源码里**不许**出现文件系统调用 / 垃圾箱 / 第二份 `FROM kb_file_index`；
 * 6. **单一机制** —— 成稿判定只能调 `deriveSpaceMaturity`、边只能调 `buildSpaceEdges`、
 *    索引读取只能调 `loadSpaceIndexRows`（源码守卫，剥注释后扫）。
 *
 * ⚠️ 本文件**自带 DB 隔离**（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import { spaceSetRoot } from '../commands/space';
import { spaceIndexScan } from '../commands/space-index';
import { spaceRateFile } from '../commands/space-rating';
import {
  SPACE_ORGANIZE_DEFAULT_STALE_DAYS,
  SPACE_ORGANIZE_MAX_CANDIDATES,
  SPACE_ORGANIZE_MAX_CANDIDATES_CEILING,
  spaceOrganizeScan,
  type SpaceOrganizeScanResult,
} from '../commands/space-organize';
import { DOC_XML, makeZip } from './helpers/make-zip';
import { stripComments } from './helpers/strip-comments';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;
let root: string;

const DAY_MS = 24 * 60 * 60 * 1000;

function write(rel: string, content: string): string {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
  return abs;
}

/** 写一个**真的** DOCX（ZIP + `word/document.xml`）。 */
function writeDocx(rel: string, text: string): string {
  const zip = makeZip([{ name: 'word/document.xml', data: DOC_XML.replace('__TEXT__', text) }]);
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, Buffer.from(zip));
  return abs;
}

/** 把文件的 mtime 往前拨 N 天。 */
function backdate(rel: string, days: number): void {
  const when = new Date(Date.now() - days * DAY_MS);
  utimesSync(join(root, rel), when, when);
}

function scan(args: Record<string, unknown> = {}): SpaceOrganizeScanResult {
  return spaceOrganizeScan(args);
}

function paths(res: SpaceOrganizeScanResult): string[] {
  return res.candidates.map((c) => c.filePath);
}

function candidate(res: SpaceOrganizeScanResult, filePath: string) {
  const hit = res.candidates.find((c) => c.filePath === filePath);
  if (!hit) throw new Error(`候选里没有 ${filePath}（现有：${paths(res).join(', ') || '空'}）`);
  return hit;
}

function indexRowCount(): number {
  const row = getMainDb()
    .prepare('SELECT COUNT(*) AS n FROM kb_file_index WHERE root_path = ?')
    .get(root) as { n: number };
  return row.n;
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-space-organize-'));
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

/* ───────────────────────────── 成稿永不进候选集 ───────────────────────────── */

describe('⭐ 成稿永不进候选集（plan §6 判据 5）', () => {
  test('① 手动标成稿 ⇒ 不进候选，且 skippedFinal 如实计数', () => {
    write('final.md', '正文内容，不空也不重复');
    spaceIndexScan({});
    spaceRateFile({ filePath: 'final.md', rating: 'final' });

    const res = scan();
    expect(paths(res)).not.toContain('final.md');
    expect(res.skippedFinal).toBe(1);
  });

  test('② frontmatter status: final ⇒ 不进候选', () => {
    write('a.md', '---\nstatus: final\n---\n正文');
    spaceIndexScan({});

    const res = scan();
    expect(paths(res)).not.toContain('a.md');
    expect(res.skippedFinal).toBe(1);
  });

  test('③ ⭐ 成稿优先于「无用」：rating=useless + status: final ⇒ 仍不进候选', () => {
    write('a.md', '---\nstatus: final\n---\n正文');
    spaceIndexScan({});
    spaceRateFile({ filePath: 'a.md', rating: 'useless' });

    const res = scan();
    expect(paths(res)).not.toContain('a.md');
    expect(res.skippedFinal).toBe(1);
    // 「无用」这条规则不能绕过成稿冻结
    expect(res.ruleCounts['rated-useless']).toBe(0);
  });

  test('④ 成稿即使是空文件 / 重复 / 孤立老草稿 ⇒ 一律不进候选', () => {
    write('empty-final.md', '');
    write('dup-final.md', '完全相同的内容');
    write('dup-other.md', '完全相同的内容');
    write('old-final.md', '老草稿正文');
    backdate('old-final.md', 400);
    spaceIndexScan({});
    spaceRateFile({ filePath: 'empty-final.md', rating: 'final' });
    spaceRateFile({ filePath: 'dup-final.md', rating: 'final' });
    spaceRateFile({ filePath: 'old-final.md', rating: 'final' });

    const res = scan();
    expect(paths(res)).not.toContain('empty-final.md');
    expect(paths(res)).not.toContain('dup-final.md');
    expect(paths(res)).not.toContain('old-final.md');
    expect(res.skippedFinal).toBe(3);
  });
});

/* ───────────────────────────── 五条规则 ───────────────────────────── */

describe('L1 五条规则', () => {
  test('⑤ empty：0 字节文件 ⇒ 候选', () => {
    write('blank.md', '');
    write('normal.md', '有内容');
    spaceIndexScan({});

    const res = scan();
    expect(paths(res)).toContain('blank.md');
    expect(candidate(res, 'blank.md').reasons).toContain('empty');
    expect(paths(res)).not.toContain('normal.md');
  });

  test('⑥ duplicate：两份同内容 md ⇒ 恰好一个候选，duplicateOf 指向保留的那份', () => {
    write('a/one.md', '一模一样的正文');
    write('b/two.md', '一模一样的正文');
    spaceIndexScan({});

    const res = scan();
    const dups = res.candidates.filter((c) => c.reasons.includes('duplicate'));
    expect(dups.length).toBe(1);
    // 留的那份不是候选
    const keeper = dups[0]!.duplicateOf!;
    expect(keeper).toBeTruthy();
    expect(paths(res)).not.toContain(keeper);
  });

  test('⑦ duplicate 保留优先级：有用 > 没评过 > 无用；同级取 mtime 新的；再取路径短的', () => {
    // 组 1：一份标了 useful ⇒ 留它
    write('g1/useful.md', '组一内容');
    write('g1/other.md', '组一内容');
    // 组 2：都没评过 ⇒ 留 mtime 新的
    write('g2/new.md', '组二内容');
    write('g2/old.md', '组二内容');
    // 组 3：都没评过、mtime 相同 ⇒ 留路径短的
    write('g3/deep/nested/x.md', '组三内容');
    write('g3/y.md', '组三内容');
    spaceIndexScan({});
    spaceRateFile({ filePath: 'g1/useful.md', rating: 'useful' });
    backdate('g2/old.md', 10);

    const res = scan();
    const dupOf = (p: string): string | null => candidate(res, p).duplicateOf;
    expect(dupOf('g1/other.md')).toBe('g1/useful.md');
    expect(dupOf('g2/old.md')).toBe('g2/new.md');
    expect(dupOf('g3/deep/nested/x.md')).toBe('g3/y.md');
    expect(paths(res)).not.toContain('g1/useful.md');
    expect(paths(res)).not.toContain('g2/new.md');
    expect(paths(res)).not.toContain('g3/y.md');
  });

  test('⑧ ⭐ duplicate 只对纯文本扩展名：两份同内容 CSV ⇒ 不判重（hash 是抽取文本的）', () => {
    write('a.csv', 'col1,col2\n1,2\n');
    write('b.csv', 'col1,col2\n1,2\n');
    spaceIndexScan({});

    const res = scan();
    expect(res.ruleCounts.duplicate).toBe(0);
    expect(paths(res)).not.toContain('a.csv');
    expect(paths(res)).not.toContain('b.csv');
  });

  test('⑨ duplicate 不判空文件：两个空文件只有 empty，duplicateOf 为 null', () => {
    write('e1.md', '');
    write('e2.md', '');
    spaceIndexScan({});

    const res = scan();
    expect(paths(res).sort()).toEqual(['e1.md', 'e2.md']);
    for (const c of res.candidates) {
      expect(c.reasons).toContain('empty');
      expect(c.reasons).not.toContain('duplicate');
      expect(c.duplicateOf).toBeNull();
    }
  });

  test('⑩ duplicate 组里非成稿不足 2 份 ⇒ 不建议（删了就没了）', () => {
    write('keep.md', '唯一内容');
    write('copy.md', '唯一内容');
    spaceIndexScan({});
    spaceRateFile({ filePath: 'keep.md', rating: 'final' });

    const res = scan();
    expect(res.ruleCounts.duplicate).toBe(0);
    expect(paths(res)).not.toContain('copy.md');
    expect(res.skippedFinal).toBe(1);
  });

  test('⑪ temp-artifact：Office 锁文件 `~$x.docx` ⇒ 候选；正常 docx 不候选', () => {
    writeDocx('~$draft.docx', '锁文件内容');
    writeDocx('real.docx', '正常文档内容');
    spaceIndexScan({});

    const res = scan();
    expect(paths(res)).toContain('~$draft.docx');
    expect(candidate(res, '~$draft.docx').reasons).toContain('temp-artifact');
    expect(paths(res)).not.toContain('real.docx');
  });

  test('⑫ stale-orphan：久未修改 + 无链接无标签 ⇒ 候选；没超期的不候选', () => {
    write('old.md', '老草稿正文');
    write('fresh.md', '新草稿正文');
    backdate('old.md', 400);
    spaceIndexScan({});

    const res = scan();
    expect(paths(res)).toContain('old.md');
    expect(candidate(res, 'old.md').reasons).toContain('stale-orphan');
    expect(paths(res)).not.toContain('fresh.md');
  });

  test('⑬ ⭐ 「不孤立」的四种形态都不进候选（入链 / 出链 / 未解析出链 / 标签）', () => {
    write('hub.md', '中心笔记\n\n[[inbound]]');
    write('inbound.md', '被链接的笔记');
    write('outbound.md', '链到别人的笔记\n\n[[hub]]');
    write('planned.md', '计划中的笔记\n\n[[以后要写的]]');
    write('tagged.md', '带标签的笔记\n\n#项目');
    write('lonely.md', '真正孤立的笔记');
    for (const f of ['hub.md', 'inbound.md', 'outbound.md', 'planned.md', 'tagged.md', 'lonely.md']) {
      backdate(f, 400);
    }
    spaceIndexScan({});

    const res = scan();
    expect(paths(res)).toEqual(['lonely.md']);
  });

  test('⑭ 自环不救它：只链接自己的老文件仍算孤立', () => {
    write('self.md', '自我引用\n\n[[self]]');
    backdate('self.md', 400);
    spaceIndexScan({});

    const res = scan();
    expect(paths(res)).toContain('self.md');
  });

  test('⑮ ⭐ 用户标了「有用」⇒ 久未修改的孤立文件不进候选，skippedUseful 如实计数', () => {
    write('ref.md', '参考资料正文');
    backdate('ref.md', 400);
    spaceIndexScan({});
    spaceRateFile({ filePath: 'ref.md', rating: 'useful' });

    const res = scan();
    expect(paths(res)).not.toContain('ref.md');
    expect(res.skippedUseful).toBe(1);
  });

  test('⑯ rated-useless：标「无用」⇒ 候选且排最前', () => {
    write('junk.md', '没用的正文');
    write('blank.md', '');
    spaceIndexScan({});
    spaceRateFile({ filePath: 'junk.md', rating: 'useless' });

    const res = scan();
    expect(res.candidates[0]!.filePath).toBe('junk.md');
    expect(res.candidates[0]!.reasons[0]).toBe('rated-useless');
  });
});

/* ───────────────────────────── 预算闸门 / 参数 ───────────────────────────── */

describe('预算闸门与参数', () => {
  test('⑰ 候选数超上限 ⇒ 只回前 N 条并如实回报截断', () => {
    for (let i = 0; i < 5; i += 1) write(`b${i}.md`, '');
    spaceIndexScan({});

    const res = scan({ maxCandidates: 2 });
    expect(res.candidates.length).toBe(2);
    expect(res.truncated).toBe(true);
    expect(res.truncatedBy).toBe('maxCandidates');
    expect(res.maxCandidates).toBe(2);
    // 截断不能改命中总数：ruleCounts 仍如实数全部
    expect(res.ruleCounts.empty).toBe(5);
  });

  test('⑱ 不传参数 ⇒ 默认值生效（180 天 / 200 条）', () => {
    write('a.md', '正文');
    spaceIndexScan({});

    const res = scan();
    expect(res.staleDays).toBe(SPACE_ORGANIZE_DEFAULT_STALE_DAYS);
    expect(res.maxCandidates).toBe(SPACE_ORGANIZE_MAX_CANDIDATES);
    expect(res.truncated).toBe(false);
    expect(res.truncatedBy).toBeNull();
  });

  test('⑲ staleDays 真的改变判据（传 1 天 ⇒ 昨天改过的也候选）', () => {
    write('yesterday.md', '昨天改的正文');
    backdate('yesterday.md', 2);
    spaceIndexScan({});

    expect(paths(scan())).not.toContain('yesterday.md');
    expect(paths(scan({ staleDays: 1 }))).toContain('yesterday.md');
  });

  test('⑳ 非法参数抛错（0 / 负数 / 字符串 / NaN）', () => {
    write('a.md', '正文');
    spaceIndexScan({});

    for (const bad of [0, -1, '180', Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => scan({ staleDays: bad })).toThrow();
      expect(() => scan({ maxCandidates: bad })).toThrow();
    }
  });

  test('㉑ maxCandidates 超上限 ⇒ 夹到天花板（不让一个参数把响应撑爆）', () => {
    write('a.md', '正文');
    spaceIndexScan({});

    const res = scan({ maxCandidates: 999999 });
    expect(res.maxCandidates).toBe(SPACE_ORGANIZE_MAX_CANDIDATES_CEILING);
  });
});

/* ───────────────────────────── 只建议 / 零模型 / 单一机制 ───────────────────────────── */

describe('⭐ 只建议、不落盘、零模型', () => {
  test('㉒ modelCalls 恒为 0（L1 不调任何模型）', () => {
    write('a.md', '正文');
    spaceIndexScan({});

    expect(scan().modelCalls).toBe(0);
  });

  test('㉓ 扫描不删文件、不动索引、不产垃圾箱', () => {
    write('blank.md', '');
    write('keep.md', '正文');
    spaceIndexScan({});
    const before = indexRowCount();

    const res = scan();
    expect(res.candidates.length).toBeGreaterThan(0);
    expect(existsSync(join(root, 'blank.md'))).toBe(true);
    expect(existsSync(join(root, 'keep.md'))).toBe(true);
    expect(indexRowCount()).toBe(before);
    expect(existsSync(join(root, '.trash'))).toBe(false);
  });

  test('㉔ 源码守卫：不碰文件系统、不 import 垃圾箱、没有第二份索引 SQL', () => {
    const src = stripComments(
      readFileSync(join(import.meta.dir, '..', 'commands', 'space-organize.ts'), 'utf-8'),
    );
    for (const forbidden of [
      'readFileSync',
      'statSync',
      'readdirSync',
      'realpathSync',
      'existsSync',
      'unlinkSync',
      'rmSync',
      'moveToTrash',
      'FROM kb_file_index',
    ]) {
      expect(src).not.toContain(forbidden);
    }
    // 索引读取与边只有一份实现
    expect(src).toContain('loadSpaceIndexRows');
    expect(src).toContain('buildSpaceEdges');
  });

  test('㉕ 源码守卫：成稿判定不自己写、链接不自己解析', () => {
    const src = stripComments(
      readFileSync(join(import.meta.dir, '..', 'commands', 'space-organize.ts'), 'utf-8'),
    );
    expect(src).toContain('deriveSpaceMaturity');
    // 不许绕过唯一实现自己判成稿
    expect(src).not.toMatch(/rating\s*===\s*'final'/);
    expect(src).not.toMatch(/frontmatter_?[Ss]tatus\s*===\s*'final'/);
    // 不许自己解析链接（边只有一份）
    expect(src).not.toContain('resolveSpaceLinkTarget');
  });
});

/* ───────────────────────────── 确定性 / 如实回报 ───────────────────────────── */

describe('确定性与如实回报', () => {
  test('㉖ 同输入两次结果逐字相同（候选顺序稳定）', () => {
    write('a.md', '');
    write('b.md', '');
    write('c.md', '重复内容');
    write('d.md', '重复内容');
    spaceIndexScan({});

    expect(JSON.stringify(scan())).toBe(JSON.stringify(scan()));
  });

  test('㉗ ruleCounts 与候选 reasons 一致', () => {
    write('blank.md', '');
    write('dup1.md', '重复内容');
    write('dup2.md', '重复内容');
    spaceIndexScan({});

    const res = scan();
    const counted: Record<string, number> = {};
    for (const c of res.candidates) {
      for (const r of c.reasons) counted[r] = (counted[r] ?? 0) + 1;
    }
    for (const [reason, n] of Object.entries(res.ruleCounts)) {
      expect(n).toBe(counted[reason] ?? 0);
    }
  });

  test('㉘ 空索引 ⇒ indexedFiles 0、候选为空（不抛）', () => {
    const res = scan();
    expect(res.indexedFiles).toBe(0);
    expect(res.candidates).toEqual([]);
  });

  test('㉙ 候选的 suggestion 恒为 trash，且 maturity 永不为 final', () => {
    write('blank.md', '');
    write('junk.md', '没用的正文');
    spaceIndexScan({});
    spaceRateFile({ filePath: 'junk.md', rating: 'useless' });

    const res = scan();
    expect(res.candidates.length).toBeGreaterThan(0);
    for (const c of res.candidates) {
      expect(c.suggestion).toBe('trash');
      expect(c.maturity).not.toBe('final');
    }
  });
});

/* ───────────────────────────── v1.0.38：临时目录规则 ───────────────────────────── */

describe('⭐ temp-dir 规则（用户 2026-12-08 拍板）', () => {
  test('㉚ 临时目录里的文件 ⇒ 命中 temp-dir（.work / raw / tmp / .tmp / _scratch）', () => {
    for (const dir of ['.work', 'raw', 'tmp', '.tmp', '_scratch']) {
      write(`${dir}/a.md`, `中间产物 ${dir}`);
    }
    write('notes/keep.md', '正常笔记');
    spaceIndexScan({});

    const res = scan();
    for (const dir of ['.work', 'raw', 'tmp', '.tmp', '_scratch']) {
      const c = candidate(res, `${dir}/a.md`);
      expect(c.reasons).toContain('temp-dir');
    }
    expect(paths(res)).not.toContain('notes/keep.md');
    expect(res.ruleCounts['temp-dir']).toBe(5);
  });

  test('㉛ ⭐ 护栏：标过「有用」或被别的文件链进来 ⇒ 不建议', () => {
    write('raw/useful.md', '我说过要留的');
    write('raw/linked.md', '有人引用我');
    write('raw/plain.md', '没人要的中介产物');
    write('index.md', '入口页，链接到 [[linked]]');
    spaceIndexScan({});
    spaceRateFile({ filePath: 'raw/useful.md', rating: 'useful' });

    const res = scan();
    expect(paths(res)).toContain('raw/plain.md');
    expect(paths(res)).not.toContain('raw/useful.md');
    expect(paths(res)).not.toContain('raw/linked.md');
  });

  test('㉜ ⭐ 只看目录段：根目录下名叫 raw.md 的普通文件不算临时产物', () => {
    write('raw.md', '我是一个名叫 raw 的普通文件');
    spaceIndexScan({});

    const res = scan();
    // ⭐ 先断言它真的进了索引（否则「没有 temp-dir」可能只是没被扫到 = 空转）
    expect(res.indexedFiles).toBe(1);
    const hit = res.candidates.find((c) => c.filePath === 'raw.md');
    expect(hit?.reasons ?? []).not.toContain('temp-dir');
  });

  test('㉝ 成稿在临时目录里 ⇒ 仍然不进候选（成稿只读优先于一切规则）', () => {
    write('raw/final.md', '成稿');
    spaceIndexScan({});
    spaceRateFile({ filePath: 'raw/final.md', rating: 'final' });

    const res = scan();
    expect(paths(res)).not.toContain('raw/final.md');
    expect(res.skippedFinal).toBe(1);
  });
});
