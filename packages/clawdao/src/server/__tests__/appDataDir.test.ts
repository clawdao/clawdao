/**
 * plan 076 W3 / **W6** —— **主数据库路径**的守卫。
 *
 * ⭐ 为什么这条守卫很重要：业务命令搬进 sidecar 后，**Rust 与 sidecar 会
 *   同时读写同一个数据库文件** ⇒ 路径算错 ⇒ 「桌面端建的员工，浏览器端看不见」
 *   —— 而且这种 bug **只在切换形态时**出现，极难查。
 *
 * ⭐⭐ plan 076 W6 之后前提变了：**Rust 的业务 DB 层整族退役** ⇒
 *   桌面端**不再打开** `clawdao.db` ⇒ 「两边指向同一个文件」这件事
 *   **不再需要对齐**（只有 sidecar 一方）。
 *   ⇒ 守卫改成盯**新**的不变式：
 *     1. `bundleId` 必须等于 `tauri.conf.json` 的 `identifier`（**仍然承重** ——
 *        桌面端的 app_data_dir 就是 sidecar 写数据的目录）；
 *     2. 目录布局必须符合 **Tauri 的 `app_data_dir()` 约定**（分平台）；
 *     3. ⭐ **Rust 侧不许再出现业务库**（没有 `src/database/`、没有 `Database::new`）
 *        —— 否则就又是「两个 schema 写入方」。
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

import {
  APP_DATA_MIGRATION_MARKER,
  CLAWDAO_BUNDLE_ID,
  CLAWDAO_MAIN_DB_FILENAME,
  LEGACY_CLAWDAO_BUNDLE_ID,
  ensureLegacyAppDataMigrated,
  getClawdaoAppDataDir,
  getClawdaoMainDbPath,
  mergeLegacyWebKitLocalStorage,
  migrateLegacyAppDataDir,
  resolveAppDataDirForBundle,
  resolveWebKitWebsiteDataDir,
  WEBKIT_LOCALSTORAGE_MERGE_MARKER,
} from '../paths';

/** 仓库根（`packages/clawdao/` 要上溯 3 级）。 */
// `packages/clawdao/src/server/__tests__/` ⇒ 上溯 5 级到仓库根
// （__tests__ → server → src → clawdao → packages → 仓库根）。
const REPO_ROOT = resolve(join(import.meta.dir, '..', '..', '..', '..', '..'));

describe('⭐ 主数据库路径 —— 与 Rust 侧同一个文件', () => {
  test('bundleId === tauri.conf.json 的 identifier', () => {
    const conf = JSON.parse(
      readFileSync(join(REPO_ROOT, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf-8'),
    );
    expect(CLAWDAO_BUNDLE_ID).toBe(conf.identifier);
  });

  test('⭐⭐ Rust 侧已不再拥有业务库（文件名现在由 sidecar 单独定义）', () => {
    const rustRoot = join(REPO_ROOT, 'apps', 'desktop', 'src-tauri');

    // ① Rust 的业务 DB 层整个目录都没了。
    expect(existsSync(join(rustRoot, 'src', 'database'))).toBe(false);

    const libRs = readFileSync(join(rustRoot, 'src', 'lib.rs'), 'utf-8');

    // ② `AppState` 里**没有** `db` 字段了（它曾是 Rust 打开业务库的入口）。
    const appState = /pub struct AppState\s*\{([\s\S]*?)\n\}/.exec(libRs);
    expect(appState).not.toBeNull();
    expect(appState![1]).not.toMatch(/^\s*pub\s+db\s*:/m);

    // ③ `generate_handler!` 里**没有**任何业务 DB 命令了
    //    （那 5 条的等价实现在 sidecar：`commands/telemetry-data.ts`）。
    const handler = /tauri::generate_handler!\[([\s\S]*?)\n\s*\]\)/.exec(libRs);
    expect(handler).not.toBeNull();
    for (const cmd of [
      'record_telemetry',
      'get_telemetry',
      'get_telemetry_stats',
      'export_data',
      'import_data',
    ]) {
      expect(handler![1]).not.toContain(cmd);
    }

    // ④ 「业务库只有一个文件」现在由 sidecar 单独定义 ⇒ 把它钉死。
    expect(CLAWDAO_MAIN_DB_FILENAME).toBe('clawdao.db');
  });

  test('目录布局符合 Tauri 的 app_data_dir() 约定', () => {
    const saved = process.env.CLAWDAO_APP_DATA_DIR;
    delete process.env.CLAWDAO_APP_DATA_DIR;
    try {
      const dir = getClawdaoAppDataDir();
      const home = process.env.HOME ?? process.env.USERPROFILE ?? '';
      if (process.platform === 'darwin') {
        expect(dir).toBe(join(home, 'Library', 'Application Support', CLAWDAO_BUNDLE_ID));
      } else if (process.platform === 'win32') {
        expect(dir.endsWith(join(CLAWDAO_BUNDLE_ID))).toBe(true);
      } else {
        expect(dir.endsWith(CLAWDAO_BUNDLE_ID)).toBe(true);
      }
      expect(getClawdaoMainDbPath()).toBe(join(dir, CLAWDAO_MAIN_DB_FILENAME));
    } finally {
      if (saved !== undefined) process.env.CLAWDAO_APP_DATA_DIR = saved;
    }
  });

  test('环境变量可覆盖（测试隔离用）', () => {
    const saved = process.env.CLAWDAO_APP_DATA_DIR;
    process.env.CLAWDAO_APP_DATA_DIR = '/tmp/clawdao-override';
    try {
      expect(getClawdaoAppDataDir()).toBe('/tmp/clawdao-override');
      expect(getClawdaoMainDbPath()).toBe('/tmp/clawdao-override/clawdao.db');
    } finally {
      if (saved === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
      else process.env.CLAWDAO_APP_DATA_DIR = saved;
    }
  });
});

/* ══════════════════ 旧数据目录自动迁移（2026-12-28 bundle id 变更）══════════════════ */

describe('⭐ bundle id 迁移：Rust 侧常量与 sidecar 同源（2026-12-28）', () => {
  test('core/paths.rs 的 bundle id 常量与 sidecar 逐字一致（先剥注释再匹配）', () => {
    // Rust 侧迁移（`core/bundle_migration.rs`）在 WebView 之前跑，靠这两个常量算新旧目录；
    // 一旦与 sidecar / tauri.conf.json 漂移，两边会搬去不同的地方。
    const src = readFileSync(
      resolve(REPO_ROOT, 'apps/desktop/src-tauri/src/core/paths.rs'),
      'utf8',
    ).replace(/^\s*\/\/.*$/gm, '');
    expect(src).toContain(`pub const CLAWDAO_BUNDLE_ID: &str = "${CLAWDAO_BUNDLE_ID}";`);
    expect(src).toContain(`pub const LEGACY_CLAWDAO_BUNDLE_ID: &str = "${LEGACY_CLAWDAO_BUNDLE_ID}";`);
    // 迁移入口必须先于 Builder（Tauri 2 在 setup 之前就建好了窗口）。
    const lib = readFileSync(resolve(REPO_ROOT, 'apps/desktop/src-tauri/src/lib.rs'), 'utf8').replace(
      /^\s*\/\/.*$/gm,
      '',
    );
    expect(lib.indexOf('bundle_migration::run_before_launch()')).toBeGreaterThan(-1);
    expect(lib.indexOf('bundle_migration::run_before_launch()')).toBeLessThan(
      lib.indexOf('tauri::Builder::default()'),
    );
  });
});

describe('⭐ 应用标识 net.ddn.clawdao → net.clawdao 后的旧数据目录自动迁移', () => {
  const mkTmp = () => mkdtempSync(join(tmpdir(), 'clawdao-migrate-'));

  test('bundle id 已改成 net.clawdao（不再是 ddn）', () => {
    expect(CLAWDAO_BUNDLE_ID).toBe('net.clawdao');
    expect(LEGACY_CLAWDAO_BUNDLE_ID).toBe('net.ddn.clawdao');
  });

  test('三平台路径语义（旧 id 也能按同一条规则算出）', () => {
    const env = { HOME: '/Users/x', APPDATA: 'C:\\Users\\x\\AppData\\Roaming', XDG_DATA_HOME: '/home/x/.local/share' };
    // macOS
    expect(resolveAppDataDirForBundle('net.ddn.clawdao', env, 'darwin')).toBe(
      '/Users/x/Library/Application Support/net.ddn.clawdao',
    );
    // Windows（在 macOS/Linux 上跑测试时 path.resolve 不会把 `C:\…` 当绝对路径 ⇒ 只断尾段与段名）
    const winDir = resolveAppDataDirForBundle('net.clawdao', env, 'win32');
    expect(winDir.endsWith(join('net.clawdao'))).toBe(true);
    expect(winDir).toContain('AppData\\Roaming');
    // Linux（XDG）
    expect(resolveAppDataDirForBundle('net.clawdao', env, 'linux')).toBe(
      '/home/x/.local/share/net.clawdao',
    );
    // Linux 无 XDG_DATA_HOME ⇒ 默认 ~/.local/share
    expect(resolveAppDataDirForBundle('net.clawdao', { HOME: '/home/x' }, 'linux')).toBe(
      '/home/x/.local/share/net.clawdao',
    );
  });

  test('旧目录有数据、新目录不存在 ⇒ 搬到新目录 + 写标记 + 旧目录改名备份', () => {
    const root = mkTmp();
    const legacyDir = join(root, 'net.ddn.clawdao');
    const targetDir = join(root, 'net.clawdao');
    try {
      mkdirSync(join(legacyDir, 'models'), { recursive: true });
      writeFileSync(join(legacyDir, CLAWDAO_MAIN_DB_FILENAME), 'db-bytes', 'utf-8');
      writeFileSync(join(legacyDir, 'models', 'a.bin'), 'model', 'utf-8');

      const r = migrateLegacyAppDataDir({ legacyDir, targetDir });
      expect(r.status).toBe('migrated');
      // 数据真的搬过去了
      expect(readFileSync(join(targetDir, CLAWDAO_MAIN_DB_FILENAME), 'utf-8')).toBe('db-bytes');
      expect(readFileSync(join(targetDir, 'models', 'a.bin'), 'utf-8')).toBe('model');
      // 标记已写
      expect(existsSync(join(targetDir, APP_DATA_MIGRATION_MARKER))).toBe(true);
      // 旧目录已改名备份（绝不直接删数据）
      expect(existsSync(legacyDir)).toBe(false);
      expect(existsSync(`${legacyDir}.migrated-backup`)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('标记已存在 ⇒ 不重复搬（幂等）', () => {
    const root = mkTmp();
    const legacyDir = join(root, 'net.ddn.clawdao');
    const targetDir = join(root, 'net.clawdao');
    try {
      mkdirSync(legacyDir, { recursive: true });
      writeFileSync(join(legacyDir, CLAWDAO_MAIN_DB_FILENAME), 'old', 'utf-8');
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(join(targetDir, APP_DATA_MIGRATION_MARKER), '{}', 'utf-8');
      writeFileSync(join(targetDir, CLAWDAO_MAIN_DB_FILENAME), 'new', 'utf-8');

      const r = migrateLegacyAppDataDir({ legacyDir, targetDir });
      expect(r.status).toBe('already-migrated');
      // 新数据没被覆盖，旧目录也没动
      expect(readFileSync(join(targetDir, CLAWDAO_MAIN_DB_FILENAME), 'utf-8')).toBe('new');
      expect(existsSync(legacyDir)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('⭐ 新目录只有空骨架子目录（Rust bootstrap 建的 models/ stage/）⇒ 仍算「空」⇒ 照搬', () => {
    const root = mkTmp();
    const legacyDir = join(root, 'net.ddn.clawdao');
    const targetDir = join(root, 'net.clawdao');
    try {
      mkdirSync(legacyDir, { recursive: true });
      writeFileSync(join(legacyDir, CLAWDAO_MAIN_DB_FILENAME), 'db', 'utf-8');
      // 模拟 core::bootstrap::run() 在 sidecar 启动前建的空目录
      mkdirSync(join(targetDir, 'models', 'wakeword'), { recursive: true });
      mkdirSync(join(targetDir, 'stage', 'positions'), { recursive: true });

      const r = migrateLegacyAppDataDir({ legacyDir, targetDir });
      expect(r.status).toBe('migrated');
      expect(readFileSync(join(targetDir, CLAWDAO_MAIN_DB_FILENAME), 'utf-8')).toBe('db');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('新旧目录同时有数据 ⇒ 不动、不覆盖、不写标记', () => {
    const root = mkTmp();
    const legacyDir = join(root, 'net.ddn.clawdao');
    const targetDir = join(root, 'net.clawdao');
    try {
      mkdirSync(legacyDir, { recursive: true });
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(join(legacyDir, CLAWDAO_MAIN_DB_FILENAME), 'old', 'utf-8');
      writeFileSync(join(targetDir, CLAWDAO_MAIN_DB_FILENAME), 'new', 'utf-8');

      const r = migrateLegacyAppDataDir({ legacyDir, targetDir });
      expect(r.status).toBe('target-in-use');
      expect(readFileSync(join(targetDir, CLAWDAO_MAIN_DB_FILENAME), 'utf-8')).toBe('new');
      expect(readFileSync(join(legacyDir, CLAWDAO_MAIN_DB_FILENAME), 'utf-8')).toBe('old');
      expect(existsSync(join(targetDir, APP_DATA_MIGRATION_MARKER))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('旧目录不存在 / 只有空目录 ⇒ no-legacy（全新用户不折腾）', () => {
    const root = mkTmp();
    const legacyDir = join(root, 'net.ddn.clawdao');
    const targetDir = join(root, 'net.clawdao');
    try {
      expect(migrateLegacyAppDataDir({ legacyDir, targetDir }).status).toBe('no-legacy');
      mkdirSync(join(legacyDir, 'empty'), { recursive: true });
      expect(migrateLegacyAppDataDir({ legacyDir, targetDir }).status).toBe('no-legacy');
      expect(existsSync(targetDir)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('设了 CLAWDAO_APP_DATA_DIR ⇒ 跳过自动迁移（dev 隔离 / 测试不被打扰）', () => {
    const saved = process.env.CLAWDAO_APP_DATA_DIR;
    process.env.CLAWDAO_APP_DATA_DIR = '/tmp/clawdao-explicit';
    try {
      const r = ensureLegacyAppDataMigrated();
      expect(r.status).toBe('skipped-env-override');
      expect(r.to).toBe('/tmp/clawdao-explicit');
    } finally {
      if (saved === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
      else process.env.CLAWDAO_APP_DATA_DIR = saved;
    }
  });

  test('ensureLegacyAppDataMigrated 按当前平台语义自动算出旧/新目录（不抛）', () => {
    const home = mkTmp();
    const savedHome = process.env.HOME;
    const savedAppData = process.env.CLAWDAO_APP_DATA_DIR;
    const savedXdg = process.env.XDG_DATA_HOME;
    const savedAppdata = process.env.APPDATA;
    delete process.env.CLAWDAO_APP_DATA_DIR;
    delete process.env.XDG_DATA_HOME;
    delete process.env.APPDATA;
    process.env.HOME = home;
    try {
      const r = ensureLegacyAppDataMigrated();
      // 无旧目录 ⇒ no-legacy（或平台相关路径下恰好没有）
      expect(['no-legacy', 'migrated', 'target-in-use']).toContain(r.status);
      expect(typeof r.detail).toBe('string');
    } finally {
      if (savedHome === undefined) delete process.env.HOME;
      else process.env.HOME = savedHome;
      if (savedAppData === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
      else process.env.CLAWDAO_APP_DATA_DIR = savedAppData;
      if (savedXdg !== undefined) process.env.XDG_DATA_HOME = savedXdg;
      if (savedAppdata !== undefined) process.env.APPDATA = savedAppdata;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('⭐ WKWebView LocalStorage 合并（只迁了主数据目录的现场兜底，2026-12-28）', () => {
  const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');

  /** 在 `websiteData/Default/<hash>/<hash>/LocalStorage/` 下建一个 LocalStorage 库。 */
  const mkStore = (websiteData: string, hash: string, salt: string, rows: Record<string, string>) => {
    const dir = join(websiteData, 'Default');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'salt'), salt);
    const dbPath = join(dir, hash, hash, 'LocalStorage', 'localstorage.sqlite3');
    mkdirSync(join(dir, hash, hash, 'LocalStorage'), { recursive: true });
    const conn = new DatabaseSync(dbPath);
    conn.exec('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB NOT NULL ON CONFLICT FAIL)');
    const insert = conn.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(rows)) insert.run(k, Buffer.from(v, 'utf8'));
    conn.close();
    return dbPath;
  };

  const readAll = (dbPath: string) => {
    const conn = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return Object.fromEntries(
        (conn.prepare('SELECT key, value FROM ItemTable').all() as Array<{ key: string; value: Uint8Array }>).map(
          (r) => [r.key, Buffer.from(r.value).toString('utf8')],
        ),
      );
    } finally {
      conn.close();
    }
  };

  test('真机现场：旧库有应用清单、新库只有今天的状态 ⇒ 按行合并，新库已有的 key 不动', () => {
    const root = mkdtempSync(join(tmpdir(), 'clawdao-webkit-merge-'));
    try {
      const legacy = resolveWebKitWebsiteDataDir(LEGACY_CLAWDAO_BUNDLE_ID, root);
      const target = resolveWebKitWebsiteDataDir(CLAWDAO_BUNDLE_ID, root);
      // 旧 bundle 下：主 origin（含应用清单）+ WebInspector 的 origin（行数少）。
      mkStore(legacy, 'legacy-main', 'salt-legacy', {
        'clawdao.projects.v1': '[{"id":"p1"}]',
        'clawdao.chatSession.sessions.v1': 'old-cache',
        'clawdao.sessionPanel.collapsedProjects': '[]',
      });
      mkStore(legacy, 'legacy-inspector', 'salt-legacy', { 'com.apple.WebInspector.x': '1', 'com.apple.WebInspector.y': '2' });
      // 新 bundle 下：salt 不同、origin 目录名也不同（加盐哈希）。
      const targetMain = mkStore(target, 'target-main', 'salt-target', {
        'clawdao.chatSession.sessions.v1': 'new-cache',
        'clawdao:appDock:width': '320',
      });

      const r = mergeLegacyWebKitLocalStorage({ legacyWebsiteData: legacy, targetWebsiteData: target });

      expect(r.status).toBe('merged');
      expect(r.insertedKeys).toBe(2);
      expect(readAll(targetMain)).toEqual({
        'clawdao.chatSession.sessions.v1': 'new-cache', // 新库已有 ⇒ 不被旧库覆盖
        'clawdao:appDock:width': '320',
        'clawdao.projects.v1': '[{"id":"p1"}]', // 旧库补进来
        'clawdao.sessionPanel.collapsedProjects': '[]',
      });
      // 幂等：标记在 ⇒ 不再动库。
      expect(mergeLegacyWebKitLocalStorage({ legacyWebsiteData: legacy, targetWebsiteData: target }).status).toBe(
        'already-merged',
      );
      expect(existsSync(join(target, WEBKIT_LOCALSTORAGE_MERGE_MARKER))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('salt 相同（Rust 已整体复制）⇒ 同一份存储，不合并', () => {
    const root = mkdtempSync(join(tmpdir(), 'clawdao-webkit-same-'));
    try {
      const legacy = resolveWebKitWebsiteDataDir(LEGACY_CLAWDAO_BUNDLE_ID, root);
      const target = resolveWebKitWebsiteDataDir(CLAWDAO_BUNDLE_ID, root);
      mkStore(legacy, 'h', 'same-salt', { 'clawdao.projects.v1': '[]' });
      mkStore(target, 'h', 'same-salt', { 'clawdao.projects.v1': '[]' });
      const r = mergeLegacyWebKitLocalStorage({ legacyWebsiteData: legacy, targetWebsiteData: target });
      expect(r.status).toBe('same-store');
      expect(existsSync(join(target, WEBKIT_LOCALSTORAGE_MERGE_MARKER))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('任一侧没有 WebView 数据 / 旧库为空 / 新库尚未建立 ⇒ 都是不动盘的状态', () => {
    const root = mkdtempSync(join(tmpdir(), 'clawdao-webkit-none-'));
    try {
      const legacy = resolveWebKitWebsiteDataDir(LEGACY_CLAWDAO_BUNDLE_ID, root);
      const target = resolveWebKitWebsiteDataDir(CLAWDAO_BUNDLE_ID, root);
      const noSalt = mergeLegacyWebKitLocalStorage({ legacyWebsiteData: legacy, targetWebsiteData: target });
      expect(noSalt.status).toBe('not-applicable');

      mkdirSync(join(legacy, 'Default'), { recursive: true });
      mkdirSync(join(target, 'Default'), { recursive: true });
      writeFileSync(join(legacy, 'Default', 'salt'), 'a');
      writeFileSync(join(target, 'Default', 'salt'), 'b');
      const emptyLegacy = mergeLegacyWebKitLocalStorage({ legacyWebsiteData: legacy, targetWebsiteData: target });
      expect(emptyLegacy.status).toBe('nothing-to-merge');

      mkStore(legacy, 'h', 'a', { 'clawdao.projects.v1': '[]' });
      const noTarget = mergeLegacyWebKitLocalStorage({ legacyWebsiteData: legacy, targetWebsiteData: target });
      expect(noTarget.status).toBe('nothing-to-merge');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
