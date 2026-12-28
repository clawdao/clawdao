/**
 * src/db.ts — Plan 045 (v1.0.29) SQLite singleton for the agent-server.
 *
 * Single source of truth for SQLite handles. We use `node:sqlite`
 * (stable since Node 22.5, supported by Bun 1.1.34+) so the same source
 * runs under every runtime we ship:
 *   - npm 包形态: 捆绑 bun + `src/`（bun 原生跑 TS）
 *   - Tauri dev / release: 捆绑 bun + `bin/launcher.js`
 * `bun:sqlite` was the v1.0.29 W1 pick but the old dev bundle (esbuild +
 * `--external:bun:*`) left the import literal and Node crashed with
 * `ERR_UNSUPPORTED_ESM_URL_SCHEME` at startup. node:sqlite auto-creates
 * the file (no `create: true` flag needed) and exposes `DatabaseSync`,
 * which we alias to `Database` to keep call sites identical.
 *
 * Today the only consumer is `bus-event-log.ts` (the buffer-overflow
 * fallback for `ws-bus.ts`). Any new SQLite-backed module (active
 * session snapshot, exec-step journal, …) should call `getAgentDb()`
 * here instead of opening its own handle, so we have a single
 * connection to size-quota and back up.
 *
 * ## Why one connection
 *
 * SQLite's WAL mode allows multiple readers + one writer, but every
 * extra connection is its own file lock + page cache. The agent-server
 * is long-lived (PID 1 of the Tauri webview), so 1 connection is
 * enough; the event log writes are tiny (≤ a few KB per publish)
 * and the busy-wait on WAL contention is in single-digit ms.
 *
 * ## Path
 *
 * `<getClawdaoConfigHome()>/agent-server.db` (sibling of
 * `agent-server.token`). Config root is the right home because the
 * event log is recoverable runtime metadata, not user data — wiping
 * the user-data dir to start over should not lose our overflow log.
 */
// ponytail: node:sqlite is what unifies dev (node 22) and prod (bun) without
// needing a runtime shim. The class is `DatabaseSync`; aliased for call-site parity.
import { DatabaseSync as Database } from 'node:sqlite';
import { mkdirSync } from 'fs';
import { dirname, resolve as resolvePath } from 'path';
import { getClawdaoConfigHome, getClawdaoMainDbPath, ensureLegacyAppDataMigrated } from './paths';
import { openClawdaoDb, resolvePackageRoot } from './schema';
import { logger } from './logger';

const DB_FILENAME = 'agent-server.db';

/** Resolved absolute path to the agent-server SQLite database file. */
export function getAgentDbPath(): string {
  return resolvePath(getClawdaoConfigHome(), DB_FILENAME);
}

let _db: Database | undefined;

/**
 * Lazily open (and create) the agent-server SQLite database.
 *
 * The first caller pays the open + migrate cost (~5–20 ms cold).
 * Subsequent callers get the same handle. WAL mode + busy_timeout are
 * applied on every open so that if the singleton is ever replaced
 * (e.g. a test monkey-patches the module), the new handle still
 * behaves correctly.
 */
export function getAgentDb(): Database {
  if (_db) return _db;

  const path = getAgentDbPath();
  // Ensure the parent dir exists — on a fresh install `~/.clawdao/`
  // may not yet be present when the bus publishes its first event.
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

  const db = new Database(path); // node:sqlite auto-creates the file
  // WAL = readers don't block writers; mandatory for any async writer
  // we might add later (e.g. exec-step journal).
  db.exec('PRAGMA journal_mode = WAL;');
  // 5s busy-wait on contention is plenty for a sidecar that owns
  // the DB exclusively; trades a few ms under heavy publish bursts
  // for SQLITE_BUSY crashes that would otherwise abort the gateway.
  db.exec('PRAGMA busy_timeout = 5000;');
  // Foreign keys are off by default in SQLite; turn them on so future
  // tables can reference each other without surprises.
  db.exec('PRAGMA foreign_keys = ON;');

  // Apply schema migrations. New tables / indexes go here. v1.0.29
  // ships only `bus_events`; later versions append a `WHEN schema_version
  // = N` block rather than editing prior migrations.
  db.exec(`
    CREATE TABLE IF NOT EXISTS bus_events (
      topic TEXT NOT NULL,
      seq INTEGER NOT NULL,
      event_json TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      PRIMARY KEY (topic, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_bus_events_topic_seq
      ON bus_events (topic, seq);
    -- v1.0.30 runtime-stability: the global row/byte budget deletes by
    -- seq (monotonic across topics) and the 6h idle sweep deletes by
    -- created_at. Without these two indexes both maintenance queries
    -- are full-table scans on every flush.
    CREATE INDEX IF NOT EXISTS idx_bus_events_seq
      ON bus_events (seq);
    CREATE INDEX IF NOT EXISTS idx_bus_events_created_at
      ON bus_events (created_at);

    CREATE TABLE IF NOT EXISTS active_session_state (
      topic TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      last_seq INTEGER NOT NULL DEFAULT 0,
      last_event_type TEXT,
      is_processing INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    );
    CREATE INDEX IF NOT EXISTS idx_active_session_state_processing
      ON active_session_state (is_processing, updated_at);
  `);

  _db = db;
  return _db;
}

/**
 * Test-only: drop the cached handle so the next `getAgentDb()` opens
 * a fresh file (used by `bus-event-log.test.ts` to isolate each test
 * case into its own temp DB).
 */
export function _resetAgentDbForTests(): void {
  if (_db) {
    try { _db.close(); } catch { /* best effort */ }
    _db = undefined;
  }
}

/* ==========================================================================
 * ⭐ 主数据库（ClawDao 的业务数据）—— plan 076 W3
 * ==========================================================================
 *
 * ## 它与 `agent-server.db` 是**两个不同的库**
 *
 * | 库 | 内容 | 谁在用 |
 * |---|---|---|
 * | `agent-server.db` | 运行时元数据（事件日志、活动会话） | sidecar 自己 |
 * | `clawdao.db` | **业务数据**（员工 / 组织 / 场景 / 记忆 / 定时任务…） | **Rust 与 sidecar 共用** |
 *
 * ## ⭐ 为什么必须是**同一个文件**
 *
 * 业务命令正从 Rust 搬到 sidecar ⇒ 两边会**同时**读写同一个库。
 * 若路径不一致 ⇒ 「桌面端建的员工，浏览器端看不见」——
 * 而且这种 bug **只在切换形态时**出现，极难查。
 *
 * ⇒ 路径镜像 Tauri 的 `app.path().app_data_dir()`（见 `paths.ts`）。
 *
 * ## schema 从哪来
 *
 * `packages/clawdao/migrations/*.sql` —— **它们本身就是唯一的事实来源**
 * （plan 076 W6：Rust 的业务 DB 层已整族退役 ⇒ 不再有第二份 DDL）。
 * ⇒ 由单向守卫 `scripts/audit/check-schema-ownership.mjs` 守着。
 * ⇒ npm-only 形态（没有 Tauri）也能建出**一模一样**的库。
 */

let _mainDb: Database | undefined;

/**
 * 打开（或创建）**主数据库**并应用共享 schema。
 *
 * ⭐ 首次调用会付「打开 + 应用 163 条迁移」的成本（几十 ms），
 *   之后复用同一个句柄（单连接 ⇒ 不会有锁竞争）。
 */
export function getMainDb(): Database {
  if (_mainDb) return _mainDb;

  // ⭐ 2026-12-28：bundle id 由 `net.ddn.clawdao` 改为 `net.clawdao` ⇒ 老用户的
  //   数据目录还在旧路径（`…/net.ddn.clawdao/clawdao.db`）。
  //   **开库之前**做一次性自动迁移（幂等：写过标记就跳过；失败不抛、不丢数据）。
  //   详见 `paths.ts` 的「旧数据目录自动迁移」一节。
  const migration = ensureLegacyAppDataMigrated();
  if (migration.status === 'migrated') {
    logger.info(
      { from: migration.from, to: migration.to },
      `[app-data-migration] ${migration.detail}`,
    );
  } else if (migration.status === 'failed' || migration.status === 'target-in-use') {
    logger.warn(
      { status: migration.status, from: migration.from, to: migration.to },
      `[app-data-migration] ${migration.detail}`,
    );
  }

  const path = getClawdaoMainDbPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

  // ⚠️ `openClawdaoDb` 自己会设 WAL / busy_timeout / foreign_keys
  //   并应用共享 schema（与 Rust 侧的迁移**逐条等价**）。
  const db = openClawdaoDb(resolvePackageRoot(), path);

  _mainDb = db;
  return db;
}

/** Test-only：丢掉主库句柄（换 DB 文件 / 测隔离用）。 */
export function _resetMainDbForTests(): void {
  if (_mainDb) {
    try { _mainDb.close(); } catch { /* best effort */ }
    _mainDb = undefined;
  }
}
