/**
 * `space_tidy_temp_dirs` —— 列出空间里的**临时目录**及其**真实体量**
 * （v1.0.38 / plan 166 §4.35，用户 2026-12-08 批注「能否直接删除临时文件夹及其文件」）。
 *
 * ## 为什么需要它
 *
 * L1 规则层（`space-organize.ts` 的 `temp-dir`）**只看得见索引里的文件**：
 * 临时目录里的 `json` / `png` / `py` 不进索引 ⇒ 面板上那 136 条只是「冰山一角」。
 * 用户要的是「**整个临时文件夹连同里面的东西一起删**」，那就必须知道：
 *
 * - 这个目录**在磁盘上**到底有多少文件 / 多大（含未索引的）；
 * - 里面有没有**不能顺手删掉**的东西（用户标过「有用」/ 成稿 / 被别的文件链进来）。
 *
 * ## 它**不做**什么
 *
 * - **不删任何东西**：删除仍然只走既有单一机制 `delete_entry`（带 root ⇒ 进 `.trash/`，
 *   30 天可还原；见 `commands/fs.ts` + `commands/trash.ts`），由渲染侧调 `deleteFiles`。
 * - **不写第二份临时目录名字表**：名字表唯一真值是 `workspace-hygiene.isTempDirName`
 *   （L1 规则、plan 168 清理器、提示词共用）。
 * - **不写第二份边统计**：`buildPriorityContext`（`space-ai-candidates.ts`）是唯一实现。
 *
 * ## 「受保护」判据（与 L1 的两条护栏同口径，只会更严）
 *
 * L1 建议删除时已经排除了「标过有用」和「被链进来」的文件；整目录删除会**连带**删掉它们，
 * 所以这里把它们如实数出来交给用户决定（面板默认不勾选受保护的目录）。
 * 成稿（`final`）是只读锚点 ⇒ 同样算受保护。
 *
 * @module server/commands/space-tidy-temp-dirs
 */

import { lstatSync, readdirSync } from 'fs';
import { join } from 'path';

import { resolveSpaceRoot } from './space';
import { loadSpaceIndexRows, type SpaceIndexRow } from './space-links';
import { buildPriorityContext } from './space-ai-candidates';
import { deriveSpaceMaturity } from './space-rating';
import { isTempDirName } from '../workspace-hygiene';

/** 最多回多少个受保护文件例子（只给用户看原因，不做全量清单）。 */
export const TEMP_DIR_PROTECTED_SAMPLES = 3;

export interface SpaceTempDirInfo {
  /** 空间内相对路径 —— **最外层**那个临时目录段（如 `outputs/.work`）。 */
  dir: string;
  /** 磁盘上真实存在的文件数（**含未进索引的**）。 */
  fileCount: number;
  /** 磁盘上的子目录数。 */
  dirCount: number;
  /** 磁盘上真实占用字节（**含未进索引的**）。 */
  sizeBytes: number;
  /** 索引里有的文件数（L1 面板上能看到的那部分）。 */
  indexedCount: number;
  /** 受保护文件数（标过有用 / 成稿 / 被别的文件链进来）。 */
  protectedCount: number;
  /** 受保护文件例子（最多 `TEMP_DIR_PROTECTED_SAMPLES` 个）。 */
  protectedSamples: string[];
  /** 目录此刻在磁盘上还在不在（索引里有、磁盘上已删 ⇒ false）。 */
  exists: boolean;
}

export interface SpaceTempDirsResult {
  ok: boolean;
  rootPath: string;
  dirs: SpaceTempDirInfo[];
  error?: string;
}

/**
 * 一个索引路径属于哪个**最外层**临时目录（没有 ⇒ null）。纯函数。
 *
 * ⭐ 与 L1 的 `isUnderTempDir` 同口径（都只认**目录段**、都用 `isTempDirName`），
 * 区别只是这里要**定位到目录**而不是判断布尔。
 */
export function tempDirOf(filePath: string): string | null {
  const segments = (filePath ?? '').split('/');
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (isTempDirName(segments[i]!)) return segments.slice(0, i + 1).join('/');
  }
  return null;
}

/** 目录在磁盘上的真实体量（不跟随软链 —— 软链指向空间外的东西，不能算进来）。 */
function measureDir(abs: string): { fileCount: number; dirCount: number; sizeBytes: number } {
  let fileCount = 0;
  let dirCount = 0;
  let sizeBytes = 0;
  const stack = [abs];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let names: string[];
    try {
      names = readdirSync(cur);
    } catch {
      continue; // 读不到就当没有（如实：只少算，不假装）
    }
    for (const name of names) {
      const full = join(cur, name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        dirCount += 1;
        stack.push(full);
      } else if (st.isFile()) {
        fileCount += 1;
        sizeBytes += st.size;
      }
    }
  }
  return { fileCount, dirCount, sizeBytes };
}

/** 这一行是不是「不能顺手删掉」的（与 L1 护栏同口径 + 成稿）。 */
function isProtectedRow(row: SpaceIndexRow, hasIn: Set<string>): boolean {
  if (row.rating === 'useful') return true;
  if (deriveSpaceMaturity(row.rating, row.frontmatterStatus) === 'final') return true;
  return hasIn.has(row.filePath);
}

/**
 * 列出空间里的临时目录（按真实体量从大到小）。
 *
 * ⚠️ **不接 `root`**：与索引 / L1 扫描同一条规矩，永远只对 `resolveSpaceRoot()` 生效。
 */
export function spaceTidyTempDirs(_args: Record<string, unknown>): SpaceTempDirsResult {
  try {
    const root = resolveSpaceRoot();
    const rows = loadSpaceIndexRows(root);
    const ctx = buildPriorityContext(rows, Date.now());

    const grouped = new Map<string, SpaceIndexRow[]>();
    for (const row of rows) {
      const dir = tempDirOf(row.filePath);
      if (!dir) continue;
      const list = grouped.get(dir);
      if (list) list.push(row);
      else grouped.set(dir, [row]);
    }

    const dirs: SpaceTempDirInfo[] = [];
    for (const [dir, dirRows] of grouped) {
      const abs = join(root, dir);
      let measured = { fileCount: 0, dirCount: 0, sizeBytes: 0 };
      let exists = true;
      try {
        const st = lstatSync(abs);
        if (!st.isDirectory()) exists = false;
        else measured = measureDir(abs);
      } catch {
        exists = false; // 索引里有、磁盘上已经没了
      }

      const protectedRows = dirRows.filter((r) => isProtectedRow(r, ctx.hasIn));
      dirs.push({
        dir,
        fileCount: measured.fileCount,
        dirCount: measured.dirCount,
        sizeBytes: measured.sizeBytes,
        indexedCount: dirRows.length,
        protectedCount: protectedRows.length,
        protectedSamples: protectedRows.slice(0, TEMP_DIR_PROTECTED_SAMPLES).map((r) => r.filePath),
        exists,
      });
    }

    dirs.sort((a, b) => b.sizeBytes - a.sizeBytes || a.dir.localeCompare(b.dir));
    return { ok: true, rootPath: root, dirs };
  } catch (err) {
    return {
      ok: false,
      rootPath: '',
      dirs: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
