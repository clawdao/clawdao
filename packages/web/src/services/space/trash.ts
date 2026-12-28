/**
 * services/space/trash —— **垃圾箱在渲染进程的唯一出口**（plan 166 W0-4）。
 *
 * ## 为什么需要它
 *
 * 删除以前是 `rmSync` 永久删除，而 `docs/helps/11-backup-migration.md` 早就写着
 * 「误删 → 回收站 → 30 天内可恢复」—— 文档在骗人。W0-4 把它变成真的：
 * 删除 ⇒ 移入 `<root>/.trash/` + 记 `trash_entries`；这里只做**类型安全的调用封装**。
 *
 * ## 契约（sidecar `commands/trash.ts`）
 *
 * | 命令 | 参数 | 返回 |
 * |---|---|---|
 * | `trash_list` | `{ root }` | `{ entries, purged, retention_days, total_bytes, count }` |
 * | `trash_restore` | `{ root, id }` | `{ restored_path }`（原位置已存在 ⇒ 抛错，不覆盖） |
 * | `trash_delete` | `{ root, id }` | `{ bytes }`（彻底删除，不可还原） |
 * | `trash_empty` | `{ root }` | `{ count, bytes }` |
 *
 * ⚠️ **返回值必须校验**（React #31 的教训，见 `services/space/spaceRoot.ts`）：
 * 拿到形状不对的东西就抛错，让调用方显示错误，而不是把 `undefined` 塞进 state。
 */

import { invoke } from '../tauri';

/** 一条垃圾箱记录。 */
export interface TrashEntry {
  id: string;
  /** 相对 root 的原路径（`/` 分隔）。 */
  original_path: string;
  /** 相对 root 的垃圾箱内路径。 */
  trash_path: string;
  size: number;
  content_hash: string | null;
  deleted_at: string;
  /** 垃圾箱里的实体还在不在（被外部删掉 ⇒ false）。 */
  exists: boolean;
  is_dir: boolean;
}

export interface TrashListResult {
  entries: TrashEntry[];
  /** 本次顺手清掉的超期条目数（保留期默认 30 天，到期即清）。 */
  purged: number;
  retention_days: number;
  total_bytes: number;
  count: number;
}

function assertList(raw: unknown): TrashListResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`trash_list returned a non-object value (${typeof raw})`);
  }
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.entries)) {
    throw new Error('trash_list returned an invalid entries field');
  }
  return {
    entries: r.entries as TrashEntry[],
    purged: Number(r.purged ?? 0),
    retention_days: Number(r.retention_days ?? 30),
    total_bytes: Number(r.total_bytes ?? 0),
    count: Number(r.count ?? (r.entries as unknown[]).length),
  };
}

/** 列垃圾箱（sidecar 会顺手清掉超期条目）。 */
export async function listTrash(rootPath: string): Promise<TrashListResult> {
  return assertList(await invoke<unknown>('trash_list', { root: rootPath }));
}

/** 还原到原位置（原位置已有同名条目 ⇒ sidecar 抛错，不覆盖）。 */
export async function restoreTrashEntry(
  rootPath: string,
  id: string,
): Promise<{ restored_path: string }> {
  return invoke<{ restored_path: string }>('trash_restore', { root: rootPath, id });
}

/** 彻底删除一条（不可还原）。 */
export async function deleteTrashEntry(rootPath: string, id: string): Promise<{ bytes: number }> {
  return invoke<{ bytes: number }>('trash_delete', { root: rootPath, id });
}

/** 一键清空（不可还原）。 */
export async function emptyTrash(rootPath: string): Promise<{ count: number; bytes: number }> {
  return invoke<{ count: number; bytes: number }>('trash_empty', { root: rootPath });
}

/** 人类可读的占用（`1.2 MB` / `800 B`）。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}
