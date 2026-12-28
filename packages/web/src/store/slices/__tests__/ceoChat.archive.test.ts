/**
 * ceoChat.archive.test.ts — Plan 048 W5 + v1.0.30 quota-safe boot auto-migration.
 */
import { describe, expect, test } from 'vitest';
import {
  migrateCeoChatArchive,
  readArchive,
  restoreCeoChatArchive,
  slimMessage,
  buildArchive,
  CEO_CHAT_PERSIST_KEY,
  CEO_CHAT_ARCHIVE_KEY,
  ARCHIVE_KEEP_MESSAGES,
  type StorageLike,
} from '../ceoChat.archive';

/* Minimal in-memory storage stub. Mirrors `StorageLike`. */
function makeStorage(): Storage & { __data: Record<string, string> } {
  const data: Record<string, string> = {};
  return {
    __data: data,
    getItem(key: string) {
      return data[key] ?? null;
    },
    setItem(key: string, value: string) {
      data[key] = value;
    },
    removeItem(key: string) {
      delete data[key];
    },
    clear() {
      for (const k of Object.keys(data)) delete data[k];
    },
    key() {
      return null;
    },
    get length() {
      return Object.keys(data).length;
    },
  };
}

/** Storage stub that throws `QuotaExceededError` from setItem — mirrors
 *  what macOS WebKit does once the 5 MB origin quota is full. The
 *  boot-time auto-migration path MUST cope with this so the splash
 *  8s fallback doesn't fire on the next setItem.
 *
 *  Only ARCHIVE_KEY setItem throws — the test setup pre-populates
 *  PERSIST_KEY via direct `data[key] = value` so the test's failure
 *  path is purely the slim-archive write, not the test-fixture
 *  setup itself. */
function makeQuotaFullStorage(): StorageLike & { setCalls: number } {
  const data: Record<string, string> = {};
  let setCalls = 0;
  return {
    setCalls,
    getItem(key) {
      return data[key] ?? null;
    },
    setItem(key, value) {
      setCalls += 1;
      // Allow the first removeItem-then-setItem sequence through
      // for the source PERSIST_KEY (it doesn't actually call setItem
      // — only removeItem). Throw only on the archive write.
      if (key === CEO_CHAT_ARCHIVE_KEY) {
        const err = new Error(`Quota exceeded writing ${key}`);
        (err as Error & { name: string }).name = 'QuotaExceededError';
        throw err;
      }
      data[key] = value;
    },
    removeItem(key) {
      delete data[key];
    },
  };
}

describe('slimMessage', () => {
  test('1. drops attachments / toolCalls / toolResults / thinkingBlocks / tasks', () => {
    const out = slimMessage({
      id: 'm1',
      role: 'user',
      content: 'hi',
      createdAt: '2026-01-01',
      attachments: [{ id: 'a', name: 'big', data: 'x'.repeat(1_000_000) }],
      toolCalls: [{ id: 't', name: 'bash', args: { cmd: 'rm -rf /' } }],
      toolResults: [{ toolCallId: 't', content: 'boom' }],
      thinkingBlocks: [{ id: 'tb', text: 'hmm' }],
      tasks: [{ id: 'task-1', title: 'do thing' }],
    });
    expect(out).toEqual({
      id: 'm1',
      role: 'user',
      content: 'hi',
      createdAt: '2026-01-01',
    });
  });
});

describe('buildArchive', () => {
  test('1. keeps last N messages only', () => {
    const messages = Array.from({ length: 100 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 === 0 ? 'user' : 'ceo',
      content: `text-${i}`,
      createdAt: '2026-01-01',
      attachments: [{ data: 'x'.repeat(1000) }],
    }));
    const a = buildArchive({ sessions: [{ id: 's1', messages }] });
    expect(a.sessions[0].messages.length).toBe(ARCHIVE_KEEP_MESSAGES);
    // Last 20 → ids m80..m99
    expect(a.sessions[0].messages[0].id).toBe('m80');
    expect(a.sessions[0].messages[19].id).toBe('m99');
  });

  test('2. preserves title / createdAt / updatedAt metadata', () => {
    const a = buildArchive({
      sessions: [
        {
          id: 's1',
          title: 'Boss meeting',
          createdAt: '2025-12-01',
          updatedAt: '2026-01-15',
          messages: [],
        },
      ],
    });
    expect(a.sessions[0].title).toBe('Boss meeting');
    expect(a.sessions[0].createdAt).toBe('2025-12-01');
  });
});

describe('migrateCeoChatArchive', () => {
  test('1. missing PERSIST_KEY → null', () => {
    const s = makeStorage();
    expect(migrateCeoChatArchive(s)).toBe(null);
  });

  test('2. normal payload → archive written, PERSIST_KEY cleared', () => {
    const s = makeStorage();
    const big = {
      sessions: [
        {
          id: 's1',
          title: 'Boss',
          createdAt: '2025-12-01',
          updatedAt: '2026-01-01',
          messages: Array.from({ length: 50 }, (_, i) => ({
            id: `m${i}`,
            role: 'user',
            content: 'x'.repeat(1000), // heavy
            createdAt: '2026-01-01',
            attachments: [{ data: 'y'.repeat(10000) }],
          })),
        },
      ],
    };
    s.setItem(CEO_CHAT_PERSIST_KEY, JSON.stringify(big));
    const r = migrateCeoChatArchive(s);
    expect(r).not.toBe(null);
    expect(r!.sessionCount).toBe(1);
    expect(r!.originalBytes).toBeGreaterThan(r!.archivedBytes);
    expect(r!.savedBytes).toBe(r!.originalBytes - r!.archivedBytes);
    expect(s.getItem(CEO_CHAT_PERSIST_KEY)).toBe(null);
    const archive = readArchive(s);
    expect(archive?.sessions[0].messages.length).toBe(ARCHIVE_KEEP_MESSAGES);
  });

  test('3. idempotent: running twice is safe (second call returns null)', () => {
    const s = makeStorage();
    s.setItem(
      CEO_CHAT_PERSIST_KEY,
      JSON.stringify({ sessions: [{ id: 's1', messages: [] }] }),
    );
    const first = migrateCeoChatArchive(s);
    expect(first).not.toBe(null);
    const second = migrateCeoChatArchive(s);
    expect(second).toBe(null);
  });

  test('4. malformed JSON → PERSIST_KEY dropped, returns "freed" result', () => {
    // v1.0.30 — corrupted payloads used to silently return null
    // and leave the (broken) PERSIST_KEY on disk. That kept a heavy
    // junk blob occupying quota. We now drop it (so the next setItem
    // has room) and report the freed bytes truthfully.
    const s = makeStorage();
    s.setItem(CEO_CHAT_PERSIST_KEY, '{not json');
    const r = migrateCeoChatArchive(s);
    expect(r).not.toBe(null);
    expect(r!.originalBytes).toBe('{not json'.length);
    expect(r!.archivedBytes).toBe(0);
    expect(r!.sessionCount).toBe(0);
    expect(s.getItem(CEO_CHAT_PERSIST_KEY)).toBe(null);
  });

  test('5. quota-full archive write → PERSIST_KEY still dropped, archivedBytes=0', () => {
    // v1.0.30 — the worst-case scenario: legacy blob fills the 5 MB
    // quota, archive write itself throws. The reorder (remove PERSIST_KEY
    // first) means the dominant cost is reclaimed; the slim archive
    // is best-effort. Caller can still use savedBytes to surface
    // "freed 5 MB, archive write skipped" to the user.
    const s = makeQuotaFullStorage();
    s.setItem(
      CEO_CHAT_PERSIST_KEY,
      JSON.stringify({
        sessions: [
          {
            id: 's1',
            title: 'Heavy',
            createdAt: '2026-01-01',
            updatedAt: '2026-01-01',
            messages: [{ id: 'm0', role: 'user', content: 'hi', createdAt: 't' }],
          },
        ],
      }),
    );
    const r = migrateCeoChatArchive(s);
    expect(r).not.toBe(null);
    expect(r!.sessionCount).toBe(1);
    expect(r!.archivedBytes).toBe(0);
    // savedBytes reflects the PERSIST_KEY we freed even though the
    // archive write itself failed.
    expect(r!.savedBytes).toBe(r!.originalBytes);
    // Critical assertion: the source blob is gone even though the
    // archive write threw. Future setItems (project store, audit log)
    // now have room to write.
    expect(s.getItem(CEO_CHAT_PERSIST_KEY)).toBe(null);
  });
});

describe('restoreCeoChatArchive', () => {
  test('1. round-trip: archive → restore → re-migrates', () => {
    const s = makeStorage();
    s.setItem(
      CEO_CHAT_PERSIST_KEY,
      JSON.stringify({ sessions: [{ id: 's1', messages: [{ id: 'm0', content: 'hi', role: 'user', createdAt: 't' }] }] }),
    );
    migrateCeoChatArchive(s);
    const ok = restoreCeoChatArchive(s);
    expect(ok).toBe(true);
    expect(s.getItem(CEO_CHAT_ARCHIVE_KEY)).toBe(null);
    expect(s.getItem(CEO_CHAT_PERSIST_KEY)).not.toBe(null);
  });

  test('2. no archive → false', () => {
    const s = makeStorage();
    expect(restoreCeoChatArchive(s)).toBe(false);
  });
});