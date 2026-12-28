/**
 * **共享 schema** 的应用器 —— plan 076 W3 / W6。
 *
 * ## 为什么有它
 *
 * 业务命令从 Rust 搬到 sidecar ⇒ 起初两边**同时**需要同一份 schema：
 * - Rust（sqlx）—— 服务那些还没搬完的命令；
 * - sidecar（node:sqlite）—— 接管搬过去的命令。
 *
 * ⇒ schema 必须有**一个**事实来源，否则两边会漂移（加了一列只有一边有 ⇒
 *   「这边写进去那边读不到」这种最难查的 bug）。
 * 而且 **npm 包必须自带 schema** —— 消费者机器上**没有** Rust 那一侧来建表。
 *
 * ## ⭐ schema 文件从哪来（plan 076 W6 之后）
 *
 * `packages/clawdao/migrations/*.sql` —— **它们本身就是唯一的事实来源**。
 *
 * ⭐⭐ Rust 的业务 DB 层（`apps/desktop/src-tauri/src/database/`）已**整族退役**
 *   ⇒ Rust 侧**不再有第二份 DDL**、**不再打开业务库**。
 *   ⇒ 「从 Rust 抽 DDL」这件事已经没有来源可抽 ⇒ 那个抽取器
 *     （`scripts/extract-migrations.mjs`）已**删除**（留着就是误导：
 *     它会让人以为还能重新生成，而它读的文件已经不存在了）。
 *
 * ⇒ 现在由**单向守卫** `scripts/audit/check-schema-ownership.mjs`
 *   （门禁名 `yarn run check:schema`）守着三条不变式：
 *   ① `.sql` 集合自洽（编号连续 / 表头齐全）；
 *   ② 条件判据与 `generated/schema-conditions.ts` **完全一致**；
 *   ③ **Rust 侧不得出现第二份 DDL 源**（有就红）。
 *
 * ⭐ **承重的条件逻辑仍在**（例如 `employees` 表在旧列带 NOT NULL 时要
 *   **重建**以改成可空；那种重建是无条件化会**丢数据**的）。
 *   ⇒ 它现在由 `.sql` 表头的「判据」标记 + `generated/schema-conditions.ts`
 *     共同表达 ⇒ 守卫 ② 盯着这两边不许分叉。
 *
 * ## 容错语义
 *
 * 迁移里有一部分是「忽略错误」的（**容错**）—— 因为 `ALTER TABLE ... ADD COLUMN`
 * 在列已存在时会报错，而**重复跑是常态**。
 * ⇒ 这里对标有「容错」标记的语句**同样忽略错误**；
 *   不标容错的语句失败 ⇒ **抛错**（那是有意义的 schema 错误，不该被吞）。
 */

import { readFileSync, readdirSync, existsSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { SCHEMA_CONDITIONS, type SchemaCondition } from './generated/schema-conditions';
import { cleanupMemoriesV2LegacyRows } from './memories-legacy-cleanup';

/** 迁移文件所在目录（包根下的 `migrations/`）。 */
export function migrationsDir(pkgRoot: string): string {
  return join(pkgRoot, 'migrations');
}

/** 一条迁移。 */
export interface Migration {
  file: string;
  sql: string;
  /** 原实现是否容错（Rust 侧是 `let _ =`）⇒ 这里也忽略错误。 */
  tolerant: boolean;
  /** ⭐ 属于哪个**条件判据**（`undefined` = 无条件执行）。 */
  condition?: string;
}

/**
 * 读出全部迁移（按文件名排序 ⇒ **顺序与 Rust 侧一致**，因为文件名带序号）。
 */
export function loadMigrations(pkgRoot: string): Migration[] {
  const dir = migrationsDir(pkgRoot);
  if (!existsSync(dir)) return [];
  const out: Migration[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    const content = readFileSync(join(dir, file), 'utf-8');
    const header = content.split('\n').slice(0, 8).join('\n');
    const tolerant = /原实现容错/.test(header);
    // ⭐ 条件判据名从说明头里读（由抽取器写入）⇒ 两边引用**同一个**判据名。
    const condMatch = /判据\s+([a-z_][a-z0-9_]*)/.exec(header);
    const condition = condMatch ? condMatch[1] : undefined;
    // 剥掉说明头（`--` 开头的行）
    const sql = content
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('--'))
      .join('\n')
      .trim();
    if (sql) out.push({ file, sql, tolerant, condition });
  }
  return out;
}

/**
 * 求值一个**条件判据**。
 *
 * ⭐ 求值时机与 Rust 侧**一致**：Rust 是在迁移序列的**那个位置**求值的
 *   （不是开头一次性算完）⇒ sidecar 也在这里才求值。
 *   ⇒ 差别在老库上会显现（判据依赖前面语句建出来的表）。
 */
function evaluateCondition(
  db: { prepare: (sql: string) => { all: (...params: unknown[]) => unknown[] } },
  cond: SchemaCondition,
): boolean {
  switch (cond.kind) {
    case 'columnsNotNull': {
      const list = (cond.columns ?? []).map((c) => `'${c}'`).join(', ');
      const rows = db
        .prepare(
          `SELECT COUNT(*) > 0 AS needs FROM pragma_table_info('${cond.table}') ` +
            `WHERE name IN (${list}) AND "notnull" = 1`,
        )
        .all() as Array<{ needs?: number }>;
      return Number(rows[0]?.needs ?? 0) > 0;
    }
    case 'tableSqlLacks': {
      const rows = db
        .prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name = ?`)
        .all(cond.table) as Array<{ sql?: string | null }>;
      const sql = rows[0]?.sql;
      // 表不存在 ⇒ 与 Rust 的 `None => false` 一致。
      if (sql == null) return false;
      return !String(sql).includes(cond.marker ?? '');
    }
    default:
      return false;
  }
}

/**
 * 把 schema 应用到**已打开**的 sqlite 连接。
 *
 * @param db      `node:sqlite` 的 DatabaseSync
 * @param pkgRoot 包根（`migrations/` 在它下面）
 */
export function applySchema(
  db: {
    exec: (sql: string) => void;
    prepare: (sql: string) => { all: (...params: unknown[]) => unknown[] };
  },
  pkgRoot: string,
): void {
  const migrations = loadMigrations(pkgRoot);

  // ⭐ 判据**懒求值 + 缓存**：与 Rust 侧同一个时机求值，且同一次只算一次。
  const cache = new Map<string, boolean>();
  const conditionHolds = (flag: string): boolean => {
    if (cache.has(flag)) return cache.get(flag)!;
    const cond = (SCHEMA_CONDITIONS as Record<string, SchemaCondition>)[flag];
    if (!cond) {
      throw new Error(
        `未知的条件判据 \`${flag}\`（应在 packages/clawdao/src/server/generated/schema-conditions.ts 里定义）`,
      );
    }
    const value = evaluateCondition(db, cond);
    cache.set(flag, value);
    return value;
  };

  for (const m of migrations) {
    // ⭐ 条件块：与 Rust 侧**同一个判据**。
    //
    //   Rust：`if needs_rebuild { CREATE TABLE employees_new … }`，
    //   `needs_rebuild` = 「employees 旧表里这些列有 NOT NULL 的」。
    //   那次重建会把它们改成可空 ⇒ **必须**沿用同一个判据，
    //   否则在**有数据的**库上会无条件重建 ⇒ 丢列/丢数据。
    if (m.condition && !conditionHolds(m.condition)) continue;
    try {
      db.exec(m.sql);
    } catch (err) {
      if (!m.tolerant) {
        throw new Error(
          `schema migration ${m.file} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      // 容错语句失败是**常态**（列已存在 / 表已存在）⇒ 继续。
    }
  }
}

/**
 * 打开（或创建）ClawDao 的**主数据库**（`~/ClawDao/clawdao.db`）并应用共享 schema。
 *
 * ⭐ 与 Rust 侧**同一个文件** ⇒ 两边看到同一份数据。
 * ⭐ journal mode 必须**一致**：Rust 侧默认是 rollback journal，
 *   而 node:sqlite 侧我们要 WAL ⇒ **两边都显式设 WAL**
 *   （WAL 是**文件级**设置 ⇒ 设一次两边都生效）。
 */
export function openClawdaoDb(pkgRoot: string, dbFile: string): any {
  mkdirSync(dirname(dbFile), { recursive: true });
  // ⚠️ 动态 require：node:sqlite 在部分 Node 版本需要 flag，且 bun 侧要真 import。
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');
  applySchema(db, pkgRoot);
  // ⭐ Rust 的 `run_migrations` 在 schema 之后跑 `cleanup_memories_v2_legacy_rows(pool).await?`
  //   —— 那是**数据修复**（不是建表）⇒ 抽取器抽不到 ⇒ 必须显式搬过来（plan 076 W6）。
  //   Rust 用 `?` 传播错误 ⇒ 失败会让 `Database::new` 失败 ⇒ 桌面端启动失败。
  //   ⇒ 这里同样**不吞错误**（抛出去 ⇒ 打开主库失败 ⇒ 启动失败，语义一致）。
  cleanupMemoriesV2LegacyRows(db);
  return db;
}

/**
 * ⭐ 包根解析 —— **唯一实现**在 `src/package-info.ts`
 * （server / CLI 共用同一份 ⇒ 不存在「一边找得到一边找不到」）。
 *
 * 这里保留 re-export 是为了不打断既有调用方（`launcher.ts` / `host-info.ts`）。
 */
export { resolvePackageRoot } from '../package-info';
