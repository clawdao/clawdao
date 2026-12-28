/**
 * services/space/spaceTidyTempDirs.ts —— 整理面板「整目录删除临时文件夹」的**读侧入口**
 * （v1.0.38 / plan 166 §4.35）。
 *
 * ## 边界
 *
 * - 本文件**只读**：列目录 + 真实体量 + 受保护文件数（sidecar `space_tidy_temp_dirs`）。
 * - **删除不在这里**：仍然走既有的单一机制 `deleteFiles`（`delete_entry` 带 root ⇒ 进
 *   `.trash/`，30 天可还原）—— 不给「整目录删除」另造第二条删除通道。
 *
 * @module services/space/spaceTidyTempDirs
 */

import { invoke } from '../tauri';

export interface SpaceTempDirInfo {
  /** 空间内相对路径 —— 最外层那个临时目录段（如 `outputs/.work`）。 */
  dir: string;
  /** 磁盘上真实存在的文件数（**含未进索引的**）。 */
  fileCount: number;
  dirCount: number;
  /** 磁盘上真实占用字节（含未进索引的）。 */
  sizeBytes: number;
  /** 索引里有的文件数（面板上能看到的那部分）。 */
  indexedCount: number;
  /** 受保护文件数（标过有用 / 成稿 / 被别的文件链进来）。 */
  protectedCount: number;
  protectedSamples: string[];
  /** 目录此刻在磁盘上还在不在。 */
  exists: boolean;
}

export interface SpaceTempDirsResult {
  ok: boolean;
  rootPath: string;
  dirs: SpaceTempDirInfo[];
  error?: string;
}

/** 拉一次临时目录清单（按真实体量从大到小）。 */
export async function fetchTempDirs(): Promise<SpaceTempDirsResult> {
  const raw = await invoke<Record<string, unknown>>('space_tidy_temp_dirs', {});
  const r = raw as Partial<SpaceTempDirsResult>;
  return {
    ok: r.ok === true,
    rootPath: typeof r.rootPath === 'string' ? r.rootPath : '',
    dirs: Array.isArray(r.dirs) ? (r.dirs as SpaceTempDirInfo[]) : [],
    ...(r.error ? { error: r.error } : {}),
  };
}

/** 目录里「面板看不见」的文件数（磁盘真实数 − 索引里有的）。 */
export function unindexedCount(d: SpaceTempDirInfo): number {
  return Math.max(0, d.fileCount - d.indexedCount);
}
