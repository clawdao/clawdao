/**
 * src/active-session-state.ts — Plan 045 (v1.0.29) Day 5 P1
 *
 * Durable mirror of the renderer's `chatTaskRegistry` for
 * crash-restart recovery. Schema in `db.ts` `active_session_state`:
 *
 *   topic           PRIMARY KEY   agent-server bus topic
 *   session_id      TEXT NOT NULL renderer-side session id
 *   employee_id     TEXT NOT NULL  which employee owns the turn
 *   last_seq        INTEGER        highest bus seq we've seen
 *   last_event_type TEXT           most recent event type ('thinking',
 *                                  'complete', 'error', …) — used by
 *                                  the renderer to choose a SessionStatusBadge
 *                                  state without re-deriving from the
 *                                  event log.
 *   is_processing   INTEGER (0/1)  mirrors registry's isProcessing
 *   updated_at      INTEGER        msec since epoch, for prune / debugging
 *
 * All writes are idempotent (INSERT OR REPLACE) so a retry from the
 * renderer after a network blip doesn't duplicate the row.
 *
 * ## Why a separate table, not bus_events
 *
 * `bus_events` is the event-by-event replay log. `active_session_state`
 * is one row per in-flight task — the "is this session still alive"
 * registry. Different access pattern, different index strategy, and
 * mixing them would force every registry read to scan the full event
 * log. Keeping them split means `listActiveSessions` is O(active
 * sessions) regardless of how long the conversation has been running.
 */
import { getAgentDb } from './db';

export interface ActiveSessionSnapshot {
  topic: string;
  sessionId: string;
  employeeId: string;
  lastSeq: number;
  lastEventType: string | null;
  isProcessing: boolean;
  updatedAt: number;
}

/**
 * Upsert a session's snapshot. Called from the renderer's
 * `chatTaskRegistry.register` / `updateLastSeq` / `finish` (we
 * forward the relevant fields on every change). The PRIMARY KEY
 * is the bus topic, so re-registering an existing session
 * overwrites in place.
 */
export function upsertActiveSession(input: {
  topic: string;
  sessionId: string;
  employeeId: string;
  lastSeq: number;
  lastEventType: string | null;
  isProcessing: boolean;
}): void {
  const db = getAgentDb();
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO active_session_state
      (topic, session_id, employee_id, last_seq, last_event_type, is_processing, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, unixepoch() * 1000)
  `);
  stmt.run(
    input.topic,
    input.sessionId,
    input.employeeId,
    input.lastSeq,
    input.lastEventType,
    input.isProcessing ? 1 : 0,
  );
}

/**
 * Mark a topic as no longer processing. Keeps the row (so a
 * restart that races the finish doesn't lose the lastSeq
 * history) but flips the flag so a subsequent `listActiveSessions`
 * doesn't return it.
 *
 * "Soft finish" vs hard delete: we keep the row around for ~5
 * minutes (enforced by `pruneStaleFinishedSessions`, called from
 * the same hook) so a renderer that comes back online within that
 * window can still resume from `lastSeq`. After 5 min we drop
 * the row to bound disk usage.
 */
export function markFinished(topic: string): void {
  const db = getAgentDb();
  db.prepare(
    'UPDATE active_session_state SET is_processing = 0, updated_at = unixepoch() * 1000 WHERE topic = ?',
  ).run(topic);
}

/** Hard-delete a row. Used when the user explicitly deletes the
 *  session (so we never want to auto-resume on restart). */
export function deleteActiveSession(topic: string): void {
  const db = getAgentDb();
  db.prepare('DELETE FROM active_session_state WHERE topic = ?').run(topic);
}

/**
 * Read every still-processing session, newest first. This is the
 * boot-path: the renderer fetches this list, rebuilds the
 * chatTaskRegistry ghost entries, and the agent-events singleton
 * resumes the EventSource with `?since=<lastSeq>` to fill the gap.
 */
export function listActiveSessions(): ActiveSessionSnapshot[] {
  const db = getAgentDb();
  // ponytail: node:sqlite 的 `DatabaseSync` 只暴露 `prepare(...).all/get/run`，
  // 没有 better-sqlite3 的泛型 `query<T, P>(sql)`。同模式见 `bus-event-log.ts`。
  const rows = db
    .prepare(
      `SELECT topic, session_id, employee_id, last_seq, last_event_type, is_processing, updated_at
         FROM active_session_state
        WHERE is_processing = 1
        ORDER BY updated_at DESC`,
    )
    .all() as Array<{
      topic: string;
      session_id: string;
      employee_id: string;
      last_seq: number;
      last_event_type: string | null;
      is_processing: number;
      updated_at: number;
    }>;
  return rows.map((r) => ({
    topic: r.topic,
    sessionId: r.session_id,
    employeeId: r.employee_id,
    lastSeq: r.last_seq,
    lastEventType: r.last_event_type,
    isProcessing: r.is_processing === 1,
    updatedAt: r.updated_at,
  }));
}

/**
 * Drop finished rows older than `olderThanMs`. Default 5 minutes.
 * Called from a periodic sweep (Day 7 hook-up) — for now, callers
 * invoke it explicitly. Plan 045 §7 风险表"buffer 4096 内存涨"
 * is bounded by the same sweep so this file is the natural home
 * for the periodic-call site.
 */
export function pruneStaleFinishedSessions(olderThanMs = 5 * 60 * 1000): number {
  const db = getAgentDb();
  const cutoff = Date.now() - olderThanMs;
  const result = db
    .prepare(
      'DELETE FROM active_session_state WHERE is_processing = 0 AND updated_at < ?',
    )
    .run(cutoff);
  return Number(result.changes ?? 0);
}
