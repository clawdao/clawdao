/**
 * v1.0.38 / plan 166 §4.35 —— `space_tidy_temp_dirs` 守卫（整目录删除的**依据**）。
 *
 * ## 它守的是四件事
 *
 * 1. **分组口径**：按**最外层**临时目录段聚合（`outputs/.work/a/b.md` ⇒ `outputs/.work`），
 *    且与 L1 的 `isUnderTempDir` 同口径（只认目录段、名字表唯一真值 `isTempDirName`）；
 * 2. **真实体量**：磁盘上的文件数 / 字节数**含未进索引的文件**（L1 只看得见索引里那部分）；
 * 3. **受保护如实数出来**：标过「有用」/ 成稿 / 被别的文件链进来 ⇒ `protectedCount > 0`
 *    （整目录删除会连带删掉它们，面板据此默认不勾选）；
 * 4. **不删任何东西**：本命令只读；删除仍然只走 `delete_entry`（进 `.trash/`）。
 *
 * ⚠️ 本文件自带 DB 隔离（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import { spaceSetRoot } from '../commands/space';
import { spaceIndexScan } from '../commands/space-index';
import { spaceTidyTempDirs, tempDirOf } from '../commands/space-tidy-temp-dirs';
import { isUnderTempDir } from '../commands/space-organize';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;
let root: string;

function write(rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-temp-dirs-'));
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

/* ───────────────────────────── 纯函数 ───────────────────────────── */

describe('tempDirOf（分组口径）', () => {
  test('① 最外层临时目录段优先；嵌套临时目录不拆成两个', () => {
    expect(tempDirOf('outputs/.work/a/b.md')).toBe('outputs/.work');
    expect(tempDirOf('outputs/.work/raw/a.md')).toBe('outputs/.work');
    expect(tempDirOf('每日科技/2026-12-01/raw/x.md')).toBe('每日科技/2026-12-01/raw');
  });

  test('② 只认目录段：文件名恰好叫 raw / tmp 不算', () => {
    expect(tempDirOf('notes/raw')).toBeNull();
    expect(tempDirOf('raw')).toBeNull();
    expect(tempDirOf('notes/a.md')).toBeNull();
  });

  test('③ ⭐ 与 L1 的 isUnderTempDir 同口径（一个判布尔、一个定位目录）', () => {
    for (const p of [
      'outputs/.work/a/b.md',
      '每日科技/2026-12-01/raw/x.md',
      'scripts/_scratch/s.py',
      'notes/a.md',
      'notes/raw',
      'a/.tmp/b/c.md',
    ]) {
      expect(tempDirOf(p) !== null).toBe(isUnderTempDir(p));
    }
  });
});

/* ───────────────────────────── 命令 ───────────────────────────── */

describe('spaceTidyTempDirs', () => {
  test('④ ⭐ 真实体量含**未进索引**的文件（索引里只有 .md）', () => {
    write('outputs/.work/a.md', '# A');
    write('outputs/.work/b.md', '# B');
    // 这两个不进索引（json / py）⇒ L1 面板看不见，但整目录删除会一起删掉
    write('outputs/.work/data.json', '{"a":1}');
    write('outputs/.work/sub/run.py', 'print(1)');
    write('notes/keep.md', '# 保留');
    spaceIndexScan({});

    const r = spaceTidyTempDirs({});
    expect(r.ok).toBe(true);
    const d = r.dirs.find((x) => x.dir === 'outputs/.work');
    expect(d).toBeTruthy();
    expect(d!.indexedCount).toBe(2); // 只有两个 .md 进索引
    expect(d!.fileCount).toBe(4); // ⭐ 磁盘上四个文件都要如实算进去
    expect(d!.dirCount).toBe(1);
    expect(d!.sizeBytes).toBeGreaterThan(0);
    expect(d!.exists).toBe(true);
    // 别的目录不出现
    expect(r.dirs.some((x) => x.dir.startsWith('notes'))).toBe(false);
  });

  test('⑤ ⭐ 受保护文件如实数出来（标过有用 ⇒ 不能顺手删）', () => {
    write('outputs/.work/a.md', '# A');
    write('outputs/.work/b.md', '# B');
    spaceIndexScan({});
    // 把 a.md 标成「有用」
    const { getMainDb } = require('../db') as typeof import('../db');
    getMainDb()
      .prepare("UPDATE kb_file_index SET rating = 'useful' WHERE file_path = ?")
      .run('outputs/.work/a.md');

    const r = spaceTidyTempDirs({});
    const d = r.dirs.find((x) => x.dir === 'outputs/.work')!;
    expect(d.protectedCount).toBe(1);
    expect(d.protectedSamples).toContain('outputs/.work/a.md');
  });

  test('⑥ ⭐ 成稿（frontmatter status: final）同样算受保护', () => {
    write('outputs/.work/final.md', '---\nstatus: final\n---\n\n# 成稿');
    write('outputs/.work/draft.md', '# 草稿');
    spaceIndexScan({});

    const r = spaceTidyTempDirs({});
    const d = r.dirs.find((x) => x.dir === 'outputs/.work')!;
    expect(d.protectedCount).toBe(1);
    expect(d.protectedSamples).toContain('outputs/.work/final.md');
  });

  test('⑦ ⭐ 被别的文件链进来 ⇒ 受保护（有人引用它）', () => {
    write('outputs/.work/target.md', '# 目标');
    write('notes/linker.md', '看看这个 [[target]]');
    spaceIndexScan({});

    const r = spaceTidyTempDirs({});
    const d = r.dirs.find((x) => x.dir === 'outputs/.work')!;
    expect(d.protectedCount).toBeGreaterThanOrEqual(1);
    expect(d.protectedSamples).toContain('outputs/.work/target.md');
  });

  test('⑧ 索引里有、磁盘上已删 ⇒ exists=false（不假装还在）', () => {
    write('outputs/.work/a.md', '# A');
    spaceIndexScan({});
    rmSync(join(root, 'outputs/.work'), { recursive: true, force: true });

    const r = spaceTidyTempDirs({});
    const d = r.dirs.find((x) => x.dir === 'outputs/.work')!;
    expect(d.exists).toBe(false);
    expect(d.fileCount).toBe(0);
  });

  test('⑨ 按真实体量从大到小排（大的排前面）', () => {
    write('a/raw/small.md', 'x');
    write('b/tmp/big.md', 'x'.repeat(5000));
    spaceIndexScan({});

    const r = spaceTidyTempDirs({});
    expect(r.dirs.length).toBeGreaterThanOrEqual(2);
    expect(r.dirs[0]!.sizeBytes).toBeGreaterThanOrEqual(r.dirs[1]!.sizeBytes);
  });
});
