/**
 * ceoChat.archive.ts — Plan 048 W5
 *
 * One-shot migration utility: collapse the bloated
 * `clawdao.ceoChat.sessions.v1` localStorage payload (up to 26 MB on
 * heavy users) into a thin archive `clawdao.ceoChat.archive.v1` that
 * keeps session metadata + the most recent 20 messages per session
 * with attachments / tool results stripped.
 *
 * Lives in its own module (vs. inlined in `ceoChat.slice.ts`) so the
 * Settings → Data "Archive CEO history" button can call a pure
 * function and tests can run in isolation against a mock localStorage.
 */

export const CEO_CHAT_PERSIST_KEY = 'clawdao.ceoChat.sessions.v1';
export const CEO_CHAT_ARCHIVE_KEY = 'clawdao.ceoChat.archive.v1';

/** Max messages per session to keep in the archive. Older messages
 *  are dropped (they live in the sidecar JSONL anyway — see
 *  pi-runtime.ts `getSessionEntries`). */
export const ARCHIVE_KEEP_MESSAGES = 20;

export interface ArchiveSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** Slimmed messages — see `slimMessage`. */
  messages: Array<{
    id: string;
    role: 'user' | 'ceo';
    content: string;
    createdAt: string;
  }>;
}

export interface ArchivePayload {
  /** ISO timestamp of the archive run. */
  archivedAt: string;
  /** Plan 048 W5 release marker. */
  archiveVersion: 'v1';
  originalBytes: number;
  archivedBytes: number;
  sessionCount: number;
  sessions: ArchiveSession[];
}

export interface ArchiveResult {
  originalBytes: number;
  archivedBytes: number;
  sessionCount: number;
  savedBytes: number;
}

/** Strip attachments / tool calls / tool results / thinking blocks /
 *  tasks — only the bare conversation text survives. Called once per
 *  message during the migration. */
export function slimMessage(m: Record<string, unknown>): ArchiveSession['messages'][number] {
  return {
    id: String(m.id ?? ''),
    role: m.role === 'user' ? 'user' : 'ceo',
    content: typeof m.content === 'string' ? m.content : '',
    createdAt: typeof m.createdAt === 'string' ? m.createdAt : new Date().toISOString(),
  };
}

/** Build the archive from a parsed PERSIST_KEY payload. Pure — no
 *  localStorage side effects. */
export function buildArchive(parsed: {
  sessions?: Array<Record<string, unknown>>;
}): ArchivePayload {
  const sessions = Array.isArray(parsed.sessions) ? parsed.sessions : [];
  const slimSessions: ArchiveSession[] = sessions.map((s) => {
    const messages = Array.isArray(s.messages) ? s.messages : [];
    const keep = messages.slice(-ARCHIVE_KEEP_MESSAGES).map(slimMessage);
    return {
      id: String(s.id ?? ''),
      title: typeof s.title === 'string' ? s.title : '新会话',
      createdAt: typeof s.createdAt === 'string' ? s.createdAt : new Date().toISOString(),
      updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : new Date().toISOString(),
      messages: keep,
    };
  });
  return {
    archivedAt: new Date().toISOString(),
    archiveVersion: 'v1',
    originalBytes: 0, // filled in by `migrateCeoChatArchive` after re-serializing
    archivedBytes: 0,
    sessionCount: slimSessions.length,
    sessions: slimSessions,
  };
}

/** Read the active PERSIST_KEY, build an archive, write it to the
 *  ARCHIVE_KEY, and clear the original. Returns null if there's
 *  nothing to migrate (no persisted state). Storage I/O is abstracted
 *  as a `{ getItem, setItem, removeItem }` shape so tests can stub
 *  it; the production caller passes the `window.localStorage` object.
 *
 *  v1.0.30 boot-auto-migration (2026-09-11): the legacy PERSIST_KEY
 *  payload can blow past localStorage's 5-10 MB quota (5 MB on macOS
 *  WebKit, 10 MB on Chromium). When that happens every subsequent
 *  `setItem` (audit log, project store, etc.) throws QuotaExceededError
 *  and the sync write blocks the main thread for seconds, stalling the
 *  splash `setIsReady(1500ms)` path and triggering the 8s fallback.
 *  The 26 MB worst case is a user who pasted a single 1.2 MB screenshot
 *  into CEO chat — base64 inflates it ~1.4× and the slice serializes
 *  every message verbatim.
 *
 *  To make the migration robust when the quota is already full:
 *    1. Free the PERSIST_KEY slot FIRST (the dominant cost).
 *    2. THEN attempt the archive write.
 *  If the archive write itself still fails (quota truly exhausted),
 *  the PERSIST_KEY has at least been released and the saved bytes
 *  are reported truthfully. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function migrateCeoChatArchive(storage: StorageLike): ArchiveResult | null {
  const raw = storage.getItem(CEO_CHAT_PERSIST_KEY);
  if (!raw) return null;
  let parsed: { sessions?: Array<Record<string, unknown>> };
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Corrupt — drop the blob so the next setItem has room. New
    // ceoChat code (plan 048 W6) does not read PERSIST_KEY, so this
    // is safe; the user can still recover from sidecar JSONL via the
    // chatSession slice.
    storage.removeItem(CEO_CHAT_PERSIST_KEY);
    return { originalBytes: raw.length, archivedBytes: 0, sessionCount: 0, savedBytes: raw.length };
  }
  const originalBytes = raw.length;
  const archive = buildArchive(parsed);
  const archiveJson = JSON.stringify(archive);
  const archivedBytes = archiveJson.length;
  // ponytail: write a finalized archive (with byte sizes) — the
  // pure `buildArchive` returned sizes of 0 because they aren't known
  // until the JSON is actually stringified.
  const finalized: ArchivePayload = {
    ...archive,
    originalBytes,
    archivedBytes,
  };
  // Free the big slot first so a quota-full localStorage has room
  // for the slim archive write. If the archive write still throws,
  // we've at least reclaimed the dominant cost and the next setItem
  // (audit log, project store) will fit.
  storage.removeItem(CEO_CHAT_PERSIST_KEY);
  try {
    storage.setItem(CEO_CHAT_ARCHIVE_KEY, JSON.stringify(finalized));
  } catch {
    // Quota truly exhausted even after freeing PERSIST_KEY. Don't
    // re-throw — the boot auto-migration is best-effort. Report
    // archivedBytes=0 so the caller can tell the user "freed 5 MB,
    // archive write skipped (quota still full)".
    return {
      originalBytes,
      archivedBytes: 0,
      sessionCount: finalized.sessionCount,
      savedBytes: originalBytes,
    };
  }
  return {
    originalBytes,
    archivedBytes,
    sessionCount: finalized.sessionCount,
    savedBytes: Math.max(0, originalBytes - archivedBytes),
  };
}

/** Read the archive (if any) and return it; returns null if missing.
 *  Used by the Settings → Data "Restore from archive" button. */
export function readArchive(storage: StorageLike): ArchivePayload | null {
  const raw = storage.getItem(CEO_CHAT_ARCHIVE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ArchivePayload;
  } catch {
    return null;
  }
}

/** Inverse of `migrateCeoChatArchive`: replace the PERSIST_KEY with
 *  the archive's serialized JSON, then clear the archive key. The
 *  slice's `buildInitialState` will pick it up on next reload. */
export function restoreCeoChatArchive(storage: StorageLike): boolean {
  const archive = readArchive(storage);
  if (!archive) return false;
  // Reconstruct the legacy shape from the slim archive. We can't bring
  // back attachments / tool calls / thinking (they were dropped), so
  // the restored sessions only contain text — but the user explicitly
  // asked for it.
  const restored = {
    sessions: archive.sessions.map((s) => ({
      id: s.id,
      title: s.title,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      messages: s.messages,
    })),
    activeSessionId: archive.sessions[0]?.id ?? null,
  };
  storage.setItem(CEO_CHAT_PERSIST_KEY, JSON.stringify(restored));
  storage.removeItem(CEO_CHAT_ARCHIVE_KEY);
  return true;
}