/**
 * src/paths.ts — single source of truth for ClawDao root paths in the
 * sidecar (Bun process).
 *
 * Mirrors `apps/desktop/src-tauri/src/core/paths.rs`. The two runtimes
 * can't share a module (Rust vs TS), so this file is the canonical
 * TS-side definition — keep it in sync with the Rust version whenever
 * one changes.
 *
 * ## The two roots
 *
 * - `getClawdaoHome()`    → user data (projects, sessions, memories…)
 *                            default `~/ClawDao`, env `CLAWDAO_HOME`
 * - `getClawdaoConfigHome()` → system config / runtime (auth.json,
 *                            agent-server.token, runtimes/, logs/)
 *                            default `~/.clawdao` — no env override;
 *                            the OS dot-folder convention is the
 *                            entire reason this dir lives in $HOME
 *                            under a hidden name in the first place.
 *
 * Direct module-level `os.homedir()` reads anywhere else in the
 * sidecar are bugs — route through these helpers instead.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync, rmSync, statSync, writeFileSync } from 'fs';
import { resolve as resolvePath, join as joinPath, dirname as dirnamePath } from 'path';
import { homedir } from 'os';
// 主库同样用 `node:sqlite`（见 `db.ts`）；这里是给 WKWebView 的 LocalStorage 库做行合并。
import { DatabaseSync } from 'node:sqlite';

import { SPACE_ARCHIVE_DIRNAME } from '../shared/space-root-default';

/** Default dirname for the user data root (was `workspace`, renamed 2026-07-22). */
export const CLAWDAO_HOME_DIRNAME = 'ClawDao';

/** Returns the canonical ClawDao user data root. Env: `CLAWDAO_HOME`.
 *  Default: `$HOME/<CLAWDAO_HOME_DIRNAME>`. */
export function getClawdaoHome(): string {
  const fromEnv = readEnvDir(process.env.CLAWDAO_HOME);
  if (fromEnv) return fromEnv;
  return resolvePath(process.env.HOME ?? homedir(), CLAWDAO_HOME_DIRNAME);
}

/**
 * **产物归档根** = `<clawdaoHome>/.archive`（v1.0.39 / plan 184 D2）。
 *
 * ## 为什么归档不再写进空间根
 *
 * plan 168 起，回合/项目结束时的产物会归档到 `<空间根>/projects/<项目名>/outputs/`。
 * plan 184 把空间根改成 `<clawdaoHome>/workspace`（只放知识）之后，若归档锚点仍跟着
 * 空间根走，**每回合产生的产物副本会重新把空间堆满** —— 正是用户要避免的。
 * ⇒ 归档锚点搬出空间，落在 `<clawdaoHome>/.archive/projects/<项目名>/outputs/`。
 *
 * ⚠️ 纯路径函数（不读库、不建目录）⇒ 归档不会再因为「空间根读不到」而整轮跳过。
 * 目录名只有一处真值：`shared/space-root-default.ts#SPACE_ARCHIVE_DIRNAME`。
 */
export function getClawdaoArchiveRoot(): string {
  return resolvePath(getClawdaoHome(), SPACE_ARCHIVE_DIRNAME);
}

/**
 * v1.0.33 / plan 072 —— 读「目录型」环境变量。
 *
 * ## 为什么不能直接 `process.env.X`
 *
 * `process.env.X = undefined`（**赋 undefined 值**，而不是 delete）在 Node /
 * Bun 里会把环境变量设成**字符串 `"undefined"`**。于是
 * `if (fromEnv && fromEnv.length > 0)` 这个判空**拦不住它** ⇒ 后面所有
 * 拼出来的路径都变成 `undefined/...`：
 *
 *   - sidecar 会把自己的 `models.json` / `auth.json` / `agent-server.db`
 *     写到**当前工作目录下的 `undefined/`** 里（真实配置读不到）；
 *   - 而且那是个**相对路径** ⇒ 换个 CWD 就是另一份状态。
 *
 * 真实踩坑：三个单测（bus-event-log / ws-bus-fallback /
 * active-session-state）的 `afterEach` 里写着
 * `process.env.CLAWDAO_CONFIG_HOME = savedClawdaoConfigHome;` ——
 * saved 为 undefined 时就注入了 `"undefined"`。已一并修掉（那三处现在
 * 「有值才写回去」），但**路径解析这一层也必须自己站住**：环境变量是外部
 * 输入，不能假设它一定合法。
 */
function readEnvDir(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // 「字面量 undefined / null」不是有效目录 —— 当作没设。
  if (trimmed === 'undefined' || trimmed === 'null') return null;
  return trimmed;
}

/** Returns the canonical ClawDao system config root. Env: `CLAWDAO_CONFIG_HOME`.
 *  Default: `$HOME/.clawdao/`. The env override is a v1.0.29 (plan 045)
 *  addition — test suites for db.ts / bus-event-log.ts redirect the
 *  persistent state to a tmpdir without touching `~/.clawdao/`. The
 *  Rust side does the same thing via `core/paths::clawdao_config_home`;
 *  keep this in sync with that. */
export function getClawdaoConfigHome(): string {
  const fromEnv = readEnvDir(process.env.CLAWDAO_CONFIG_HOME);
  if (fromEnv) return fromEnv;
  return resolvePath(process.env.HOME ?? homedir(), '.clawdao');
}

/** Expand `~` / `$HOME` prefixes at the start of `path`. Used for
 *  tilde-prefixed literals handed in from the renderer (e.g. the
 *  `~/.clawdao/...` strings in `ensure_user_skills_dir` invoke args).
 *  Returns the input unchanged when no prefix matches. */
/**
 * v1.0.33 / plan 076 W3 —— **主数据库**（ClawDao 的业务数据）所在的目录。
 *
 * ⭐ 为什么 sidecar 必须知道这个路径：业务命令正从 Rust 搬进 sidecar ⇒
 *   两边会**同时**读写**同一个数据库文件** ⇒ 路径必须**逐字一致**，
 *   否则「桌面端建的员工，浏览器端看不见」这种 bug 极难查。
 *
 * ⭐ 它镜像 Tauri 的 `app.path().app_data_dir()`（Rust 侧 `lib.rs:307` 用它建库）：
 *   - macOS   → `$HOME/Library/Application Support/<bundleId>`
 *   - Windows → `%APPDATA%\<bundleId>`
 *   - Linux   → `$XDG_DATA_HOME/<bundleId>`（默认 `~/.local/share/<bundleId>`）
 *
 * ⚠️ `bundleId` 必须与 `apps/desktop/src-tauri/tauri.conf.json` 的 `identifier`
 *   **完全一致** —— 有守卫（`__tests__/appDataDir.test.ts`）盯着这件事。
 *
 * ⚠️ 2026-12-28：bundle id 由 `net.ddn.clawdao` 改为 **`net.clawdao`**（ddn.net 已下线）。
 *   老用户的数据目录跟着换 ⇒ 启动时做一次性自动迁移，见本文件下方
 *   「旧数据目录自动迁移」一节（`ensureLegacyAppDataMigrated`）。
 */
export const CLAWDAO_BUNDLE_ID = 'net.clawdao';

/** 旧 bundle id（2026-12-28 之前）—— **只用于旧数据目录自动迁移**，不要再拿它建路径。 */
export const LEGACY_CLAWDAO_BUNDLE_ID = 'net.ddn.clawdao';

/** 迁移完成的标记文件名（写在新数据目录根，有了它就永不重复搬）。 */
export const APP_DATA_MIGRATION_MARKER = '.migrated-from-net.ddn.clawdao';

/** 主数据库文件名（Rust 侧 `Database::new` 用的是同一个名字）。 */
export const CLAWDAO_MAIN_DB_FILENAME = 'clawdao.db';

/**
 * 按 Tauri `app_data_dir()` 的约定，把「平台根 + bundle id」拼成数据目录。
 *
 * ⭐ 抽出来是为了让**旧 bundle id** 也能用同一条规则算路径（迁移时要比对两个目录）
 *   —— 两处各写一遍平台分支迟早会漂。
 *
 * 环境变量 `CLAWDAO_APP_DATA_DIR` **不在这里**处理（调用方先判 override）。
 */
export function resolveAppDataDirForBundle(
  bundleId: string,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  if (platform === 'darwin') {
    return resolvePath(home, 'Library', 'Application Support', bundleId);
  }
  if (platform === 'win32') {
    const appData = env.APPDATA;
    return appData
      ? resolvePath(appData, bundleId)
      : resolvePath(home, 'AppData', 'Roaming', bundleId);
  }
  // Linux / 其它：XDG 约定
  const xdg = env.XDG_DATA_HOME;
  return xdg
    ? resolvePath(xdg, bundleId)
    : resolvePath(home, '.local', 'share', bundleId);
}

/**
 * 主数据库目录（= Tauri 的 app_data_dir）。
 *
 * 环境变量 `CLAWDAO_APP_DATA_DIR` 可覆盖（**只给 sidecar 用** —— Rust 那边
 * 没法注入）；**不设它时与 Rust 完全一致** ⇒ 两边指着同一个文件。
 */
export function getClawdaoAppDataDir(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const fromEnv = readEnvDir(env.CLAWDAO_APP_DATA_DIR);
  if (fromEnv) return fromEnv;
  return resolveAppDataDirForBundle(CLAWDAO_BUNDLE_ID, env, platform);
}

/* ═══════════════════════ 旧数据目录自动迁移（2026-12-28）═══════════════════════
 *
 * 背景：bundle id 由 `net.ddn.clawdao` → `net.clawdao`。Tauri 的 `app_data_dir()`
 * 就是 `<平台根>/<bundle id>` ⇒ 老用户的主数据库（`clawdao.db`）、`models/`、
 * `stage/` 全留在旧目录里，新版会「打开一个空库」= 用户看到的员工/会话全没了。
 * ⇒ 首次启动做**一次性迁移**：旧目录有数据、新目录「实质为空」时把旧目录搬过去，
 * 并写标记文件 `.migrated-from-net.ddn.clawdao`，永不重复搬。
 *
 * ⭐⭐ **桌面端的主迁移在 Rust 侧**（`apps/desktop/src-tauri/src/core/bundle_migration.rs`，
 *   `tauri::Builder` 之前跑 —— 那时 WebView / Tauri Store 都还没打开；它还负责 WebKit /
 *   Preferences / Cookie / Caches 这些同样以 bundle id 命名的目录）。本文件这套是
 *   **sidecar 独立运行（daemon / 浏览器形态）时的兜底**，两边共用同一个标记文件与同一套规则，
 *   谁先跑谁搬，另一个看到标记就跳过。
 *
 * 规则（用户 2026-12-28 拍板）：
 *   ① 新目录是首选。
 *   ② 旧目录存在且**有数据**、新目录**不存在或实质为空** ⇒ 递归搬到新目录。
 *   ③ 搬完在**新目录根**写标记文件；标记存在 ⇒ 直接返回，不再动盘。
 *   ④ 新旧**同时存在（都有数据）** ⇒ 什么都不做，只记日志，绝不覆盖用户的新数据。
 *   ⑤ 旧目录搬完**改名为 `<旧目录>.migrated-backup`**（不是删除）：搬移失败也绝不丢数据，
 *      用户确认新版正常后可自己删掉那个备份目录。
 *
 * ⚠️ 「实质为空」的定义 = **目录树里一个文件都没有**（只有空目录也算空）。
 *   原因：Rust 的 `core::bootstrap::run()` 在 sidecar 启动**之前**就已在 app_data_dir 里
 *   建了 `models/`、`stage/` 等空骨架目录 ⇒ 只判 `readdir().length === 0` 会把
 *   正常老用户误判成「新目录已有数据」而**整个迁移被跳过**（真机必现）。
 */

export type AppDataMigrationStatus =
  /** 旧目录已搬到新目录（并写了标记） */
  | 'migrated'
  /** 标记文件已存在 ⇒ 之前搬过，本次跳过 */
  | 'already-migrated'
  /** 旧目录不存在 / 里面没数据 */
  | 'no-legacy'
  /** 新目录里有真数据 ⇒ 不动（记日志，不覆盖） */
  | 'target-in-use'
  /** 复制 / 改名失败 ⇒ 旧目录原样保留 */
  | 'failed'
  /** 显式设了 `CLAWDAO_APP_DATA_DIR` ⇒ 用户/测试自己指定了目录，不迁移 */
  | 'skipped-env-override';

export interface AppDataMigrationResult {
  status: AppDataMigrationStatus;
  /** 旧数据目录（`…/net.ddn.clawdao`） */
  from: string;
  /** 新数据目录（`…/net.clawdao`） */
  to: string;
  /** 标记文件绝对路径 */
  marker: string;
  /** 人读说明（调用方写日志用） */
  detail: string;
}

/** 目录树里是否存在**任何一个文件**（只有空目录 ⇒ false）。符号链接当文件算。 */
function treeHasFiles(dir: string): boolean {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return false;
  }
  for (const name of entries) {
    const p = joinPath(dir, name);
    let st;
    try {
      st = statSync(p); // 跟随软链：指向文件就算「有数据」
    } catch {
      // 失效的软链 ⇒ 当作「有东西」（宁可不动盘，也不要误覆盖）
      return true;
    }
    if (st.isDirectory()) {
      if (treeHasFiles(p)) return true;
    } else {
      return true;
    }
  }
  return false;
}

/**
 * **纯函数**（只依赖入参路径，不读 env、不算平台）⇒ 可直接单测。
 *
 * 迁移 `legacyDir` → `targetDir`（见上面 ①~⑤ 规则）。
 */
export function migrateLegacyAppDataDir(opts: {
  legacyDir: string;
  targetDir: string;
  markerFilename?: string;
  /** 注入时钟（测试用），默认 `new Date()` */
  now?: () => Date;
}): AppDataMigrationResult {
  const { legacyDir, targetDir } = opts;
  const marker = joinPath(targetDir, opts.markerFilename ?? APP_DATA_MIGRATION_MARKER);
  const base = { from: legacyDir, to: targetDir, marker };

  if (existsSync(marker)) {
    return { ...base, status: 'already-migrated', detail: `已迁移过（标记：${marker}）` };
  }
  if (!existsSync(legacyDir) || !treeHasFiles(legacyDir)) {
    return { ...base, status: 'no-legacy', detail: '旧数据目录不存在或没有数据' };
  }
  if (existsSync(targetDir) && treeHasFiles(targetDir)) {
    return {
      ...base,
      status: 'target-in-use',
      detail: '新旧数据目录同时有数据 ⇒ 不迁移（保留现状，请人工确认）',
    };
  }

  // 先复制到一个**同级的临时目录**，复制成功后再原子改名 ⇒ 不会留下「搬了一半的新目录」。
  const staged = joinPath(
    dirnamePath(targetDir),
    `.${CLAWDAO_BUNDLE_ID}.migrating-${process.pid}-${Date.now()}`,
  );
  try {
    rmSync(staged, { recursive: true, force: true });
    mkdirSync(dirnamePath(targetDir), { recursive: true });
    cpSync(legacyDir, staged, { recursive: true, force: true, preserveTimestamps: true });
    // 新目录此时只可能是「实质为空」的骨架（Rust bootstrap 建的 models/ stage/）⇒ 去掉。
    if (existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true });
    renameSync(staged, targetDir);
    writeFileSync(
      marker,
      JSON.stringify(
        { from: legacyDir, to: targetDir, at: (opts.now ?? (() => new Date()))().toISOString() },
        null,
        2,
      ) + '\n',
      { mode: 0o600 },
    );
  } catch (e) {
    // 失败 ⇒ 清掉半成品，旧目录原样不动（绝不丢数据）。
    try {
      rmSync(staged, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
    return {
      ...base,
      status: 'failed',
      detail: `迁移失败（旧数据目录未改动）：${e instanceof Error ? e.message : String(e)}`,
    };
  }

  // 旧目录改名为备份（不删 ⇒ 复制有损也有退路；同时避免下次启动再被当成「旧数据」）。
  let backupNote = '';
  const backup = `${legacyDir}.migrated-backup`;
  try {
    if (existsSync(backup)) rmSync(backup, { recursive: true, force: true });
    renameSync(legacyDir, backup);
    backupNote = `；旧目录已改名为备份：${backup}`;
  } catch (e) {
    backupNote = `；旧目录改名备份失败（可手动删除）：${e instanceof Error ? e.message : String(e)}`;
  }

  return {
    ...base,
    status: 'migrated',
    detail: `已把旧数据目录迁移到新目录${backupNote}`,
  };
}

/**
 * 找「该不该做一次性迁移、做完/没做」—— **启动早期（读写 DB 之前）调一次**。
 *
 * ⚠️ 显式设了 `CLAWDAO_APP_DATA_DIR`（dev 隔离 / 测试）⇒ 直接跳过：
 *    那时 target 是用户自己指的目录，跟 bundle id 无关，搬过去只会弄脏它。
 *
 * ⚠️ **永不抛异常**：迁移失败不能让启动挂掉（旧目录原样保留，新版照常跑）。
 */
export function ensureLegacyAppDataMigrated(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): AppDataMigrationResult {
  const targetDir = getClawdaoAppDataDir(env, platform);
  if (readEnvDir(env.CLAWDAO_APP_DATA_DIR)) {
    return {
      status: 'skipped-env-override',
      from: resolveAppDataDirForBundle(LEGACY_CLAWDAO_BUNDLE_ID, env, platform),
      to: targetDir,
      marker: joinPath(targetDir, APP_DATA_MIGRATION_MARKER),
      detail: '设了 CLAWDAO_APP_DATA_DIR ⇒ 跳过自动迁移',
    };
  }
  try {
    return migrateLegacyAppDataDir({
      legacyDir: resolveAppDataDirForBundle(LEGACY_CLAWDAO_BUNDLE_ID, env, platform),
      targetDir,
    });
  } catch (e) {
    return {
      status: 'failed',
      from: resolveAppDataDirForBundle(LEGACY_CLAWDAO_BUNDLE_ID, env, platform),
      to: targetDir,
      marker: joinPath(targetDir, APP_DATA_MIGRATION_MARKER),
      detail: `迁移异常（已忽略，不影响启动）：${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/** 主数据库的绝对路径（macOS：`~/Library/Application Support/net.clawdao/clawdao.db`）。 */
export function getClawdaoMainDbPath(): string {
  return resolvePath(getClawdaoAppDataDir(), CLAWDAO_MAIN_DB_FILENAME);
}

/* ════════════════════ WKWebView LocalStorage 合并（macOS，2026-12-28）════════════════════
 *
 * ⭐ 主迁移（含 WebKit 目录整体复制）在 **Rust 侧**：`core/bundle_migration.rs`，
 *   于 `tauri::Builder` 之前跑（那时 WebView 还没打开）⇒ 正常升级路径根本走不到这里。
 *
 * 这里只兜底一种现场：用户已经用**只迁了主数据目录**的旧构建启动过新版
 *   ⇒ `~/Library/WebKit/net.clawdao/` 已经有了自己的 `Default/salt` 与一个
 *   **新的** origin 目录（WebKit 的 origin 目录名 = 加盐哈希 ⇒ 与旧 bundle 下的目录名
 *   不同），旧 LocalStorage（`clawdao.projects.v1` 应用清单、分组折叠状态…）则在
 *   `~/Library/WebKit/net.ddn.clawdao/` 里 ⇒ 应用清单为空、侧栏分组全掉进「任务」。
 *   （真机 2026-12-28：旧库 100 key / 5.5 MB，新库 10 key / 136 KB。）
 *
 * ⇒ 两边都有数据时按**行**合并：把旧库里「新库没有的 key」补进新库
 *   （新库已有的 key 不动 —— 那是用户此刻正在用的状态）。
 *
 * ⚠️ 为什么不改 salt / 不整体覆盖：salt 的派生规则是 WebKit 内部实现，赌它不如
 *   直接写进 WebView **此刻正在用**的那个库稳。
 * ⚠️ WebView 进程内有内存缓存 ⇒ 合并后的 key 要**重载 / 重启**后才被前端看到。
 */

/** 合并完成的标记文件（写在 `~/Library/WebKit/<新 bundle>/WebsiteData/` 根）。 */
export const WEBKIT_LOCALSTORAGE_MERGE_MARKER = '.legacy-localstorage-merged';

export type WebKitLocalStorageMergeStatus =
  | 'merged'
  | 'already-merged'
  /** 非 macOS，或任一侧没有 `Default/salt`（= 没有 WebView 数据） */
  | 'not-applicable'
  /** salt 相同 ⇒ Rust 已整体复制过，是同一份存储 */
  | 'same-store'
  /** 旧库没有任何 LocalStorage 数据 */
  | 'nothing-to-merge'
  | 'failed';

export interface WebKitLocalStorageMergeResult {
  status: WebKitLocalStorageMergeStatus;
  detail: string;
  /** 补进新库的 key 数（仅 `merged`）。 */
  insertedKeys: number;
}

/** `~/Library/WebKit/<bundleId>/WebsiteData`（macOS 专用，纯路径函数）。 */
export function resolveWebKitWebsiteDataDir(bundleId: string, home: string = getHomeDirectory()): string {
  return joinPath(home, 'Library', 'WebKit', bundleId, 'WebsiteData');
}

/** `WebsiteData/Default/<originHash>/<originHash>/LocalStorage/localstorage.sqlite3` 的全部实例。 */
function listWebKitLocalStorageDbs(websiteDataDir: string): Array<{ originDir: string; db: string; rows: number }> {
  const defaultDir = joinPath(websiteDataDir, 'Default');
  let entries: string[];
  try {
    entries = readdirSync(defaultDir);
  } catch {
    return [];
  }
  const out: Array<{ originDir: string; db: string; rows: number }> = [];
  for (const name of entries) {
    const db = joinPath(defaultDir, name, name, 'LocalStorage', 'localstorage.sqlite3');
    if (!existsSync(db)) continue;
    let rows = 0;
    try {
      const conn = new DatabaseSync(db, { readOnly: true });
      try {
        rows = Number((conn.prepare('SELECT count(*) AS n FROM ItemTable').get() as { n: number }).n);
      } finally {
        conn.close();
      }
    } catch {
      rows = 0;
    }
    out.push({ originDir: joinPath(defaultDir, name), db, rows });
  }
  return out;
}

/**
 * **纯函数**（只依赖入参路径）⇒ 可直接单测。见本节顶部说明。
 */
export function mergeLegacyWebKitLocalStorage(opts: {
  legacyWebsiteData: string;
  targetWebsiteData: string;
  markerFilename?: string;
}): WebKitLocalStorageMergeResult {
  const { legacyWebsiteData, targetWebsiteData } = opts;
  const marker = joinPath(targetWebsiteData, opts.markerFilename ?? WEBKIT_LOCALSTORAGE_MERGE_MARKER);
  const base = { insertedKeys: 0 };
  const legacySalt = joinPath(legacyWebsiteData, 'Default', 'salt');
  const targetSalt = joinPath(targetWebsiteData, 'Default', 'salt');
  if (!existsSync(legacySalt) || !existsSync(targetSalt)) {
    return { ...base, status: 'not-applicable', detail: '任一侧没有 WebView 数据（缺少 Default/salt）' };
  }
  if (existsSync(marker)) {
    return { ...base, status: 'already-merged', detail: `已合并过（标记：${marker}）` };
  }
  try {
    if (readFileSync(legacySalt).equals(readFileSync(targetSalt))) {
      return { ...base, status: 'same-store', detail: '新旧 salt 相同 ⇒ 同一份 LocalStorage，无需合并' };
    }
  } catch {
    /* 读不到 salt 就按「不同」处理，下面逐行合并 */
  }
  // 主 origin = 行数最多的那个（另一个通常是 WebInspector 的存储）。
  const legacyMain = listWebKitLocalStorageDbs(legacyWebsiteData).sort((a, b) => b.rows - a.rows)[0];
  if (!legacyMain || legacyMain.rows === 0) {
    return { ...base, status: 'nothing-to-merge', detail: '旧 LocalStorage 没有数据' };
  }
  const targetMain = listWebKitLocalStorageDbs(targetWebsiteData).sort((a, b) => b.rows - a.rows)[0];
  if (!targetMain) {
    return { ...base, status: 'nothing-to-merge', detail: '新 LocalStorage 尚未建立 ⇒ 交给 Rust 侧整体复制' };
  }

  try {
    const legacy = new DatabaseSync(legacyMain.db, { readOnly: true });
    let rows: Array<{ key: string; value: Uint8Array }>;
    try {
      rows = legacy.prepare('SELECT key, value FROM ItemTable').all() as Array<{ key: string; value: Uint8Array }>;
    } finally {
      legacy.close();
    }
    const target = new DatabaseSync(targetMain.db);
    let inserted = 0;
    try {
      target.exec('BEGIN IMMEDIATE');
      try {
        const insert = target.prepare('INSERT OR IGNORE INTO ItemTable (key, value) VALUES (?, ?)');
        for (const row of rows) {
          const res = insert.run(row.key, row.value);
          inserted += Number(res.changes);
        }
        target.exec('COMMIT');
      } catch (e) {
        target.exec('ROLLBACK');
        throw e;
      }
    } finally {
      target.close();
    }
    writeFileSync(marker, JSON.stringify({ from: legacyMain.db, to: targetMain.db, insertedKeys: inserted }) + '\n', {
      mode: 0o600,
    });
    return {
      insertedKeys: inserted,
      status: 'merged',
      detail: `已把旧 LocalStorage 合并进新库（补 ${inserted} / ${rows.length} 个 key）：${targetMain.db}`,
    };
  } catch (e) {
    return {
      ...base,
      status: 'failed',
      detail: `LocalStorage 合并失败（两侧数据均未删除）：${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/**
 * 生产入口：按当前 bundle id 算出新旧 `WebsiteData`，做一次合并。
 *
 * ⚠️ 显式设了 `CLAWDAO_APP_DATA_DIR`（dev 隔离 / 测试）⇒ 跳过，与主迁移同一口径。
 * ⚠️ **永不抛异常**。
 */
export function ensureLegacyWebKitLocalStorageMerged(): WebKitLocalStorageMergeResult {
  if (process.platform !== 'darwin' || readEnvDir(process.env.CLAWDAO_APP_DATA_DIR)) {
    return { status: 'not-applicable', insertedKeys: 0, detail: '非 macOS 或设了 CLAWDAO_APP_DATA_DIR ⇒ 跳过' };
  }
  const home = getHomeDirectory();
  return mergeLegacyWebKitLocalStorage({
    legacyWebsiteData: resolveWebKitWebsiteDataDir(LEGACY_CLAWDAO_BUNDLE_ID, home),
    targetWebsiteData: resolveWebKitWebsiteDataDir(CLAWDAO_BUNDLE_ID, home),
  });
}

/**
 * 用户家目录的**绝对路径**（`$HOME` / `%USERPROFILE%`）。
 *
 * ⭐ 为什么把它单独暴露（v1.0.33 fix-15）：
 *   浏览器形态的前端拿不到家目录 —— `@tauri-apps/api/path` 的 `homeDir()`
 *   是 Tauri 原生插件，浏览器里直接抛错 ⇒「新建空白应用」的默认路径恒为空
 *   （实测：创建应用弹窗的路径框显示 `/应用名称`，因为 path 变量是空串）。
 *   而 gateway / sidecar 就跑在**同一台机器**上 ⇒ 由 sidecar 回答
 *   「家目录在哪」最准，也不用在前端猜分隔符。
 *
 * 与 `expandHomeDir` 的取家目录口径**完全一致**（同一份表达式）⇒
 * 展开 `~/x` 得到的路径一定落在这个家目录里。
 */
export function getHomeDirectory(): string {
  return process.env.HOME ?? process.env.USERPROFILE ?? homedir();
}

export function expandHomeDir(path: string): string {
  const home = getHomeDirectory();
  if (path.startsWith('~/')) return resolvePath(home, path.slice(2));
  if (path.startsWith('$HOME/')) return resolvePath(home, path.slice(6));
  return path;
}

/**
 * 旧 bundle id 遗留在 `~/Library/LaunchAgents` 的 plist（macOS 专用，**纯函数**）。
 *
 * 两个 label：`net.ddn.clawdao.gateway`（`clawdao daemon install` 装的）与
 * `net.ddn.clawdao`（桌面端 `tauri-plugin-autostart` 装的）。
 *
 * ⚠️ 为什么必须管它们：label 变了 ⇒ 旧 plist 还在时**开机两边都会拉起**（都要 5291）⇒
 *   抢端口。⇒ 桌面端启动时删、`clawdao daemon status` 提示、`install/uninstall` 清掉。
 */
export function legacyLaunchAgentPlistPaths(home: string = getHomeDirectory()): string[] {
  return [`${LEGACY_CLAWDAO_BUNDLE_ID}.gateway`, LEGACY_CLAWDAO_BUNDLE_ID].map((label) =>
    joinPath(home, 'Library', 'LaunchAgents', `${label}.plist`),
  );
}
