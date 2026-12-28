/**
 * `memories_v2` 存量清理 —— 原 Rust `database/migrations.rs` 里
 * `cleanup_memories_v2_legacy_rows()` 的**逐字搬运**（plan 076 W6）。
 *
 * ## 为什么要搬
 *
 * 那段逻辑是 `migrations.rs` 里**唯一不是 SQL** 的部分
 * —— 它是**数据修复**（不是建表）⇒ DDL 抽取器**抽不走它**
 * ⇒ Rust DB 层一退役，这套修复就没人做了。
 *
 * ⇒ 把它搬到这里（sidecar 侧），让 sidecar 成为它的**唯一执行者**。
 * Rust 那份已随 Rust DB 层（`apps/desktop/src-tauri/src/database/`）**整族退役**。
 *
 * ## 三步（全部幂等 ⇒ 第二次运行为 no-op）
 *
 * (a) **精确重复折叠**：把「活着的行」（`superseded_by IS NULL OR = ''`）
 *     按 `(subject, predicate, content, scope, IFNULL(scope_owner,''))` 分组；
 *     组内 >1 行时选一个 keeper，其余行 `superseded_by` 指向 keeper，
 *     并把全组的 `access_count` 求和写回 keeper。
 *
 * (b) **`''` → NULL 归一化**：让 `idx_memories_v2_superseded` partial index 恢复有效。
 *
 * (c) **devSeed retag**：content 命中 `DEV_SEED_CONTENTS` 且 `source='tool_write'`
 *     的行改成 `source='dev_seed'`（**只动 tool_write**，不覆盖其它 source）。
 *
 * ## ⭐ keeper 的三级 tie-break（必须与 Rust 一致）
 *
 * Rust 用 `max_by(|a, b| a.access.cmp(b.access).then(a.updated.cmp(b.updated)).then(b.id.cmp(a.id)))`：
 *  1. `access_count` **最高**；
 *  2. 并列 ⇒ `updated_at` **最新**（字符串比较）；
 *  3. 还并列 ⇒ `id` **最小**（保证确定性）。
 *
 * ⇒ 这里照抄这个比较器（`compareForMax`），**不做任何"更合理"的改写**。
 *
 * ## ⭐ 失败语义
 *
 * Rust 侧是 `cleanup_memories_v2_legacy_rows(pool).await?` ⇒ 失败会让
 * `run_migrations` 失败 ⇒ `Database::new` 失败 ⇒ 桌面端**启动失败**（`lib.rs` 里
 * `.expect("Failed to initialize database")` 直接 panic）。
 *
 * ⇒ 这里**不吞错误**：任何 SQL 失败都往上抛 ⇒ 调用方（`openClawdaoDb`）失败
 *   ⇒ sidecar 启动失败 ⇒ 与 Rust 语义一致。
 */

import { DEV_SEED_CONTENTS } from '../shared/devSeedContents';

/** node:sqlite 的最小面（这里只用 `prepare` + `all` + `run`）。 */
export interface SqliteLike {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes: number | bigint };
  };
}

/** ⭐ 「活着的行」过滤 —— 逐字照搬 Rust `memory_v2_repo::LIVE_FILTER`。 */
const LIVE_FILTER = "(superseded_by IS NULL OR superseded_by = '')";

/** 一条活着的记忆行（列名与 Rust 的 `SELECT` 一一对应）。 */
interface LiveMemoryRow {
  id: string;
  subject: string | null;
  predicate: string | null;
  content: string;
  scope: string;
  /** `IFNULL(scope_owner, '')` 的结果 ⇒ 永远是 string（不是 null）。 */
  owner: string;
  access_count: number;
  updated_at: string;
}

/** 分组内的一个成员（Rust 的 `Vec<(String, i64, String)>`）。 */
interface Member {
  id: string;
  accessCount: number;
  updatedAt: string;
}

/** 清理结果（给日志用；不影响语义）。 */
export interface CleanupMemoriesV2Result {
  /** (a) 被折叠（指向 keeper）的行数。 */
  folded: number;
  /** (b) `''` → NULL 归一化的行数。 */
  normalized: number;
  /** (c) `tool_write` → `dev_seed` retag 的行数。 */
  retagged: number;
  /** (a) 里被折叠掉的**分组数**。 */
  groups: number;
}

/**
 * 分组键 —— Rust 的分组键是元组
 * `(Option<String>, Option<String>, String, String, String)`。
 *
 * ⭐ 用 JSON 编码成字符串：`null` 与字符串**不会撞车**
 * （Rust 里 `None != Some("x")`）⇒ 语义等价。
 */
function groupKey(row: LiveMemoryRow): string {
  return JSON.stringify([
    row.subject ?? null,
    row.predicate ?? null,
    row.content ?? '',
    row.scope ?? '',
    row.owner ?? '',
  ]);
}

/**
 * ⭐ keeper 的比较器 —— 逐字翻译 Rust 的 `max_by` 比较器。
 *
 * Rust 的比较器：`a.access.cmp(b.access).then(a.updated.cmp(b.updated)).then(b.id.cmp(a.id))`
 * ⇒ 「越大越好」的顺序是：access_count 大 → updated_at 大 → **id 小**。
 *
 * 返回值 >0 表示 `a` 更优（Rust 里 `cmp(a, b) == Greater` ⇒ `max_by` 会选 `a`）。
 */
function compareForMax(a: Member, b: Member): number {
  if (a.accessCount !== b.accessCount) {
    return a.accessCount < b.accessCount ? -1 : 1;
  }
  // ⚠️ Rust 的 `String::cmp` 是**字节序**；JS 的 `<` 是 UTF-16 码元序。
  //   `updated_at` 是 ISO-8601 ASCII 时间戳 ⇒ 两者结果一致 ✅
  if (a.updatedAt !== b.updatedAt) {
    return a.updatedAt < b.updatedAt ? -1 : 1;
  }
  // id：Rust 的第三级是 `b.id.cmp(a.id)` ⇒ **id 小的更大**。
  if (a.id !== b.id) {
    return a.id > b.id ? -1 : 1;
  }
  return 0;
}

/** 选 keeper（access_count 最高 → updated_at 最新 → id 最小）。 */
function pickKeeper(members: Member[]): Member {
  let best = members[0]!;
  for (let i = 1; i < members.length; i++) {
    if (compareForMax(members[i]!, best) > 0) best = members[i]!;
  }
  return best;
}

/**
 * 执行 `memories_v2` 存量清理（三步，幂等）。
 *
 * @param db 主数据库连接（`node:sqlite` 的 `DatabaseSync`）。
 * @throws 任何 SQL 失败都会往上抛（**不吞错误**，见文件头的「失败语义」）。
 */
export function cleanupMemoriesV2LegacyRows(db: SqliteLike): CleanupMemoriesV2Result {
  // ── (a) 精确重复折叠 ────────────────────────────────────────────────
  // ⭐ 先把**全部活着的行**读出来（Rust 也是先 `fetch_all` 再改）。
  const liveRows = db
    .prepare(
      `SELECT id, subject, predicate, content, scope,
              IFNULL(scope_owner, '') AS owner, access_count, updated_at
       FROM memories_v2 WHERE ${LIVE_FILTER}`,
    )
    .all() as LiveMemoryRow[];

  const groups = new Map<string, Member[]>();
  for (const row of liveRows) {
    const key = groupKey(row);
    const member: Member = {
      id: String(row.id),
      accessCount: Number(row.access_count),
      updatedAt: String(row.updated_at),
    };
    const bucket = groups.get(key);
    if (bucket) bucket.push(member);
    else groups.set(key, [member]);
  }

  let folded = 0;
  let groupCount = 0;
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    groupCount += 1;
    const keeper = pickKeeper(members);
    // ⭐ 全组的 access_count 求和写回 keeper（含 keeper 自己那一份）。
    const totalAccess = members.reduce((sum, m) => sum + m.accessCount, 0);
    db.prepare('UPDATE memories_v2 SET access_count = ? WHERE id = ?').run(totalAccess, keeper.id);
    for (const member of members) {
      if (member.id === keeper.id) continue;
      db.prepare('UPDATE memories_v2 SET superseded_by = ? WHERE id = ?').run(keeper.id, member.id);
      folded += 1;
    }
  }

  // ── (b) '' → NULL 归一化 ─────────────────────────────────────────────
  const normalized = Number(
    db.prepare('UPDATE memories_v2 SET superseded_by = NULL WHERE superseded_by = ?').run('').changes,
  );

  // ── (c) devSeed retag（只动 tool_write，不覆盖其它 source）────────────
  let retagged = 0;
  for (const content of DEV_SEED_CONTENTS) {
    const res = db
      .prepare("UPDATE memories_v2 SET source = 'dev_seed' WHERE source = 'tool_write' AND content = ?")
      .run(content);
    retagged += Number(res.changes);
  }

  return { folded, normalized, retagged, groups: groupCount };
}
