/**
 * **应用级维护命令**的 sidecar 原生实现 —— plan 076 W3。
 *
 * | 命令 | Rust | 说明 |
 * |---|---|---|
 * | `clear_log_files` | `core/reset.rs` | 清空 `~/.clawdao/logs/` 下的文件 |
 * | `detect_legacy_data` | `core/migration.rs` | 报告老数据（`~/.clawdao/`）要不要迁 |
 * | `perform_legacy_migration` | 同上 | 把老数据搬到新家（`~/ClawDao/`） |
 *
 * ## ⭐ 语义逐字照搬（这几条动的是**用户的文件**）
 *
 * - `detect`：**目标目录已存在 ⇒ 一律「不需要迁移」**
 *   （不是「逐项判断」⇒ 一次全新安装之外都不提示）。
 * - `perform`：**逐个子目录**搬；目标已存在 ⇒ 记 `skipped`；
 *   单个失败**不中断**其余（半迁移比全失败好收拾）。
 * - `clear_log_files`：**不递归**子目录（子目录计入 `skipped`）。
 *
 * ⚠️ `reset_app_state` / `restart_app` **不在这里**：
 *   它们要重启/重置**整个桌面应用**（Tauri 运行时）⇒ 浏览器形态无意义
 *   ⇒ 属「Tauri 原生能力」。
 */

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'fs';
import { join } from 'path';

import { getClawdaoConfigHome, getClawdaoHome } from '../paths';

/* ------------------------------------------------------------- 类型 */

/** Rust `LegacyDataReport`（**snake_case** —— 该 struct 没有 rename_all）。 */
export interface LegacyDataReport {
  legacy_dir: string;
  target_dir: string;
  user_data_entries: string[];
  system_config_entries: string[];
  needs_migration: boolean;
}

/** Rust `MigrationFailure`（snake_case）。 */
export interface MigrationFailure {
  subdir: string;
  reason: string;
}

/** Rust `MigrationResult`（snake_case）。 */
export interface MigrationResult {
  moved: string[];
  failed: MigrationFailure[];
  skipped: string[];
}

/** Rust `ClearLogFilesResult`（snake_case）。 */
export interface ClearLogFilesResult {
  cleared: number;
  skipped: number;
}

/* ------------------------------------------------------------- 常量 */

/** Rust `USER_DATA_SUBDIRS`（要搬的老数据子目录）。 */
const USER_DATA_SUBDIRS = [
  'sessions',
  'memories',
  'knowledge',
  'skills',
  'employees',
  'services',
  'voices',
  'videos',
  'images',
  'workspace',
];

/** Rust `SYSTEM_CONFIG_ENTRIES`（只是**信息性**地列出来，不搬）。 */
const SYSTEM_CONFIG_ENTRIES = [
  'auth.json',
  'agent-server.token',
  'models-store.json',
  'providers.json',
  'model-registry.json',
  'runtimes',
  'logs',
];

/* --------------------------------------------------------- 内部工具 */

function listPresentSubdirs(base: string, names: string[]): string[] {
  return names.filter((n) => {
    try {
      return statSync(join(base, n)).isDirectory();
    } catch {
      return false;
    }
  });
}

function listPresentEntries(base: string, names: string[]): string[] {
  return names.filter((n) => existsSync(join(base, n)));
}

/* --------------------------------------------------------- 命令实现 */

/**
 * `detect_legacy_data` —— 报告老数据要不要迁。
 *
 * ⭐ 目标目录**已存在** ⇒ 一律 `needs_migration = false`。
 */
export function detectLegacyData(): LegacyDataReport {
  const legacyDir = getClawdaoConfigHome();
  const targetDir = getClawdaoHome();
  const legacyExists = existsSync(legacyDir) && statSync(legacyDir).isDirectory();

  if (!legacyExists) {
    return {
      legacy_dir: '',
      target_dir: targetDir,
      user_data_entries: [],
      system_config_entries: [],
      needs_migration: false,
    };
  }
  if (existsSync(targetDir)) {
    return {
      legacy_dir: legacyDir,
      target_dir: targetDir,
      user_data_entries: [],
      system_config_entries: [],
      needs_migration: false,
    };
  }
  const userDataEntries = listPresentSubdirs(legacyDir, USER_DATA_SUBDIRS);
  const systemConfigEntries = listPresentEntries(legacyDir, SYSTEM_CONFIG_ENTRIES);
  return {
    legacy_dir: legacyDir,
    target_dir: targetDir,
    user_data_entries: userDataEntries,
    system_config_entries: systemConfigEntries,
    needs_migration: userDataEntries.length > 0,
  };
}

/**
 * `perform_legacy_migration` —— 把老数据搬到新家。
 *
 * ⭐ 逐个子目录搬：目标已存在 ⇒ `skipped`；单个失败**不中断**其余。
 */
export function performLegacyMigration(): MigrationResult {
  const result: MigrationResult = { moved: [], failed: [], skipped: [] };
  const legacyDir = getClawdaoConfigHome();
  const targetDir = getClawdaoHome();

  if (!existsSync(legacyDir) || !statSync(legacyDir).isDirectory()) {
    return result;
  }

  try {
    mkdirSync(targetDir, { recursive: true });
  } catch (err) {
    result.failed.push({
      subdir: '<root>',
      reason: `create_dir_all(${targetDir}) failed: ${err instanceof Error ? err.message : String(err)}`,
    });
    return result;
  }

  for (const sub of USER_DATA_SUBDIRS) {
    const from = join(legacyDir, sub);
    if (!existsSync(from)) continue;
    const to = join(targetDir, sub);
    if (existsSync(to)) {
      result.skipped.push(sub);
      continue;
    }
    try {
      renameSync(from, to);
      result.moved.push(sub);
    } catch (err) {
      result.failed.push({
        subdir: sub,
        reason: `rename ${from} → ${to}: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
  return result;
}

/**
 * `clear_log_files` —— 清空 `~/.clawdao/logs/` 下的文件（**不递归**）。
 *
 * ⭐ 子目录**不删**（计入 `skipped`）。
 */
export function clearLogFiles(): ClearLogFilesResult {
  const result: ClearLogFilesResult = { cleared: 0, skipped: 0 };
  const dir = join(getClawdaoConfigHome(), 'logs');
  if (!existsSync(dir)) return result;

  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (err) {
    throw new Error(`read ${dir}: ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const entry of entries) {
    const path = join(dir, entry);
    try {
      if (statSync(path).isDirectory()) {
        result.skipped += 1;
        continue;
      }
    } catch {
      result.skipped += 1;
      continue;
    }
    try {
      rmSync(path, { force: true });
      result.cleared += 1;
    } catch {
      result.skipped += 1;
    }
  }
  return result;
}
