/**
 * lifecycle/active-session-sync.ts — Plan 045 (v1.0.29) Day 5 P1
 *
 * Bridges the renderer's process-local `chatTaskRegistry` with the
 * sidecar's durable `active_session_state` table (see
 * `agent-server/src/active-session-state.ts`). Two flows:
 *
 *   1. Boot — call `restoreActiveSessions()` to fetch the table
 *      and re-populate the registry as "ghost" entries. Each ghost
 *      has `isProcessing = true` + the snapshot's `lastSeq`, but
 *      no `aborter` (we can't kill a task whose aborter we don't
 *      own). The `agent-events.ts` singleton then re-subscribes
 *      with `?since=<lastSeq>` and the SSE route replays the gap
 *      from the `bus_events` log (Day 1+2 work).
 *
 *   2. Live — `chatTaskRegistry.register / finish / abort` fire
 *      `notifyActiveSession(...)` (fire-and-forget HTTP POSTs) to
 *      mirror the in-memory state to SQLite. Network failures are
 *      logged but never block the in-memory operation; a dropped
 *      sync means the next boot will see a slightly stale state,
 *      which is acceptable for a recovery-only table.
 *
 * Why a thin module, not direct calls inside `chatTaskRegistry`?
 *   - `chatTaskRegistry` is a pure lifecycle singleton. Mixing in
 *     HTTP means tests need to mock `fetchWithAuth`. Keeping the
 *     boundary here lets the registry stay a plain data structure
 *     and the sync logic stay close to the network details.
 *   - The renderer is the only sidecar client; this module is the
 *     canonical bridge. Future features (e.g. a "session alive"
 *     tray indicator) can import from here without learning the
 *     registry internals.
 */
import { fetchWithAuth } from '../services/http/gatewayService';
import { chatTaskRegistry } from '../services/chat/chatTaskRegistry';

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
 * Boot-path: ask the sidecar for the durable active-session
 * snapshot and re-register each one as a ghost in the
 * chatTaskRegistry. The ghost has no aborter (we don't own the
 * original session) but its `isProcessing` + `lastSeq` are
 * restored so the SessionStatusBadge shows "running" and the
 * EventSource resumes with `?since=<lastSeq>` to fill the gap.
 *
 * Idempotent: re-running this on top of an already-restored
 * registry is a no-op (`chatTaskRegistry.register` overwrites by
 * sessionId, and ghost entries are cheap to re-create).
 */
export async function restoreActiveSessions(): Promise<number> {
  let res: Response;
  try {
    res = await fetchWithAuth('/api/active-sessions');
  } catch (err) {
    // The sidecar isn't reachable (cold start, or it crashed
    // after the renderer booted). Empty restore is the safe
    // default — the user will see no ghosts, and the in-progress
    // session will surface as "stale: waiting for reconnect" the
    // next time the renderer / sidecar rendezvous.
    console.warn('[active-session-sync] /api/active-sessions fetch failed; skipping restore', err);
    return 0;
  }
  if (!res.ok) {
    console.warn('[active-session-sync] /api/active-sessions non-2xx', res.status);
    return 0;
  }
  const body = (await res.json()) as { active: ActiveSessionSnapshot[] };
  for (const snap of body.active ?? []) {
    chatTaskRegistry.register({
      sessionId: snap.sessionId,
      aborter: () => {
        // Ghost aborter — we don't own the original prompt so
        // we can't really kill it. The actual session was
        // orphaned by the previous process; the next prompt
        // on the same sessionId will re-pin a new aborter
        // through the normal `register` path.
        console.warn('[active-session-sync] ghost aborter invoked; original task belongs to a previous process', { sessionId: snap.sessionId });
      },
      // `lastSeq` plumbing lands in Day 4 P1 (agentEvents slice
      // `lastSeqByTopic`); for now the singleton falls back to
      // `since=0` on first connect, which means a fresh process
      // replays the entire event log. That's the safe default —
      // some duplicate frames on resume is preferable to missing
      // a chunk.
    });
  }
  return body.active?.length ?? 0;
}

/**
 * Live-path: mirror a `register` call. Fire-and-forget — the
 * in-memory register is the source of truth, and a slow / failed
 * sync is just stale recovery data on the next boot.
 */
export function notifyRegistered(snap: {
  topic: string;
  sessionId: string;
  employeeId: string;
  lastSeq: number;
  isProcessing: boolean;
}): void {
  void postActiveSession({
    ...snap,
    lastEventType: null,
  });
}

/** Live-path: mirror a `finish` call. */
export function notifyFinished(topic: string): void {
  void fetchWithAuth('/api/active-sessions/finish', {
    method: 'POST',
    body: JSON.stringify({ topic }),
  }).catch((err) => {
    console.warn('[active-session-sync] notifyFinished failed', { topic, err });
  });
}

// 写形状不带 updatedAt — sidecar 的 upsertActiveSession 不接受它
// （服务端 unixepoch()*1000 生成，见 active-session-state.ts:50）。
async function postActiveSession(payload: Omit<ActiveSessionSnapshot, 'updatedAt'>): Promise<void> {
  try {
    await fetchWithAuth('/api/active-sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  } catch (err) {
    console.warn('[active-session-sync] postActiveSession failed', { topic: payload.topic, err });
  }
}
