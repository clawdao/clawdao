/**
 * `trash_*` 命令 —— **空间内垃圾箱**（plan 166 W0-4）。
 *
 * ## 为什么必须新建（2026-12-05 取证，不是推测）
 *
 * 全仓删除是 `rmSync(..., { force: true })` **永久删除**，而
 * `docs/helps/11-backup-migration.md:129` 早就写着「应用文件夹误删 →
 * 『设置 → 数据 → 回收站』→ 30 天内可恢复」—— **文档在骗人，回收站根本不存在**。
 *
 * ## 为什么不用 OS 回收站
 *
 * 三平台行为不一致（Windows 回收站是 shell 语义、Linux 多数桌面没有统一入口），
 * 且**记不住元数据**（原路径 / 删除时间 / 大小 / 内容哈希）⇒ 做不了「还原到原位置」
 * 与「当前占用」统计。⇒ 空间根内 `.trash/<timestamp>-<name>` + `trash_entries` 表。
 *
 * ## 约定
 *
 * | 项 | 口径 |
 * |---|---|
 * | 垃圾箱位置 | **被删条目所属 `root` 内**的 `.trash/`（空间 scope 下就是空间根） |
 * | 路径存法 | `original_path` / `trash_path` 都存**相对 root**、用 `/` 分隔（跨平台稳定；读回时 `join`） |
 * | 保留期 | **30 天**（Q7 裁决）；`trash_list` 会顺手清掉超期条目（到期即清，不需要额外调度器） |
 * | 还原 | 原位置已存在 ⇒ **拒绝**（宁可让用户先处理，也不静默覆盖别人的文件） |
 * | 边界 | 一律走 `resolvePath(root, …)` ⇒ `..` / 软链逃逸 / Windows 分隔符越界都被拒 |
 *
 * ## ⚠️ 与 `delete_entry` 的分工
 *
 * - `delete_entry`（有 `root`）⇒ **移入垃圾箱**（本模块的 `moveToTrash`）；
 * - `delete_entry`（无 `root` 的旧形状）⇒ 仍是永久删除 —— 那个形状**没有边界防护**，
 *   不给它配一个「无边界的垃圾箱」（零回归）；
 * - 删**垃圾箱里**的东西 ⇒ 永久删除（用户已经确认要丢掉）。
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from 'fs';
import { basename, dirname, join, relative, sep } from 'path';

import { getMainDb } from '../db';
import { isWithin, resolvePath } from './fs-path';
import { nowRfc3339 } from '../time';

/** 保留期（天）—— Q7 裁决：30 天 + UI 显示占用 + 一键清空。 */
export const TRASH_RETENTION_DAYS = 30;

/** 垃圾箱目录名（相对 root）。 */
export const TRASH_DIR_NAME = '.trash';

/** 一条垃圾箱记录（snake_case，与表列同名）。 */
export interface TrashEntry {
  id: string;
  /** 相对 root 的原路径（`/` 分隔）。 */
  original_path: string;
  /** 相对 root 的垃圾箱内路径（`/` 分隔）。 */
  trash_path: string;
  size: number;
  content_hash: string | null;
  deleted_at: string;
  /** 垃圾箱里的实体还在不在（被外部删掉 ⇒ false，UI 要能显示并允许清记录）。 */
  exists: boolean;
  is_dir: boolean;
}

export interface TrashListResult {
  entries: TrashEntry[];
  /** 本次顺手清掉的超期条目数。 */
  purged: number;
  retention_days: number;
  total_bytes: number;
  count: number;
}

interface TrashRow {
  id: string;
  original_path: string;
  trash_path: string;
  size: number | null;
  content_hash: string | null;
  deleted_at: string | null;
}

/* ------------------------------------------------------------------ 工具 */

/** 把绝对路径转成「相对 root、`/` 分隔」的存法。 */
function toStored(root: string, abs: string): string {
  return relative(root, abs).split('\\').join('/');
}

/** 存法 → 绝对路径（**过 `resolvePath`**，越界一律拒）。 */
function fromStored(root: string, stored: string): string {
  return resolvePath(root, stored);
}

function trashDirOf(root: string): string {
  return join(root, TRASH_DIR_NAME);
}

/**
 * root 的**规范绝对路径**（解析符号链接）。
 *
 * ⚠️ 必须规范化：`delete_entry` 传进来的 target 已经过 `resolvePath`
 * （它把 root 与 target **都** canonicalize 了），若这里用未规范化的 root，
 * `relative(root, abs)` 可能算出 `../..` ⇒ 存进表的路径越界。
 */
function canonicalRoot(root: string): string {
  return realpathSync(root);
}

/**
 * `abs` 是否落在 `root` 的垃圾箱里（含垃圾箱目录本身）。
 *
 * 供 `delete_entry` 判断「用户删的是垃圾箱里的东西 ⇒ 彻底删除」。
 */
export function isInsideTrash(root: string, abs: string): boolean {
  try {
    return isWithin(trashDirOf(canonicalRoot(root)), abs);
  } catch {
    return false;
  }
}

/**
 * 清掉「垃圾箱内、且落在 `abs` 之下」的全部记录行。
 *
 * 用户在垃圾箱里删掉一个**子目录**时，里面可能有好几条记录 ⇒ 一起清，
 * 否则列表里会留下一堆 `exists: false` 的僵尸行。
 */
export function removeTrashRowsUnder(root: string, abs: string): number {
  const rootAbs = canonicalRoot(root);
  let removed = 0;
  for (const row of rowsOf(rootAbs)) {
    let rowAbs: string;
    try {
      rowAbs = fromStored(rootAbs, row.trash_path);
    } catch {
      continue;
    }
    if (rowAbs === abs || isWithin(abs, rowAbs)) {
      getMainDb().prepare('DELETE FROM trash_entries WHERE id = ?').run(row.id);
      removed++;
    }
  }
  return removed;
}

/** 递归求目录大小（字节）。 */
function dirSize(abs: string): number {
  let total = 0;
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const child = join(abs, entry.name);
    if (entry.isDirectory()) total += dirSize(child);
    else if (entry.isFile()) {
      try {
        total += statSync(child).size;
      } catch {
        /* 竞态被删 ⇒ 跳过 */
      }
    }
  }
  return total;
}

function fileHash(abs: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(abs)).digest('hex');
  } catch {
    return null;
  }
}

/** 跨卷移动兜底：`rename` 抛 EXDEV 时退化成「复制 + 删源」。 */
function movePath(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EXDEV') throw err;
    cpSync(from, to, { recursive: true });
    rmSync(from, { recursive: true, force: true });
  }
}

function rowsOf(root: string): TrashRow[] {
  return getMainDb()
    .prepare(
      `SELECT id, original_path, trash_path, size, content_hash, deleted_at
         FROM trash_entries
        WHERE trash_path LIKE ? ESCAPE '\\'
        ORDER BY deleted_at DESC`,
    )
    .all(`${TRASH_DIR_NAME}/%`) as TrashRow[];
}

/** 垃圾箱里的实体是否属于**这个** root（防止拿别的 root 的 id 来还原/删除）。 */
function rowBelongsToRoot(root: string, row: TrashRow): boolean {
  try {
    const abs = fromStored(root, row.trash_path);
    return isWithin(trashDirOf(canonicalRoot(root)), abs);
  } catch {
    return false;
  }
}

function toEntry(root: string, row: TrashRow): TrashEntry {
  let exists = false;
  let isDir = false;
  try {
    const abs = fromStored(root, row.trash_path);
    exists = existsSync(abs);
    if (exists) isDir = statSync(abs).isDirectory();
  } catch {
    exists = false;
  }
  return {
    id: row.id,
    original_path: row.original_path,
    trash_path: row.trash_path,
    size: Number(row.size ?? 0),
    content_hash: row.content_hash ?? null,
    deleted_at: row.deleted_at ?? '',
    exists,
    is_dir: isDir,
  };
}

/* ------------------------------------------------------------ 移入垃圾箱 */

/**
 * 把 `abs`（**已经过 `resolvePath` 边界校验**、且确实存在）移入 `root` 的垃圾箱。
 *
 * @returns 落库后的记录 id。
 */
export function moveToTrash(root: string, abs: string): string {
  const rootAbs = canonicalRoot(root);
  const trashDir = trashDirOf(rootAbs);
  mkdirSync(trashDir, { recursive: true });

  const st = statSync(abs);
  const isDir = st.isDirectory();
  const size = isDir ? dirSize(abs) : st.size;
  // 目录没有「内容哈希」这回事（哈希会随增删文件变化）⇒ 如实存 null
  const contentHash = isDir ? null : fileHash(abs);

  const name = basename(abs);
  // ⭐ 名字里**总是**带 8 位随机后缀（不只是冲突时才加）：
  //   记录是「按调用方给的 root 解释的相对路径」，没有存 root 本身；
  //   若两个 root 的垃圾箱里出现同名实体，A root 就能拿 B 的记录 id 还原/删除到自己的文件上。
  //   随机后缀让这种跨 root 的路径撞车在实践中不可能发生（ids 本来就是 UUID）。
  let trashAbs = join(trashDir, `${Date.now()}-${randomUUID().slice(0, 8)}-${name}`);
  while (existsSync(trashAbs)) {
    trashAbs = join(trashDir, `${Date.now()}-${randomUUID().slice(0, 8)}-${name}`);
  }

  movePath(abs, trashAbs);

  const id = `trash-${randomUUID()}`;
  getMainDb()
    .prepare(
      `INSERT INTO trash_entries
         (id, original_path, trash_path, size, content_hash, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(id, toStored(rootAbs, abs), toStored(rootAbs, trashAbs), size, contentHash, nowRfc3339());
  return id;
}

/** 永久删除一个垃圾箱条目（实体 + 记录行）。 */
function hardDeleteRow(root: string, row: TrashRow): number {
  const abs = fromStored(root, row.trash_path);
  const bytes = Number(row.size ?? 0);
  rmSync(abs, { recursive: true, force: true });
  getMainDb().prepare('DELETE FROM trash_entries WHERE id = ?').run(row.id);
  return bytes;
}

/* ------------------------------------------------------------------ 命令 */

/**
 * `trash_list` —— 列出垃圾箱（**顺手清掉超期条目**）。
 *
 * ⭐ 保留期是「到期即清」：不需要额外调度器，用户打开垃圾箱那一刻就生效；
 *   `purged` 如实回报本次清掉了几条。
 */
export function trashList(args: Record<string, unknown>): TrashListResult {
  const root = String(args.root ?? '');
  if (!root) throw new Error('trash_list requires a root');

  // ⚠️ 保留期**不接参数**（`command-arg-contract` 守卫抓到的真缺陷）：
  //   曾有 `args.retentionDays` 覆盖位，但前端从不传 ⇒ 「传了等于没传」，
  //   而且会让保留期有两个真值（常量 + 入参）。Q7 裁决就是 30 天 ⇒ 只留常量。
  const purged = trashPurgeExpired({ root }).count;

  const entries = rowsOf(root)
    .filter((r) => rowBelongsToRoot(root, r))
    .map((r) => toEntry(root, r));

  return {
    entries,
    purged,
    retention_days: TRASH_RETENTION_DAYS,
    total_bytes: entries.reduce((sum, e) => sum + e.size, 0),
    count: entries.length,
  };
}

/** `trash_purge_expired` —— 清掉超过保留期的条目。 */
export function trashPurgeExpired(args: Record<string, unknown>): { count: number; bytes: number } {
  const root = String(args.root ?? '');
  if (!root) throw new Error('trash_purge_expired requires a root');
  // 同 `trash_list`：保留期只有一个真值 —— `TRASH_RETENTION_DAYS`（不接参数覆盖）
  const cutoff = Date.now() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let count = 0;
  let bytes = 0;
  for (const row of rowsOf(root)) {
    if (!rowBelongsToRoot(root, row)) continue;
    const deletedAt = Date.parse(row.deleted_at ?? '');
    if (!Number.isFinite(deletedAt) || deletedAt > cutoff) continue;
    bytes += hardDeleteRow(root, row);
    count++;
  }
  return { count, bytes };
}

/**
 * `trash_restore` —— 还原到原位置。
 *
 * ⚠️ 原位置已存在 ⇒ **拒绝**（不静默覆盖）。
 */
export function trashRestore(args: Record<string, unknown>): { restored_path: string } {
  const root = String(args.root ?? '');
  const id = String(args.id ?? '');
  if (!root || !id) throw new Error('trash_restore requires root and id');

  const row = rowsOf(root).find((r) => r.id === id);
  if (!row || !rowBelongsToRoot(root, row)) {
    throw new Error(`trash_restore: 垃圾箱里没有这条记录（id=${id}）`);
  }

  const from = fromStored(root, row.trash_path);
  const to = fromStored(root, row.original_path);
  if (!existsSync(from)) {
    throw new Error(`trash_restore: 垃圾箱里的实体已不存在（${row.trash_path}）`);
  }
  if (existsSync(to)) {
    throw new Error(`trash_restore: 原位置已有同名条目，拒绝覆盖（${row.original_path}）`);
  }

  mkdirSync(dirname(to), { recursive: true });
  movePath(from, to);
  getMainDb().prepare('DELETE FROM trash_entries WHERE id = ?').run(row.id);
  return { restored_path: row.original_path };
}

/** `trash_delete` —— 彻底删除一条（不可还原）。 */
export function trashDelete(args: Record<string, unknown>): { bytes: number } {
  const root = String(args.root ?? '');
  const id = String(args.id ?? '');
  if (!root || !id) throw new Error('trash_delete requires root and id');

  const row = rowsOf(root).find((r) => r.id === id);
  if (!row || !rowBelongsToRoot(root, row)) {
    throw new Error(`trash_delete: 垃圾箱里没有这条记录（id=${id}）`);
  }
  return { bytes: hardDeleteRow(root, row) };
}

/** `trash_empty` —— 一键清空（不可还原）。 */
export function trashEmpty(args: Record<string, unknown>): { count: number; bytes: number } {
  const root = String(args.root ?? '');
  if (!root) throw new Error('trash_empty requires a root');

  let count = 0;
  let bytes = 0;
  for (const row of rowsOf(root)) {
    if (!rowBelongsToRoot(root, row)) continue;
    bytes += hardDeleteRow(root, row);
    count++;
  }
  // 实体清完、目录本身留着（下次删东西直接可用；删掉也行，但留着更省事）
  return { count, bytes };
}
