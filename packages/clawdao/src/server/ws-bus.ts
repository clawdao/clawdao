/**
 * src/ws-bus.ts — Sub-Plan F-3 U3
 *
 * Cross-tab event bus using BroadcastChannel API.
 *
 * ## Architecture
 *
 *   Pi session emits event → busPublish() → BroadcastChannel.postMessage()
 *                                                  │
 *                                    All same-browser tabs receive it
 *
 * Zero-latency multi-tab sync without any server/WebSocket infrastructure.
 * The bus also works as an in-process pub/sub for sidecar-internal routing.
 *
 * ## Plan 045 (v1.0.29) overflow → SQLite
 *
 * When a long-running prompt publishes more events than fit in the
 * ring buffer (see BUFFER_CAP / BUS_FLUSH_THRESHOLD), the head of
 * the buffer is flushed to `bus_events` (see `bus-event-log.ts`).
 * A reconnecting SSE client passes `?since=<seq>` and gets the
 * gap filled by `drainBusSinceWithFallback` — buffer first, DB
 * fallback second. The 4096 ring covers a normal CEO turn; the
 * DB fallback covers the long-prompt case where a frontend tab
 * disconnect (or app exit) means the next reconnect needs to
 * replay minutes of stream deltas.
 */
import type { AgentEvent } from './pi-runtime';
// ⭐ v1.0.34 / plan 105 W7 —— 落库前的增量聚合（只动存储层，不动实时流）。
import { aggregateBusEvents } from './bus-event-aggregator';
import {
  appendBusEvents,
  getBusEventMaxSeq,
  pruneBusEventsOlderThan,
  pruneBusLogBudget,
  pruneStaleBusTopics,
  readBusEventsSince,
  BUS_TOPIC_MAX_IDLE_MS,
} from './bus-event-log';

// ── BroadcastChannel for same-browser tabs ──────────────────────────

const CHANNEL_PREFIX = 'clawdao:ws:';

export function createTopicSubscription(
  topic: string,
  callback: (event: AgentEvent) => void,
): () => void {
  const channel = new BroadcastChannel(`${CHANNEL_PREFIX}${topic}`);
  // Bun global types for BroadcastChannel
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  channel.addEventListener('message', ((msgEvent: any) => {
    callback(msgEvent.data as AgentEvent);
  }) as EventListener);
  return () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    channel.removeEventListener('message', ((msgEvent: any) => {
      callback(msgEvent.data as AgentEvent);
    }) as EventListener);
    channel.close();
  };
}

// ── In-process pub/sub hub ───────────────────────────────────────────

type Subscriber = (event: AgentEvent) => void;

/**
 * v1.0.30 — a bus event carrying its bus sequence number.
 *
 * Every frame the SSE client receives must carry `seq`, because that
 * is the client's `?since=` resume cursor (see `agent-events.ts`
 * `entry.lastSeq`). Pre-fix only *some* frames did — and even the
 * replay path read `event.seq` off an object that never had it — so
 * the cursor froze at whatever the first drain left it, and every
 * reconnect re-delivered everything published since. That replay
 * storm is what kept resurrecting `ask_user_question` modals the user
 * had already answered.
 */
export type SeqEvent = AgentEvent & { seq: number };

const bus = new Map<string, Set<Subscriber>>();

export function busSubscribe(topic: string, fn: Subscriber): () => void {
  if (!bus.has(topic)) bus.set(topic, new Set());
  bus.get(topic)!.add(fn);
  return () => {
    const subs = bus.get(topic);
    if (subs) {
      subs.delete(fn);
      if (subs.size === 0) bus.delete(topic);
    }
  };
}

// Per-topic FIFO buffer of recent events. Pollers (e.g. the renderer-side
// memory-cron bridge) drain the buffer with `busDrainSince` instead of
// holding a long-lived SSE connection — WKWebView on macOS tears down
// long-lived HTTP responses after a few seconds and logs a red
// "Failed to load resource" in devtools for every blip. Short-poll
// drains are connection-clean and invisible to the devtools network panel.
//
// v1.0.29 (plan 045) — BUFFER_CAP raised from 256 → 4096 to cover a
// full CEO turn (≈ 2000–3000 streaming deltas for a 10-min prompt).
// The buffer is still bounded, but the threshold at which we flush
// the head to `bus_events` (see bus-event-log.ts) is BUS_FLUSH_THRESHOLD,
// which is set so we keep 25% headroom for the in-memory tail.
//
// Memory math: 4096 events × ~1 KB each ≈ 4 MB per topic, well under
// what Tauri webviews tolerate for a single sidecar. Topics with no
// active session (e.g. cron:task:due) stay at zero entries.
//
// DB cap per topic (PRUNE_KEEP_LAST) keeps the persistent log bounded
// to ~30 minutes of CEO history (≈ 30k events), so a 10-topic system
// tops out around 300 MB. Tests can lower it via `_resetBusForTests`.
const BUFFER_CAP = 4096;
const BUS_FLUSH_THRESHOLD = 3072; // 75% of BUFFER_CAP
const PRUNE_KEEP_LAST = 30_000; // ~30 min of CEO stream at 1k events/min
// v1.0.30 — global budget + idle sweep are O(table) aggregates. Running
// them on every flush turned maintenance itself into a hot-path cost;
// 30s is short enough to bound growth and long enough to stay invisible.
const GLOBAL_PRUNE_MIN_INTERVAL_MS = 30_000;
let lastGlobalPruneAt = 0;
const buffer = new Map<string, Array<{ seq: number; event: AgentEvent }>>();
let _seq = 0;

export function busPublish(topic: string, event: AgentEvent): void {
  _seq += 1;
  const item = { seq: _seq, event };
  let buf = buffer.get(topic);
  if (!buf) {
    buf = [];
    buffer.set(topic, buf);
  }
  buf.push(item);
  // Trim to the cap. If we crossed BUFFER_CAP this push, splice the
  // head off the buffer FIRST and persist the spliced slice to
  // SQLite — that way the DB has a copy of everything that just
  // got dropped from memory.
  if (buf.length > BUFFER_CAP) {
    const dropped = buf.splice(0, buf.length - BUFFER_CAP);
    flushSliceToDb(topic, dropped);
  }
  // Pre-emptive flush at 75% of the cap. The buffer can still grow
  // by ~1024 events before hitting BUFFER_CAP, so flushing now
  // keeps the in-memory tail small enough to give us a buffer
  // margin. Skipping this means the splice at BUFFER_CAP would
  // have to push 1024 events at once, which is more I/O than the
  // 512-event flush at 75% + 512 more on the next pass.
  if (buf.length > BUS_FLUSH_THRESHOLD) {
    const half = buf.splice(0, Math.floor(buf.length / 2));
    flushSliceToDb(topic, half);
  }
  const subs = bus.get(topic);
  if (subs) {
    // v1.0.30 — attach `seq` to the LIVE fan-out, not just the buffered
    // copy. Live SSE frames are what the client uses to advance
    // `lastSeq`; without the field the cursor stayed parked at the last
    // replay's tail and every reconnect replayed the whole gap —
    // including events the client had already processed.
    const payload: SeqEvent = { ...event, seq: item.seq };
    for (const fn of subs) {
      try { fn(payload); } catch (err) { console.error('[ws-bus] subscriber error:', err); }
    }
  }
}

/**
 * Run the expensive global maintenance passes at most once per
 * `GLOBAL_PRUNE_MIN_INTERVAL_MS`. Per-topic pruning still runs after
 * every flush; this throttle only covers the O(table) row/byte
 * aggregates and the created_at sweep. v1.0.30 runtime-stability fix.
 */
function pruneGlobalBusLogIfDue(): void {
  const now = Date.now();
  if (now - lastGlobalPruneAt < GLOBAL_PRUNE_MIN_INTERVAL_MS) return;
  lastGlobalPruneAt = now;
  // Global row/byte budget: per-topic pruning alone is not a bound:
  // "N topics × PRUNE_KEEP_LAST rows" grows without limit as topics
  // accumulate, and it says nothing about row *size*.
  pruneBusLogBudget();
  // Drop rows with no activity for BUS_TOPIC_MAX_IDLE_MS. The pre-fix
  // version took a *row count* and compared it against a seq floor,
  // which went negative once the table held fewer rows than the cap —
  // so it never deleted anything (the 100 MB DB bug).
  pruneStaleBusTopics(BUS_TOPIC_MAX_IDLE_MS);
}

/**
 * Persist a slice of buffer entries to SQLite and prune the log
 * to `PRUNE_KEEP_LAST`. The slice is typically the head of the
 * buffer (older events) and is removed from the caller's buffer
 * BEFORE this call — so the function is write-only with respect
 * to the in-memory state.
 */
function flushSliceToDb(
  topic: string,
  slice: Array<{ seq: number; event: AgentEvent }>,
): void {
  if (slice.length === 0) return;
  try {
    // ⭐⭐⭐ v1.0.34 / plan 105 W7 —— **落库前把词级增量聚合成块**。
    //
    // 真机取证：34,997 条 `thinking`（3.06 MB）里 91% 是行数
    //   ⇒ 一个 10 分钟回合产生 2000~3000 条词级增量（"Let" / " me" / " understand" …）
    //   ⇒ 持久化层被「传输层的形态」淹没。
    //
    // ⭐ **只动存储层**：实时扇出（在 `busPublish` 里）**一个字都不改**
    //   ⇒ 用户的打字机效果完全不变。
    //
    // ⭐ **落点在这里**（而不是 `busPublish`）的原因：
    //   这一段 slice **已经离开内存 buffer** ⇒ 同一段文本
    //   **要么**在内存（原始增量）**要么**在 DB（聚合块）
    //   ⇒ **不可能同时出现两份** ⇒ 断线重连不会重复投递。
    const aggregated = aggregateBusEvents(slice.map((s) => s.event));
    // ⚠️ seq 必须**逐条对应**（DB 的主键是 (topic, seq)，且重放靠 seq 定位）
    //   ⇒ 聚合后按「第一条的 seq + 偏移」重新分配 seq，保持**单调递增**
    //   ⇒ `readBusEventsSince` 用的是 `seq > ?`（**不要求连续**）⇒ 安全。
    const persisted: Array<{ seq: number; event: AgentEvent }> = [];
    let seqCursor = slice[0].seq;
    for (const ev of aggregated.events) {
      persisted.push({ seq: seqCursor, event: ev as AgentEvent });
      seqCursor += 1;
    }
    appendBusEvents(topic, persisted);
    if (aggregated.stats.merged > 0) {
      console.warn('[ws-bus] bus events aggregated before persist', {
        topic,
        before: aggregated.stats.before,
        after: aggregated.stats.after,
        merged: aggregated.stats.merged,
      });
    }
    // Bound the persistent log: after every flush, drop anything
    // older than the most recent PRUNE_KEEP_LAST rows. Cheap on
    // a small DB (single DELETE on the topic's rows) and prevents
    // a runaway publisher from filling the disk.
    pruneBusEventsOlderThan(topic, PRUNE_KEEP_LAST);
    pruneGlobalBusLogIfDue();
  } catch (err) {
    // The bus is on the hot path of every prompt — never let a
    // DB error kill the in-process subscribers. Log and move on;
    // a future flush will retry. The lost head-of-buffer events
    // mean a long disconnect could miss them, which is a
    // graceful degradation vs. crashing the prompt.
    console.error('[ws-bus] flushSliceToDb failed; dropped slice not persisted', {
      topic,
      sliceLen: slice.length,
      err,
    });
  }
}

/**
 * Drain every buffered event for `topic` whose sequence number is greater
 * than `sinceSeq`. Returns the events in publish order along with the
 * highest sequence number seen — the caller should pass that back as
 * `sinceSeq` on the next poll to advance the cursor.
 *
 * If the topic has never been published to, or the cursor is at-or-past
 * the buffer tail, returns `{ events: [], nextSince: sinceSeq }`.
 */
export function busDrainSince(
  topic: string,
  sinceSeq: number,
): { events: SeqEvent[]; nextSince: number } {
  const buf = buffer.get(topic) ?? [];
  const events: SeqEvent[] = [];
  let maxSeq = sinceSeq;
  for (const item of buf) {
    if (item.seq > sinceSeq) {
      // v1.0.30 — carry `seq` on the event itself. The SSE replay path
      // (launcher.ts) forwards it as the client's resume cursor, but it
      // reads `event.seq` — which the bare `item.event` never had, so
      // replayed frames went out without a cursor at all.
      events.push({ ...item.event, seq: item.seq });
      if (item.seq > maxSeq) maxSeq = item.seq;
    }
  }
  return { events, nextSince: maxSeq };
}

/**
 * Plan 045 (v1.0.29) — drain with persistent-log fallback.
 *
 * The hot path is still the in-memory buffer (zero disk access for
 * the common case of an SSE reconnect within a single turn). If
 * the buffer doesn't cover the requested `sinceSeq` (e.g. the
 * publisher has been running for an hour and the head got flushed
 * long ago), fall through to the SQLite log to fill the gap.
 *
 * Both sources are merged in publish order: the buffer covers the
 * tail (events after the last flush), the DB covers the head.
 * The flush invariant is that every time we flush, we move the
 * OLDER half of the buffer to the DB, so `dbMax < bufOldest`
 * always holds. The merge is therefore two non-overlapping
 * segments in publish order; we just concatenate.
 *
 * Edge cases:
 *  - Empty buffer: serve from DB only.
 *  - Empty DB + non-empty buffer: buffer covers sinceSeq, return
 *    buffer path.
 *  - Both empty: return empty.
 *
 * Returns `{ events, nextSince }` in publish order. `nextSince` is
 * the highest `seq` we returned, so the caller can advance the
 * SSE cursor by passing it back on the next reconnect.
 */
export function drainBusSinceWithFallback(
  topic: string,
  sinceSeq: number,
  limit = 4096,
): { events: SeqEvent[]; nextSince: number; source: 'buffer' | 'db' | 'merged' } {
  const buf = buffer.get(topic) ?? [];
  const bufOldest = buf.length > 0 ? buf[0]!.seq : Number.POSITIVE_INFINITY;

  // Fast path: buffer covers from sinceSeq onwards (bufOldest <= sinceSeq
  // means the oldest buffered event is already newer than the cursor, so
  // every buffered event satisfies seq > sinceSeq). No DB needed.
  if (bufOldest <= sinceSeq) {
    const r = busDrainSince(topic, sinceSeq);
    return { events: r.events, nextSince: r.nextSince, source: 'buffer' };
  }

  // Buffer doesn't cover the cursor (bufOldest > sinceSeq). Read
  // DB for the head and stitch with buffer for the tail.
  const dbPart = readBusEventsSince(topic, sinceSeq, limit);
  // dbPart.items has seq > sinceSeq up to dbMax. Filter to events
  // strictly older than the buffer's oldest to maintain the
  // invariant: if a test ever resets _seq after a flush, the
  // same event could exist in both stores; the filter dedupes.
  const dbHead = dbPart.items
    .filter(({ seq }) => seq < bufOldest)
    // v1.0.30 — same reason as busDrainSince: the client's resume
    // cursor travels on the event, so a DB-sourced frame without `seq`
    // leaves the cursor behind and the gap gets replayed forever.
    .map((it) => ({ ...it.event, seq: it.seq }));
  const bufPart = busDrainSince(topic, sinceSeq);
  // bufPart.events is everything in the buffer with seq > sinceSeq,
  // which by construction is all > bufOldest > sinceSeq. So no
  // further filtering needed.
  const events: SeqEvent[] = [...dbHead, ...bufPart.events];
  // nextSince is the higher of the two tails.
  const nextSince = Math.max(dbPart.nextSince, bufPart.nextSince);
  const source: 'buffer' | 'db' | 'merged' =
    dbHead.length > 0 && bufPart.events.length > 0
      ? 'merged'
      : dbHead.length > 0
        ? 'db'
        : 'buffer';
  return { events, nextSince, source };
}

/**
 * v1.0.30 runtime-stability fix — seq of the oldest in-memory buffered
 * event for `topic`, or 0 when the buffer is empty.
 *
 * The SSE replay path uses this as the "live boundary": rows in the
 * persistent log with `seq >= boundary` are already covered by the
 * live buffer, so the backlog drain can stop there instead of
 * re-reading / re-sending the buffer tail.
 */
export function busBufferOldestSeq(topic: string): number {
  const buf = buffer.get(topic);
  return buf && buf.length > 0 ? buf[0]!.seq : 0;
}

/**
 * 某 topic 当前的**水位线**：已经发布出去的最后一个 seq（没有 ⇒ 0）。
 *
 * ⭐ 为什么需要它：SSE 的 `connected` 握手要告诉客户端「这个 topic 现在
 *   已经走到哪了」⇒ 客户端才能回答那个唯一正确的问题 ——
 *   **「哪些事件是我订阅之前就存在的（历史重放），哪些是之后才发生的（本轮）」**。
 *   没有这条信息，客户端在冷启动（`lastSeq = -1`）时只能 `?since=0` 请求
 *   全量重放 ⇒ 上一轮的流式 delta 会被灌进新回合的占位气泡。
 *
 * 取「内存 ring 的尾巴」与「DB 里最大的 seq」的较大值：ring 非空时它一定
 * 覆盖着这个 topic 的最新事件（flush 只搬走**旧的一半**）；ring 为空时（进程
 * 刚起来 / 全被 flush）回落到持久化日志。
 */
export function busLatestSeq(topic: string): number {
  const buf = buffer.get(topic);
  const memTail = buf && buf.length > 0 ? buf[buf.length - 1]!.seq : 0;
  let dbTail = 0;
  try {
    dbTail = getBusEventMaxSeq(topic);
  } catch (err) {
    // DB 不可用不能拦住握手 —— 回落到内存尾巴（最坏情况是水位线偏低，
    // 由客户端的握手兜底逻辑（replay-complete.since）再收一次口）。
    console.warn('[ws-bus] busLatestSeq db lookup failed:', err);
  }
  return Math.max(memTail, dbTail);
}

export function busGetTopics(): string[] {
  return Array.from(bus.keys());
}

export function busGetSubscriberCount(topic: string): number {
  return bus.get(topic)?.size ?? 0;
}

/**
 * Test-only: drop every buffer / seq / subscriber state. The DB is
 * not touched — `bus-event-log.test.ts` already has its own
 * `_resetAgentDbForTests` for that. We keep the in-memory reset
 * separate so a single test can clear the bus without losing its
 * SQLite fixture.
 */
export function _resetBusForTests(): void {
  buffer.clear();
  bus.clear();
  _seq = 0;
  lastGlobalPruneAt = 0;
}