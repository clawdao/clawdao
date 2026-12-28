/**
 * plan 166 W0-4 —— **垃圾箱**守卫。
 *
 * ⭐ 它守的是 2026-12-05 取证到的「文档在骗人」：
 *   `docs/helps/11-backup-migration.md:129` 写着「误删 → 回收站 → 30 天内可恢复」，
 *   而全仓删除是 `rmSync(..., { force: true })` **永久删除** —— 回收站根本不存在。
 *
 * ## 覆盖
 *
 * 1. 删除 ⇒ 进 `.trash/` + 记 `trash_entries`（原路径 / 大小 / hash / 删除时间）；
 * 2. 还原 ⇒ 内容逐字一致、原位置恢复、记录行消失；
 * 3. 彻底删除 / 一键清空 ⇒ 实体与记录都没了，**不可还原**；
 * 4. 越界路径（`..` / 绝对路径 / 软链逃逸）⇒ 被 `resolvePath` 拒；
 * 5. 保留期：超期条目在 `trash_list` 时被清掉（到期即清）；
 * 6. 顶层 `.trash` 不进文件树、搜不到；删垃圾箱里的东西 = 彻底删除；
 * 7. **无 `root` 的旧形状** ⇒ 仍是永久删除（零回归，不给无边界形状配垃圾箱）。
 *
 * ⚠️ 全部用**临时目录**实测，不写死任何真实路径。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import { deleteEntry, listDirectory, searchFiles } from '../commands/fs';
import {
  trashDelete,
  trashEmpty,
  trashList,
  trashPurgeExpired,
  trashRestore,
  TRASH_DIR_NAME,
  TRASH_RETENTION_DAYS,
} from '../commands/trash';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

let root: string;
let outside: string;

beforeEach(() => {
  const base = mkdtempSync(join(tmpdir(), 'clawdao-trash-'));
  process.env.CLAWDAO_APP_DATA_DIR = join(base, 'appdata');
  _resetMainDbForTests();
  root = join(base, 'space');
  outside = join(base, 'outside');
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

function write(rel: string, content: string): string {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
  return abs;
}

describe('⭐ 删除进垃圾箱（不再是永久删除）', () => {
  test('删文件 ⇒ 移入 .trash + 记原路径/大小/hash/删除时间，原位置消失', () => {
    const abs = write('notes/a.md', '你好，空间');
    deleteEntry({ root, path: 'notes/a.md' });

    expect(existsSync(abs)).toBe(false);
    const list = trashList({ root });
    expect(list.count).toBe(1);
    expect(list.retention_days).toBe(TRASH_RETENTION_DAYS);

    const e = list.entries[0];
    expect(e.original_path).toBe('notes/a.md');
    expect(e.trash_path.startsWith(`${TRASH_DIR_NAME}/`)).toBe(true);
    expect(e.exists).toBe(true);
    expect(e.is_dir).toBe(false);
    expect(e.size).toBe(Buffer.byteLength('你好，空间'));
    expect(typeof e.content_hash).toBe('string');
    expect(Number.isFinite(Date.parse(e.deleted_at))).toBe(true);
    // 实体真的在 .trash 里，内容没变
    expect(readFileSync(join(root, e.trash_path), 'utf-8')).toBe('你好，空间');
    // 占用统计
    expect(list.total_bytes).toBe(e.size);
  });

  test('删目录 ⇒ 整棵进垃圾箱，大小是递归和，content_hash 如实为 null', () => {
    write('dir/one.md', 'a');
    write('dir/sub/two.md', 'bb');
    deleteEntry({ root, path: 'dir' });

    expect(existsSync(join(root, 'dir'))).toBe(false);
    const e = trashList({ root }).entries[0];
    expect(e.is_dir).toBe(true);
    expect(e.content_hash).toBeNull();
    expect(e.size).toBe(3);
    expect(existsSync(join(root, e.trash_path, 'sub', 'two.md'))).toBe(true);
  });

  test('删除幂等：目标不存在 ⇒ 不抛也不产生记录（plan 080 的 400 事故不能回来）', () => {
    expect(() => deleteEntry({ root, path: 'nope.md' })).not.toThrow();
    expect(trashList({ root }).count).toBe(0);
  });

  test('⭐ 还原 ⇒ 原位置恢复、内容逐字一致、记录行消失', () => {
    const abs = write('notes/a.md', '内容不变');
    deleteEntry({ root, path: 'notes/a.md' });
    const id = trashList({ root }).entries[0].id;

    const r = trashRestore({ root, id });
    expect(r.restored_path).toBe('notes/a.md');
    expect(readFileSync(abs, 'utf-8')).toBe('内容不变');
    expect(trashList({ root }).count).toBe(0);
  });

  test('还原时原位置已有同名条目 ⇒ 拒绝（不静默覆盖）', () => {
    write('notes/a.md', '第一版');
    deleteEntry({ root, path: 'notes/a.md' });
    const id = trashList({ root }).entries[0].id;
    write('notes/a.md', '新写的');

    expect(() => trashRestore({ root, id })).toThrow(/拒绝覆盖/);
    expect(readFileSync(join(root, 'notes/a.md'), 'utf-8')).toBe('新写的');
    // 垃圾箱里的那条还在
    expect(trashList({ root }).count).toBe(1);
  });

  test('⭐ 彻底删除 ⇒ 实体与记录都没了，不可还原', () => {
    write('notes/a.md', 'bye');
    deleteEntry({ root, path: 'notes/a.md' });
    const entry = trashList({ root }).entries[0];

    const r = trashDelete({ root, id: entry.id });
    expect(r.bytes).toBe(entry.size);
    expect(existsSync(join(root, entry.trash_path))).toBe(false);
    expect(trashList({ root }).count).toBe(0);
    expect(() => trashRestore({ root, id: entry.id })).toThrow();
  });

  test('⭐ 一键清空 ⇒ 全部不可还原，并如实回报条数与字节', () => {
    write('a.md', 'aaaa');
    write('b.md', 'bb');
    deleteEntry({ root, path: 'a.md' });
    deleteEntry({ root, path: 'b.md' });

    const r = trashEmpty({ root });
    expect(r.count).toBe(2);
    expect(r.bytes).toBe(6);
    expect(trashList({ root }).count).toBe(0);
    expect(existsSync(join(root, TRASH_DIR_NAME))).toBe(true); // 目录留着，下次直接可用
  });

  test('⭐ 保留期：超期条目在 trash_list 时被清掉（到期即清）', () => {
    write('old.md', 'old');
    deleteEntry({ root, path: 'old.md' });
    // 造一条「已超期」的记录：把 deleted_at 改到 31 天前
    const db = getMainDb();
    const past = new Date(Date.now() - (TRASH_RETENTION_DAYS + 1) * 24 * 3600 * 1000).toISOString();
    db.prepare('UPDATE trash_entries SET deleted_at = ?').run(past);

    const list = trashList({ root });
    expect(list.purged).toBe(1);
    expect(list.count).toBe(0);
    // 实体真的被删了（不是只清了记录行）
    expect(readdirSync(join(root, TRASH_DIR_NAME))).toEqual([]);
  });

  test('trash_purge_expired 只清超期的，未超期的留着', () => {
    write('fresh.md', 'fresh');
    write('stale.md', 'stale');
    deleteEntry({ root, path: 'fresh.md' });
    deleteEntry({ root, path: 'stale.md' });
    const db = getMainDb();
    db.prepare('UPDATE trash_entries SET deleted_at = ? WHERE original_path = ?').run(
      new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString(),
      'stale.md',
    );

    expect(trashPurgeExpired({ root }).count).toBe(1);
    const left = trashList({ root }).entries;
    expect(left.map((e) => e.original_path)).toEqual(['fresh.md']);
  });
});

describe('⭐ 边界与可见性', () => {
  test('越界路径被拒：`..` 逃逸 / 绝对路径 / 软链逃逸', () => {
    writeFileSync(join(outside, 'secret.md'), 'secret', 'utf-8');
    write('keep.md', 'keep');

    expect(() => deleteEntry({ root, path: '../outside/secret.md' })).toThrow();
    expect(() => deleteEntry({ root, path: join(outside, 'secret.md') })).toThrow();
    // 软链逃逸：root 内的链接指向 root 外
    symlinkSync(outside, join(root, 'link'));
    expect(() => deleteEntry({ root, path: 'link/secret.md' })).toThrow();

    expect(existsSync(join(outside, 'secret.md'))).toBe(true);
    expect(trashList({ root }).count).toBe(0);
  });

  test('还原 / 彻底删除也过边界校验（记录里的路径不能被篡改着逃出 root）', () => {
    write('a.md', 'a');
    deleteEntry({ root, path: 'a.md' });
    const db = getMainDb();
    db.prepare('UPDATE trash_entries SET original_path = ?').run('../outside/pwned.md');
    const id = trashList({ root }).entries[0].id;

    expect(() => trashRestore({ root, id })).toThrow();
    expect(existsSync(join(outside, 'pwned.md'))).toBe(false);
  });

  test('⭐ 顶层 .trash 不进文件树，也搜不到', () => {
    write('a.md', 'a');
    deleteEntry({ root, path: 'a.md' });

    const names = listDirectory({ root, path: '.' }).map((e) => e.name);
    expect(names).not.toContain(TRASH_DIR_NAME);
    // ⭐ 被删的东西搜不到（垃圾箱不是「还在空间里」）
    expect(searchFiles({ root, query: 'a.md' })).toEqual([]);
    // 空间里还活着的文件照常搜得到
    write('b.md', 'b');
    expect(searchFiles({ root, query: 'b.md' }).map((e) => e.path)).toEqual(['b.md']);
  });

  test('⭐ 删垃圾箱里的东西 = 彻底删除（并清掉记录行）', () => {
    write('a.md', 'a');
    deleteEntry({ root, path: 'a.md' });
    const entry = trashList({ root }).entries[0];

    deleteEntry({ root, path: entry.trash_path });
    expect(existsSync(join(root, entry.trash_path))).toBe(false);
    expect(trashList({ root }).count).toBe(0);
  });

  test('⭐ 无 root 的旧形状 ⇒ 仍是永久删除（零回归）', () => {
    const abs = write('legacy.md', 'legacy');
    deleteEntry({ path: abs });
    expect(existsSync(abs)).toBe(false);
    expect(existsSync(join(root, TRASH_DIR_NAME))).toBe(false);
    expect(trashList({ root }).count).toBe(0);
  });

  test('⭐ 空间根已不存在（被整个挪走 / 删掉）⇒ trash_* 不抛，垃圾箱如实为空', () => {
    write('a.md', 'a');
    deleteEntry({ root, path: 'a.md' });
    expect(trashList({ root }).count).toBe(1);

    // 根没了：realpathSync 会抛 ENOENT ⇒ 垃圾箱面板**不能**因此白屏报错
    const gone = join(root, '..', 'space-gone');
    expect(existsSync(gone)).toBe(false);

    const list = trashList({ root: gone });
    expect(list.entries).toEqual([]);
    expect(list.count).toBe(0);
    expect(list.total_bytes).toBe(0);
    // 还原 / 彻底删除 / 清空 / 清超期：都只是「找不到东西」，不许抛
    expect(() => trashRestore({ root: gone, id: 'trash-none' })).toThrow(/没有这条记录/);
    expect(() => trashDelete({ root: gone, id: 'trash-none' })).toThrow(/没有这条记录/);
    expect(trashEmpty({ root: gone })).toEqual({ count: 0, bytes: 0 });
    expect(trashPurgeExpired({ root: gone })).toEqual({ count: 0, bytes: 0 });

    // ⭐ 原 root 的记录与实体**一条都不许被动过**（不能因为「查不到」就顺手清库）
    expect(trashList({ root }).count).toBe(1);
    expect(readdirSync(join(root, TRASH_DIR_NAME))).toHaveLength(1);
  });
});
