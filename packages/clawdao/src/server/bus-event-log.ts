/**
 * src/bus-event-log.ts — Plan 045 (v1.0.29) SQLite-backed event log.
 *
 * Persistent overflow storage for `ws-bus.ts`. When the in-process
 * buffer fills (BUS_FLUSH_THRESHOLD reached), the older half of the
 * buffer is flushed here so that long-running sessions whose events
 * would otherwise age out of the 4096-event ring can still be drained
 * by a reconnecting client that passes `?since=<seq>` to the SSE route.
 *
 * ## Layout
 *
 * One row per (topic, seq). `event_json` is the full
 * `AgentEvent` payload — we never store a partial / re-shape it, so
 * `busDrainSinceWithFallback` returns a `AgentEvent` byte-identical
 * to what `busPublish` originally saw. The trade-off is disk usage:
 * a 10-minute CEO prompt produces ~2000 streaming deltas of ~1 KB
 * each, so one conversation is ~2 MB. SQLite handles that trivially;
 * `pruneBusEventsOlderThan` keeps the per-topic row count under
 * `keepLast` so a runaway publisher can't grow the DB without bound.
 *
 * ## Concurrency
 *
 * `appendBusEvent` is called from `busPublish`'s hot path. The
 * statement is `INSERT OR REPLACE INTO ... ON CONFLICT(seq) DO
 * NOTHING` so a duplicate seq (e.g. a replay from the test suite)
 * doesn't throw, and we never block the publisher waiting on the
 * DB. WAL mode (set in `db.ts`) means concurrent readers (the
 * SSE reconnect path) never block the writer either.
 *
 * ## Why no `event_json` index
 *
 * Lookups are always by (topic, seq) range; the composite PK already
 * covers the predicate `WHERE topic = ? AND seq > ?`, and SQLite
 * uses the PK directly without a secondary index.
 */
import type { AgentEvent } from './pi-runtime';
import { getAgentDb } from './db';

/**
 * Append a single event to the persistent log. Called from
 * `ws-bus.busPublish` when the buffer crosses the flush threshold.
 *
 * Idempotent on duplicate `seq` — `INSERT OR IGNORE` is the
 * documented way to make a unique-PK insert a no-op on conflict.
 * This matters because `seq` is a process-global counter in
 * `ws-bus.ts`; a bug that double-publishes the same seq should
 * not throw, it should be silently absorbed.
 */
export function appendBusEvent(topic: string, seq: number, event: AgentEvent): void {
  const db = getAgentDb();
  // Pre-stringify once; the INSERT statement is reused via prepared
  // cache so the cost is dominated by the B-tree insert, not the
  // JSON encoding.
  const stmt = db.prepare(
    'INSERT OR IGNORE INTO bus_events (topic, seq, event_json) VALUES (?, ?, ?)',
  );
  stmt.run(topic, seq, serializeBusEvent(event));
}

/**
 * Size caps and budgets for the persistent log (v1.0.30 runtime-stability
 * fix).
 *
 * The pre-fix log had NO global bound: `pruneStaleBusTopics` computed a
 * negative floor (`globalMax - keepLast` when the table held fewer rows
 * than `keepLast`) and every `seq <= floor` predicate was therefore
 * always false, so old rows were never deleted. A single one-shot
 * `tool_event` could also be ~4 MB, and the SSE replay shipped every
 * buffered row in one array. The result was a 100 MB+ `agent-server.db`,
 * multi-hundred-MB RSS in the sidecar, and an SSE reconnect that stalled
 * the whole renderer — the "越用越卡" symptom.
 *
 * These constants make the bound explicit and independent of traffic
 * shape:
 *   - one row can never exceed `BUS_EVENT_MAX_JSON_BYTES` (oversized
 *     payloads are stored as a tiny stub that keeps the seq + type so
 *     the client cursor still advances);
 *   - the whole table can never exceed `BUS_LOG_MAX_ROWS` rows;
 *   - the whole table can never exceed `BUS_LOG_MAX_BYTES` of
 *     `event_json`;
 *   - a topic with no activity for `BUS_TOPIC_MAX_IDLE_MS` is dropped
 *     entirely (this is what removes the one-shot `cron:*` / `ask:*`
 *     topics that the per-topic prune could never touch).
 */
export const BUS_EVENT_MAX_JSON_BYTES = 256 * 1024; // 256 KiB per row
export const BUS_LOG_MAX_ROWS = 60_000;
export const BUS_LOG_MAX_BYTES = 48 * 1024 * 1024; // 48 MiB
export const BUS_TOPIC_MAX_IDLE_MS = 6 * 60 * 60 * 1000; // 6h

/**
 * Encode one event for storage, enforcing `BUS_EVENT_MAX_JSON_BYTES`.
 * Oversized events (the real-world case is a multi-MB `tool_event`
 * carrying a full build log) are replaced by a fixed tiny stub. The
 * stub carries `seq` implicitly (the column) and keeps `originalType`
 * so a consumer can still tell what was dropped; it never carries the
 * payload, so a reconnect replay can't re-allocate the blob.
 */
export function serializeBusEvent(event: AgentEvent): string {
  const json = JSON.stringify(event);
  // Buffer.byteLength is the UTF-8 byte count; `json.length` would
  // under-count CJK payloads (3 bytes/char), which is exactly the kind
  // of content a Chinese-language CEO session produces.
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes <= BUS_EVENT_MAX_JSON_BYTES) return json;
  const rawType = (event as { type?: unknown }).type;
  return JSON.stringify({
    type: 'bus-event-truncated',
    originalType: typeof rawType === 'string' ? rawType : 'unknown',
    originalBytes: bytes,
    note: 'event exceeded the agent-server bus size cap and was truncated',
  });
}

/**
 * Bulk-flush a contiguous slice of events to the persistent log.
 *
 * Used by `ws-bus.flushBusBufferToDb` to move the head of the
 * in-memory buffer into SQLite in one transaction. Doing it as a
 * single transaction (rather than N `appendBusEvent` calls) keeps
 * the WAL to a single fsync, which is the difference between a
 * 50 ms freeze on a busy thread and 1 ms.
 */
export function appendBusEvents(
  topic: string,
  items: Array<{ seq: number; event: AgentEvent }>,
): void {
  if (items.length === 0) return;
  const db = getAgentDb();
  const stmt = db.prepare(
    'INSERT OR IGNORE INTO bus_events (topic, seq, event_json) VALUES (?, ?, ?)',
  );
  // ponytail: node:sqlite 的 `DatabaseSync` 没有 better-sqlite3 那种
  // `db.transaction(fn)` 帮手函数——只能手动 BEGIN/COMMIT 包一层。4096 行
  // 一次 fsync（单 WAL append）vs 4096 次 fsync，差距是几十毫秒的卡顿；
  // 这个事务是 ws-bus flush 的热路径，崩了就回到 N 次 fsync 的退化模式。
  db.exec('BEGIN');
  try {
    for (const { seq, event } of items) {
      stmt.run(topic, seq, serializeBusEvent(event));
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Read every event for `topic` with `seq > sinceSeq`, ordered by
 * `seq` ascending. Returns at most `limit` rows to bound the
 * replay cost on a long disconnection (a 30-minute disconnect can
 * easily produce 50k deltas; serving all of them in one response
 * blows the SSE buffer).
 *
 * The returned `nextSince` is the highest `seq` we returned, so the
 * caller can pass it back to drain the next batch. If the topic has
 * never been persisted, returns `{ items: [], nextSince: sinceSeq }`.
 *
 * The `items` shape is `{ seq, event }` rather than bare `event` so
 * `drainBusSinceWithFallback` can stitch DB + buffer by seq (the
 * AgentEvent payload itself doesn't carry a seq field).
 */
export function readBusEventsSince(
  topic: string,
  sinceSeq: number,
  limit = 4096,
): { items: Array<{ seq: number; event: AgentEvent }>; nextSince: number } {
  const db = getAgentDb();
  // ponytail: node:sqlite 的 `DatabaseSync` 只暴露 `prepare(...).all/get/run`，
  // 不像 better-sqlite3 有泛型 `query<T, P>(sql)`。我们直接用 prepare + 位置
  // bind，类型断言交给 `as`——结构相同，不存在 SQL 注入（`topic/sinceSeq/limit`
  // 全是 bound 参数）。这条路径是 SSE reconnect 的核心 fallback，crash 即丢事件。
  const rows = db
    .prepare(
      'SELECT seq, event_json FROM bus_events WHERE topic = ? AND seq > ? ORDER BY seq ASC LIMIT ?',
    )
    .all(topic, sinceSeq, limit) as Array<{ seq: number; event_json: string }>;

  const items: Array<{ seq: number; event: AgentEvent }> = [];
  let maxSeq = sinceSeq;
  for (const row of rows) {
    try {
      items.push({ seq: row.seq, event: JSON.parse(row.event_json) as AgentEvent });
    } catch (err) {
      // A row that fails to parse means the log is corrupted.
      // Skip the event but still advance the cursor so the next
      // drain doesn't loop on the same bad row — otherwise a
      // single corrupt row would wedge the entire client for the
      // life of the topic.
      console.error('[bus-event-log] skipping corrupt row', { topic, seq: row.seq, err });
      if (row.seq > maxSeq) maxSeq = row.seq;
      continue;
    }
    if (row.seq > maxSeq) maxSeq = row.seq;
  }
  return { items, nextSince: maxSeq };
}

/**
 * Trim each topic's log to its most recent `keepLast` rows.
 *
 * Called from `ws-bus` after a successful flush, so a topic with
 * 4096 in-memory events and 200k persisted events keeps the
 * persisted tail to e.g. 50k. The default `keepLast` is sized so
 * a 30-minute session replay is possible (CEO turn ≈ 30k events)
 * while still bounding disk usage on the memory-cron topic that
 * fires multiple times a day.
 */
export function pruneBusEventsOlderThan(topic: string, keepLast: number): number {
  if (keepLast <= 0) return 0;
  const db = getAgentDb();
  // Subquery: keep rows whose seq is greater than the Nth-largest
  // seq for the topic. SQLite's `DELETE ... WHERE seq NOT IN`
  // pattern is the documented way to bound a per-key log without
  // a window function (we target SQLite ≥ 3.35, but the subquery
  // works on older versions too).
  // Bind keepLast for the inner SELECT LIMIT; topic appears twice
  // because the outer DELETE and inner SELECT share the predicate but
  // bind positions are independent. Pass via templated LIMIT would be
  // unsafe (injectable), so positional binds it is.
  const result = db
    .prepare(
      `DELETE FROM bus_events
         WHERE topic = ?
           AND seq NOT IN (
             SELECT seq FROM bus_events
              WHERE topic = ?
              ORDER BY seq DESC
              LIMIT ?
           )`,
    )
    .run(topic, topic, keepLast) as { changes?: number | bigint };
  return Number(result.changes ?? 0);
}

/**
 * Drop topics whose most recent activity is older than `maxIdleMs`.
 *
 * Replacement for the pre-fix `pruneStaleBusTopics(globalKeepLast)`,
 * which compared each row's `seq` against a *count* floor
 * (`globalMax - keepLast`). Two problems made it never delete
 * anything in production:
 *
 *   1. When the table held fewer rows than `keepLast` (the common
 *      case once flushing slowed down) the floor went negative and
 *      `seq <= -N` is never true.
 *   2. Even at the boundary it only dropped whole topics, so a
 *      single low-volume topic could sit in the DB forever.
 *
 * This version is time-based, using the `created_at` column that
 * `db.ts` already populates (`unixepoch() * 1000`), so a topic with
 * no activity in the window is dropped regardless of row counts.
 */
export function pruneStaleBusTopics(
  maxIdleMs: number = BUS_TOPIC_MAX_IDLE_MS,
): number {
  if (maxIdleMs <= 0) return 0;
  const db = getAgentDb();
  const cutoff = Date.now() - maxIdleMs;
  const result = db
    .prepare('DELETE FROM bus_events WHERE created_at < ?')
    .run(cutoff) as { changes?: number | bigint };
  return Number(result.changes ?? 0);
}

/** 一个 topic 在持久化日志里的体量。 */
interface TopicStat {
  topic: string;
  rows: number;
  bytes: number;
}

/**
 * 一次公平回收要删掉的**比例**（该 topic 自己的行数）。
 *
 * ⚠️ 为什么不是「一次删到预算达标」：一次删太多会把某个 topic 整个抹掉
 * ⇒ 正是 fix-43 要消灭的病。⇒ 每次只削一点 ⇒ 各 topic **同步**瘦下来。
 */
const FAIR_EVICTION_CHUNK_RATIO = 0.1;

/** 单次回收至少删几行（避免小 topic 永远降不下来）。 */
const FAIR_EVICTION_MIN_CHUNK = 1;

/**
 * ⭐⭐⭐ v1.0.33 / fix-43 —— **按 topic 公平**地回收全局预算。
 *
 * ## 旧实现的病（真机取证 2026-10-29）
 *
 * 旧实现用**全局 seq 截止线**删行（`DELETE ... WHERE seq < cutoff`）：
 * `seq` 是**进程级**发布计数器 ⇒ 「最老」= 「全局最久没发布」
 * ⇒ 而一个高频 topic 的 seq 是**连续**的一整段
 * ⇒ 只要它自己就吃满字节预算，**截止线就会落到它之前**
 * ⇒ **它之前的所有 topic 被整段删光**。
 *
 * 真机数据（`~/.clawdao/agent-server.db`）：
 *
 * ```
 * Lisa 主题（员工）      30000 行   ← 20 分钟里 15324 条事件
 * ca1afc72 主题          23040 行
 * ceo-1793227794831-1     6960 行
 * 当前 CEO 会话主题          0 行   ← ⭐ 被整个挤没了
 * ```
 *
 * ⇒ 后果：**当前会话的事件一条都不剩** ⇒ 前端断线重连后**补不回来**
 * （`readBusEventsSince` 查不到任何行）⇒ 那一段会话的流式输出永久丢失。
 *
 * ## 新实现的判据
 *
 * 1. **按 topic 统计**（行数 + 字节数）⇒ 不再有一个全局的「最老」概念；
 * 2. **谁最胖就先削谁**（行数降序，并列比字节）⇒ 一次只削该 topic 自己的
 *    `FAIR_EVICTION_CHUNK_RATIO` ⇒ 各 topic **同步**瘦 ⇒ **没有 topic 会被整个抹掉**；
 * 3. **活跃会话的 topic 最后动**（保护 = 优先级最低，不是豁免）
 *    ⇒ 用户正在看的会话优先保住 ⇒ 断线重连能补回来；
 * 4. **每个 topic 至少留 1 行** ⇒ 预算再紧也不会出现「某个 topic 归零」。
 *
 * ⚠️ 返回值**故意只有两个字段**（`rowsDeleted` / `bytesDeleted`）——
 * 既有守卫用 `toEqual({rowsDeleted: 0, bytesDeleted: 0})` 断言「预算内 = 空操作」，
 * 加字段会让那条断言假红。
 */
export function pruneBusLogBudget(opts?: {
  maxRows?: number;
  maxBytes?: number;
  /** 额外受保护的 topic（测试 / 调用方显式指定）。 */
  protectTopics?: string[];
}): { rowsDeleted: number; bytesDeleted: number } {
  const db = getAgentDb();
  const maxRows = opts?.maxRows ?? BUS_LOG_MAX_ROWS;
  const maxBytes = opts?.maxBytes ?? BUS_LOG_MAX_BYTES;

  const stats = readTopicStats(db);
  if (stats.length === 0) return { rowsDeleted: 0, bytesDeleted: 0 };

  const protectedTopics = collectProtectedTopics(opts?.protectTopics);
  let totalRows = stats.reduce((n, s) => n + s.rows, 0);
  let totalBytes = stats.reduce((n, s) => n + s.bytes, 0);
  let rowsDeleted = 0;
  let bytesDeleted = 0;

  // ── 阶段 1：行数预算 ────────────────────────────────────────────────
  if (maxRows > 0 && totalRows > maxRows) {
    const r = evictFairly(db, stats, protectedTopics, {
      weight: (s) => s.rows,
      total: () => stats.reduce((n, s) => n + s.rows, 0),
      limit: maxRows,
      excess: () => stats.reduce((n, s) => n + s.rows, 0) - maxRows,
      excessUnit: 'rows',
    });
    rowsDeleted += r.rowsDeleted;
    bytesDeleted += r.bytesDeleted;
    totalRows -= r.rowsDeleted;
    totalBytes -= r.bytesDeleted;
  }

  // ── 阶段 2：字节预算 ────────────────────────────────────────────────
  if (maxBytes > 0 && totalBytes > maxBytes) {
    const r = evictFairly(db, stats, protectedTopics, {
      weight: (s) => s.bytes,
      total: () => stats.reduce((n, s) => n + s.bytes, 0),
      limit: maxBytes,
      excess: () => stats.reduce((n, s) => n + s.bytes, 0) - maxBytes,
      excessUnit: 'bytes',
    });
    rowsDeleted += r.rowsDeleted;
    bytesDeleted += r.bytesDeleted;
    totalRows -= r.rowsDeleted;
    totalBytes -= r.bytesDeleted;
  }

  return { rowsDeleted, bytesDeleted };
}

/** 读每个 topic 的行数与字节数。 */
function readTopicStats(db: ReturnType<typeof getAgentDb>): TopicStat[] {
  const rows = db
    .prepare(
      `SELECT topic,
              COUNT(*) AS c,
              COALESCE(SUM(LENGTH(CAST(event_json AS BLOB))), 0) AS b
         FROM bus_events
        GROUP BY topic`,
    )
    .all() as Array<{ topic: string; c: number | bigint; b: number | bigint }>;
  return rows.map((r) => ({
    topic: r.topic,
    rows: Number(r.c),
    bytes: Number(r.b),
  }));
}

/**
 * 受保护的 topic 集合。
 *
 * ⭐ 「保护」= **优先级最低**，不是豁免：只有在没有任何可削的未保护 topic 时
 * 才会动它们（预算必须被强制 ⇒ DB 不能无限长）。
 */
function collectProtectedTopics(extra?: string[]): Set<string> {
  const set = new Set<string>(extra ?? []);
  try {
    // ⛔ 延迟 require：`active-session-state` → `db`，与本模块同源但不构成
    //   编译期依赖 ⇒ 保持「加载期零副作用」的习惯（与本仓其它延迟 require 一致）。
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { listActiveSessions } = require('./active-session-state') as typeof import('./active-session-state');
    for (const s of listActiveSessions()) {
      if (s?.topic) set.add(s.topic);
    }
  } catch (err) {
    console.warn('[bus-event-log] protected topic lookup failed:', err);
  }
  return set;
}

/**
 * ⭐ 公平回收的核心循环。
 *
 * 每一轮：从「权重最大且可削」的 topic 里削掉它自己 10% 的最老行；
 * 削完重新统计总量 ⇒ 直到总量落到 limit 以内。
 *
 * @param weight 排序用的权重（行数阶段用行数，字节阶段用字节数）
 * @param total  当前总量（每次回收后重新算）
 * @param limit  目标上限
 */
function evictFairly(
  db: ReturnType<typeof getAgentDb>,
  stats: TopicStat[],
  protectedTopics: Set<string>,
  opts: {
    /** 排序用的权重（行数阶段用行数，字节阶段用字节数）。 */
    weight: (s: TopicStat) => number;
    /** 当前总量（每次回收后重新算）。 */
    total: () => number;
    /** 目标上限。 */
    limit: number;
    /**
     * ⭐ 本轮**最多**能释放多少（= 当前超出量）。
     * ⇒ 「按比例削」必须被它封顶，否则会**削过头**
     * （实测：120 行要留 50 行，按 10% 削会停在 47 行 ⇒ 多删 3 行）。
     */
    excess: () => number;
    /**
     * ⭐ 超出量用什么单位表达 —— 行数阶段 = 行数；字节阶段 = 字节数。
     * ⇒ 传给 `deleteOldestRowsOfTopic` 当作「本次最多释放多少」。
     */
    excessUnit: 'rows' | 'bytes';
  },
): { rowsDeleted: number; bytesDeleted: number } {
  let rowsDeleted = 0;
  let bytesDeleted = 0;

  for (let guard = 0; guard < 10_000; guard++) {
    if (opts.total() <= opts.limit) break;
    const need = opts.excess();
    if (need <= 0) break;

    const candidates = stats
      .filter((s) => s.rows > 1 && opts.weight(s) > 0)
      .sort((a, b) => {
        const pa = protectedTopics.has(a.topic) ? 1 : 0;
        const pb = protectedTopics.has(b.topic) ? 1 : 0;
        if (pa !== pb) return pa - pb; // 未保护的先削
        const wa = opts.weight(a);
        const wb = opts.weight(b);
        if (wa !== wb) return wb - wa; // 权重大的先削
        return b.rows - a.rows;
      });
    if (candidates.length === 0) break;
    const target = candidates[0]!;
    const chunk = Math.max(
      FAIR_EVICTION_MIN_CHUNK,
      Math.floor(target.rows * FAIR_EVICTION_CHUNK_RATIO),
    );
    // ⭐ 至少留 1 行 ⇒ 预算再紧也不会把某个 topic 归零。
    const maxRows = Math.min(chunk, target.rows - 1);
    if (maxRows <= 0) break;

    const deleted =
      opts.excessUnit === 'bytes'
        ? deleteOldestRowsOfTopic(db, target.topic, { maxRows, maxBytes: need })
        : deleteOldestRowsOfTopic(db, target.topic, { maxRows, maxRowsCap: need });
    if (deleted.rowsDeleted === 0) {
      // 这个 topic 削不动了（数据已被并发删掉）⇒ 标记掉，换下一个。
      target.rows = 0;
      target.bytes = 0;
      continue;
    }
    target.rows -= deleted.rowsDeleted;
    target.bytes -= deleted.bytesDeleted;
    rowsDeleted += deleted.rowsDeleted;
    bytesDeleted += deleted.bytesDeleted;
  }
  return { rowsDeleted, bytesDeleted };
}

/**
 * 删掉某个 topic 最老的一部分行。
 *
 * ⭐⭐ 两个上限都支持：
 * - `maxRows`：最多删几行；
 * - `maxBytes` / `maxRowsCap`：累计**释放量**的上限（超出部分不删）
 *   ⇒ 保证「一次回收不会削过头」⇒ 总量**恰好**落在预算内。
 *
 * ⚠️ 用「按 seq 排序取前 N 行的 seq 作截止线」而不是 `NOT IN (subquery)`
 * —— 后者是 O(表) 的全表扫描，在 6 万行的表上每次回收都跑一遍不可接受。
 */
function deleteOldestRowsOfTopic(
  db: ReturnType<typeof getAgentDb>,
  topic: string,
  opts: { maxRows: number; maxBytes?: number; maxRowsCap?: number },
): { rowsDeleted: number; bytesDeleted: number } {
  const rows = db
    .prepare(
      `SELECT seq, LENGTH(CAST(event_json AS BLOB)) AS b
         FROM bus_events
        WHERE topic = ?
        ORDER BY seq ASC
        LIMIT ?`,
    )
    .all(topic, opts.maxRows) as Array<{ seq: number | bigint; b: number | bigint }>;
  if (rows.length === 0) return { rowsDeleted: 0, bytesDeleted: 0 };

  // ⭐ 累计到上限就停（最后一行超了 ⇒ 不要它）。
  let accRows = 0;
  let accBytes = 0;
  let cut = rows.length;
  for (let i = 0; i < rows.length; i++) {
    const nextRows = accRows + 1;
    const nextBytes = accBytes + Number(rows[i]!.b);
    if (opts.maxRowsCap !== undefined && nextRows > opts.maxRowsCap) break;
    if (opts.maxBytes !== undefined && nextBytes > opts.maxBytes) break;
    accRows = nextRows;
    accBytes = nextBytes;
    cut = i + 1;
  }
  if (cut === 0) return { rowsDeleted: 0, bytesDeleted: 0 };

  const cutoff = Number(rows[cut - 1]!.seq);
  const doomed = db
    .prepare(
      `SELECT COUNT(*) AS c,
              COALESCE(SUM(LENGTH(CAST(event_json AS BLOB))), 0) AS b
         FROM bus_events
        WHERE topic = ? AND seq <= ?`,
    )
    .get(topic, cutoff) as { c: number | bigint; b: number | bigint } | undefined;
  const deletedRows = Number(doomed?.c ?? 0);
  const deletedBytes = Number(doomed?.b ?? 0);
  if (deletedRows > 0) {
    db.prepare('DELETE FROM bus_events WHERE topic = ? AND seq <= ?').run(topic, cutoff);
  }
  return { rowsDeleted: deletedRows, bytesDeleted: deletedBytes };
}

/**
 * Shrink the DB file when a large fraction of its pages are free.
 *
 * `DELETE` frees pages back to the SQLite freelist but does NOT shrink
 * the file on disk, so a DB that grew to 100 MB stays 100 MB even
 * after pruning. `VACUUM` rewrites the file; it is O(file size) so we
 * gate it behind a freelist threshold and only ever call it from the
 * startup sweep (never on the publish hot path).
 */
export function compactBusLogIfNeeded(
  minFreeBytes = 16 * 1024 * 1024,
): boolean {
  const db = getAgentDb();
  const pageSize = Number(
    (db.prepare('PRAGMA page_size').get() as { page_size?: number | bigint } | undefined)
      ?.page_size ?? 4096,
  );
  const freePages = Number(
    (
      db.prepare('PRAGMA freelist_count').get() as
        | { freelist_count?: number | bigint }
        | undefined
    )?.freelist_count ?? 0,
  );
  if (freePages * pageSize < minFreeBytes) return false;
  try {
    db.exec('VACUUM;');
    return true;
  } catch (err) {
    console.error('[bus-event-log] VACUUM failed (non-fatal)', { err });
    return false;
  }
}

/**
 * One-shot startup sweep: drop stale topics, enforce the global
 * budgets, then shrink the file if pruning freed enough pages.
 *
 * Called once from `launcher.ts` `main()` before the HTTP server
 * binds. Idempotent and cheap once the log is already bounded (a
 * COUNT + two aggregates), so it is safe to run on every boot — which
 * is exactly when it matters, because a prior version may have left a
 * multi-hundred-MB DB behind.
 */
export function pruneBusLogOnStartup(): {
  topicsDeleted: number;
  rowsDeleted: number;
  bytesDeleted: number;
  vacuumed: boolean;
} {
  const topicsDeleted = pruneStaleBusTopics();
  const { rowsDeleted, bytesDeleted } = pruneBusLogBudget();
  const vacuumed = compactBusLogIfNeeded();
  return { topicsDeleted, rowsDeleted, bytesDeleted, vacuumed };
}

/**
 * Return the highest persisted `seq` for `topic`, or 0 if no rows.
 * Used by `busDrainSinceWithFallback` to know when the log tail
 * matches the buffer tail (so we can stop searching).
 */
export function getBusEventMaxSeq(topic: string): number {
  const db = getAgentDb();
  const row = db
    .prepare('SELECT MAX(seq) AS max_seq FROM bus_events WHERE topic = ?')
    .get(topic) as { max_seq: number | null } | undefined;
  return row?.max_seq ?? 0;
}
