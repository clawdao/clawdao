/**
 * `space_*` 命令 —— **空间根的唯一真值**（plan 166 W0-8 / D13）。
 *
 * ## 为什么这两个命令存在
 *
 * 2026-12-05 取证：空间根的真值**只在渲染进程**（Tauri `settings.json` 的
 * `workspaceRoot`），sidecar 只有默认 `getClawdaoHome()`。用户一旦自定义过空间根：
 *
 *   ① W1-2 的索引下沉（cron 在渲染进程没运行时也要跑）会指向**错的根**；
 *   ② W1-8 的「空间」系统提示词段会注入**错的路径**；
 *   ③ W1-9 的 `space_*` 工具面会读写**错的目录**。
 *
 * ⇒ 真值下沉 sidecar：单行表 `space_settings`（migration 170）+
 *   `space_get_root` / `space_set_root` 两条命令。
 *   FE 的 `workspaceRoot` 降级为**一次性迁移来源**（搬完不再写）。
 *
 * ## 契约
 *
 * | 命令 | 参数 | 返回 |
 * |---|---|---|
 * | `space_get_root` | 无 | `{ rootPath, source: 'db' \| 'default', updatedAt }` |
 * | `space_set_root` | `{ rootPath: string }` | 同上（`source` 恒为 `'db'`） |
 *
 * `source` 必须如实区分「用户配置过」与「回落默认」—— FE 的迁移分支靠它决定
 * 要不要把 Tauri store 里的老值搬过来。
 *
 * ## ⭐ 单一机制
 *
 * - 写 `space_settings` 的**只有** `spaceSetRoot`（守卫
 *   `__tests__/space-root-single-source.test.ts` 扫源码，判据取执行那一行）；
 * - 其它模块要空间根一律调 `resolveSpaceRoot()`，**不许**自己读表或自己回落
 *   `getClawdaoHome()`。
 *
 * ## ⭐ v1.0.39 / plan 184 —— 默认根从 `getClawdaoHome()` 改成 `<clawdaoHome>/workspace`
 *
 * 用户 2026-12-11 原话：「把 `~/ClawDao` 作为空间文件夹有点仓促了，它大量文件夹是
 * 给程序用的，与清理或重置等诸多功能混在一起了」。
 * 已有安装的库里若存着**旧默认**，由 {@link migrateSpaceRootToWorkspace} 一次性迁走；
 * 用户自定义过的根**一律不动**。
 */

import { isAbsolute, resolve as resolvePath } from 'path';
import { mkdirSync } from 'fs';

import { getMainDb } from '../db';
import { expandHomeDir, getClawdaoHome } from '../paths';
import { nowRfc3339 } from '../time';
import { SPACE_ROOT_DIRNAME } from '../../shared/space-root-default';

/** `space_get_root` / `space_set_root` 的返回形状。 */
export interface SpaceRootResult {
  /** 空间根的**绝对路径**（已展开 `~`、已 `resolve`）。 */
  rootPath: string;
  /**
   * `'db'` = 用户配置过（`space_settings` 有行）；
   * `'default'` = 没配置过，回落 {@link defaultSpaceRoot}（= `<clawdaoHome>/workspace`）。
   */
  source: 'db' | 'default';
  /** `space_settings.updated_at`；`source === 'default'` 时为 `null`。 */
  updatedAt: string | null;
}

interface SpaceRootRow {
  root_path: string;
  updated_at: string | null;
}

/**
 * 入参归一化 —— **与 `cwd.ts#validateCwd` 同款防御**：
 * 剥单个前导 BOM（`trim()` 不剥 U+FEFF）、`trim()`、展开 `~`、要求绝对路径。
 *
 * 为什么不接受相对路径：相对路径会被 `resolve()` 按**当前进程 cwd** 展开，
 * 而 sidecar 的 cwd 是 `resources/embedded/agent-server` ⇒ 用户以为指向空间、
 * 实际写到安装目录里（且换一次启动方式就是另一个位置）。
 */
function normalizeRootPath(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error(`space_set_root: rootPath 必须是字符串，收到 ${typeof raw}`);
  }
  const trimmed = raw.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    throw new Error('space_set_root: rootPath 不能为空');
  }
  const expanded = expandHomeDir(trimmed);
  if (!isAbsolute(expanded)) {
    throw new Error(`space_set_root: rootPath 必须是绝对路径，收到：${trimmed}`);
  }
  return resolvePath(expanded);
}

/**
 * **默认空间根** = `<clawdaoHome>/workspace`（plan 184 D1）。
 *
 * ## 为什么不再是 `getClawdaoHome()` 本身
 *
 * 2026-12-11 用户原话：「把 `~/ClawDao` 作为空间文件夹有点仓促了，它大量文件夹是
 * 给程序用的，与清理或重置等诸多功能混在一起了」。
 * 实测：`~/ClawDao` 14G，程序态（`sessions/` `.trash/` `.work/` `outputs/`
 * `projects/` …）与用户知识混在同一个根下 ⇒ 索引 / AI 整理 / 清理面板都会把
 * 程序中间产物当成「空间内容」。
 *
 * ## 单一机制
 *
 * 目录名只有一处真值：`shared/space-root-default.ts#SPACE_ROOT_DIRNAME`
 * （渲染侧的回落路径引同一份，**不许**各写一遍字面量）。
 */
export function defaultSpaceRoot(): string {
  return resolvePath(getClawdaoHome(), SPACE_ROOT_DIRNAME);
}

/** 读单行；表空 ⇒ `null`（**不**在这里回落默认，交给调用方统一处理）。 */
function readRow(): SpaceRootRow | null {
  const db = getMainDb();
  const rows = db
    .prepare('SELECT root_path, updated_at FROM space_settings WHERE id = 1')
    .all() as SpaceRootRow[];
  return rows[0] ?? null;
}

/** `space_get_root` —— 读空间根；没配置过则回落默认并**如实标注** `source`。 */
export function spaceGetRoot(_args?: Record<string, unknown>): SpaceRootResult {
  const row = readRow();
  if (!row) {
    return { rootPath: defaultSpaceRoot(), source: 'default', updatedAt: null };
  }
  return { rootPath: row.root_path, source: 'db', updatedAt: row.updated_at ?? null };
}

/**
 * `space_set_root` —— 写空间根（**唯一写点**）。
 *
 * 目录不存在时创建（`recursive`）—— 索引与 cron 不能对着一个不存在的根空转；
 * 权限位与 `cwd.ts` 的自动建目录一致（`0o700`：用户私有数据根）。
 */
export function spaceSetRoot(args: Record<string, unknown>): SpaceRootResult {
  const rootPath = normalizeRootPath(args.rootPath);
  mkdirSync(rootPath, { recursive: true, mode: 0o700 });

  const db = getMainDb();
  const updatedAt = nowRfc3339();
  db.prepare(
    `INSERT INTO space_settings (id, root_path, updated_at)
     VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       root_path  = excluded.root_path,
       updated_at = excluded.updated_at`,
  ).run(rootPath, updatedAt);

  // ⭐ v1.0.38 / plan 166 W1-2 —— 根变了，索引监听要重挂。
  //   动态 import（space-watcher 反过来 import 本模块 ⇒ 静态 import 会成环）；
  //   `restartSpaceIndexWatcher()` 在「从未启动过监听」时是 no-op（测试里不会漏句柄）。
  void import('../space-watcher')
    .then((m) => m.restartSpaceIndexWatcher())
    .catch(() => {
      /* 监听挂了也有 cron 与检索时刷新兜底 */
    });

  return { rootPath, source: 'db', updatedAt };
}

/**
 * **其它模块要空间根的唯一入口**（W1-2 索引 / W1-8 提示词段 / W1-9 工具面）。
 *
 * 不要在新代码里直接 `getClawdaoHome()` 当空间根 —— 那会在用户自定义过之后
 * 指向错的目录，而且永远不会变红。
 */
export function resolveSpaceRoot(): string {
  return spaceGetRoot().rootPath;
}

/** 一次性迁移的结果（plan 184 D3）。 */
export interface SpaceRootMigrationResult {
  /** 是否真的改了库里的根。 */
  changed: boolean;
  /** 迁移前的根（表空 ⇒ `null`）。 */
  from: string | null;
  /** 迁移后的根（= `defaultSpaceRoot()`）。 */
  to: string;
  /**
   * - `migrated` —— 库里是**旧默认**（`getClawdaoHome()`）⇒ 已改成新默认；
   * - `no-row` —— 没配置过 ⇒ 不写库，只确保默认目录存在；
   * - `already-new-default` —— 已经是新默认；
   * - `custom-root-kept` —— 用户自定义过别的根 ⇒ **一律不动**。
   */
  reason: 'migrated' | 'no-row' | 'already-new-default' | 'custom-root-kept';
}

/**
 * **把「旧默认根」一次性迁到 `<clawdaoHome>/workspace`**（plan 184 D3）。
 *
 * ## 为什么必须迁移库里的行，而不只是改默认值
 *
 * 真机实测（2026-12-11）：`space_settings.root_path = /Users/devuser/ClawDao`、
 * `source = 'db'`（2026-12-06 写入）⇒ **只改默认值对已有安装零效果**。
 *
 * ## 安全边界
 *
 * **只迁「等于旧默认 `getClawdaoHome()`」的行**。用户自己选过别的根
 * （哪怕选的是 `~/ClawDao` 下面的某个子目录）⇒ `custom-root-kept`，一个字节都不动。
 *
 * ## 单一机制
 *
 * 写库仍然只走 `spaceSetRoot()`（守卫 `__tests__/space-root-single-source.test.ts`
 * 断言「写 `space_settings` 的只有本文件」），这里**不**另写一条 UPDATE。
 *
 * ## 幂等
 *
 * 跑第二次时 `root_path` 已是新默认 ⇒ `already-new-default`，无副作用。
 */
export function migrateSpaceRootToWorkspace(): SpaceRootMigrationResult {
  const target = defaultSpaceRoot();
  const row = readRow();

  if (!row) {
    // 没配置过 ⇒ 不写库（保持 `source: 'default'`），但目录要存在：
    // 索引 / cron 不能对着一个不存在的根空转。
    mkdirSync(target, { recursive: true, mode: 0o700 });
    return { changed: false, from: null, to: target, reason: 'no-row' };
  }

  const current = resolvePath(row.root_path);
  if (current === target) {
    mkdirSync(target, { recursive: true, mode: 0o700 });
    return { changed: false, from: current, to: target, reason: 'already-new-default' };
  }
  if (current !== resolvePath(getClawdaoHome())) {
    // 用户自定义根 ⇒ 不动（连目录都不创建）。
    return { changed: false, from: current, to: target, reason: 'custom-root-kept' };
  }

  const written = spaceSetRoot({ rootPath: target });
  return { changed: true, from: current, to: written.rootPath, reason: 'migrated' };
}
