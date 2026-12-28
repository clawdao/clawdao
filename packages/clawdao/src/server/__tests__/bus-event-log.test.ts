/**
 * bus-event-log.test.ts — Plan 045 (v1.0.29) T1/T2 bus-event-log coverage.
 *
 *   T1: SQLite write/read/prune — the persistent overflow log behaves
 *       correctly under append, range read, and bounded prune.
 *   T2: drainBusSinceWithFallback — buffer fast-path + DB fallback
 *       covers the case where a long-running prompt publishes more
 *       events than fit in the 4096 ring.
 *
 * The test swaps the default DB path (via CLAWDAO_CONFIG_HOME →
 * tmpdir) so we never touch the real `~/.clawdao/agent-server.db`.
 * `_resetAgentDbForTests` re-opens the handle on the next call so
 * each `beforeEach` block gets a clean DB without restart.
 *
 * Run with `bun test src/__tests__/bus-event-log.test.ts` from
 * the agent-server root.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  _resetAgentDbForTests,
  getAgentDb,
  getAgentDbPath,
} from '../db';
import {
  BUS_EVENT_MAX_JSON_BYTES,
  appendBusEvent,
  appendBusEvents,
  getBusEventMaxSeq,
  pruneBusEventsOlderThan,
  pruneBusLogBudget,
  pruneStaleBusTopics,
  readBusEventsSince,
  serializeBusEvent,
} from '../bus-event-log';

let tmpConfigHome: string;
let savedClawdaoConfigHome: string | undefined;

beforeEach(() => {
  tmpConfigHome = mkdtempSync(join(tmpdir(), 'clawdao-bus-event-log-'));
  savedClawdaoConfigHome = process.env.CLAWDAO_CONFIG_HOME;
  // getClawdaoConfigHome() reads CLAWDAO_CONFIG_HOME first (see
  // paths.ts); the env-var override is the cleanest way to redirect
  // the agent-server's persistent state without touching paths.ts.
  process.env.CLAWDAO_CONFIG_HOME = tmpConfigHome;
  _resetAgentDbForTests();
});

afterEach(() => {
  _resetAgentDbForTests();
  // v1.0.33 / plan 072 —— 恢复方式必须是「有值才写回去」。
  // 直接 `= savedClawdaoConfigHome` 在 saved 为 undefined 时会把环境变量
  // 设成**字符串 "undefined"**（不是删除！）⇒ 后续任何按
  // `getClawdaoConfigHome()` 拼出来的路径都变成 `undefined/...`，
  // 在 CWD 里留一个野目录，真实配置也读不到。
  if (savedClawdaoConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedClawdaoConfigHome;
  if (tmpConfigHome) {
    rmSync(tmpConfigHome, { recursive: true, force: true });
  }
});

describe('bus-event-log — basic read/write', () => {
  test('appends and reads a single event in seq order', () => {
    const topic = 'test:single';
    const event = { type: 'delta', text: 'hello' } as any;
    appendBusEvent(topic, 42, event);

    const result = readBusEventsSince(topic, 0);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.event).toEqual(event);
    expect(result.items[0]!.seq).toBe(42);
    expect(result.nextSince).toBe(42);
  });

  test('read is strictly greater-than sinceSeq (not ≥)', () => {
    const topic = 'test:strict';
    appendBusEvent(topic, 1, { type: 'a' } as any);
    appendBusEvent(topic, 2, { type: 'b' } as any);
    appendBusEvent(topic, 3, { type: 'c' } as any);

    // Asking for events newer than 1 should skip event 1 itself.
    const result = readBusEventsSince(topic, 1);
    expect(result.items.map((it) => (it.event as { type: string }).type)).toEqual(['b', 'c']);
    expect(result.nextSince).toBe(3);
  });

  test('ignores duplicate (topic, seq) — INSERT OR IGNORE is idempotent', () => {
    const topic = 'test:dup';
    const event = { type: 'a' } as any;
    appendBusEvent(topic, 1, event);
    appendBusEvent(topic, 1, { type: 'different' } as any);

    expect(getBusEventMaxSeq(topic)).toBe(1);
    const result = readBusEventsSince(topic, 0);
    expect(result.items).toHaveLength(1);
    // First write wins; the second is silently dropped.
    expect((result.items[0]!.event as { type: string }).type).toBe('a');
  });

  test('corrupt JSON in a row is skipped without breaking the read', () => {
    const topic = 'test:corrupt';
    appendBusEvent(topic, 1, { type: 'a' } as any);
    // Reach into the DB to inject a malformed row — simulates disk
    // corruption. The read path should log and skip, not throw.
    // Re-import getAgentDb here because _resetAgentDbForTests ran
    // in beforeEach; we need the new handle.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getAgentDb } = require('../db');
    getAgentDb()
      .prepare('INSERT INTO bus_events (topic, seq, event_json) VALUES (?, ?, ?)')
      .run(topic, 2, 'this is not json {');

    const result = readBusEventsSince(topic, 0);
    expect(result.items).toHaveLength(1);
    // Skipped row bumps the cursor so the next read doesn't loop
    // on the same bad row.
    expect(result.nextSince).toBe(2);
  });
});

describe('bus-event-log — bulk append in a single transaction', () => {
  test('appends 100 events and reads them back in order', () => {
    const topic = 'test:bulk';
    const items = Array.from({ length: 100 }, (_, i) => ({
      seq: i + 1,
      event: { type: 'delta', text: `chunk ${i}` } as any,
    }));
    appendBusEvents(topic, items);

    const result = readBusEventsSince(topic, 0, 200);
    expect(result.items).toHaveLength(100);
    expect(result.nextSince).toBe(100);
  });
});

describe('bus-event-log — prune', () => {
  test('keeps the most recent N rows per topic', () => {
    const topic = 'test:prune';
    for (let i = 1; i <= 50; i++) {
      appendBusEvent(topic, i, { type: 'x', n: i } as any);
    }
    const removed = pruneBusEventsOlderThan(topic, 10);
    expect(removed).toBe(40);

    const remaining = readBusEventsSince(topic, 0, 100);
    expect(remaining.items).toHaveLength(10);
    // The oldest kept row is seq=41, so asking for events newer
    // than 40 should return all 10.
    expect(remaining.nextSince).toBe(50);
  });

  test('prune with keepLast=0 is a no-op guard', () => {
    const topic = 'test:no-prune';
    appendBusEvent(topic, 1, { type: 'x' } as any);
    // We deliberately do not want pruneBusEventsOlderThan(topic, 0)
    // to wipe the entire log — a defensive guard turns it into a
    // no-op so a misconfigured caller doesn't lose data.
    const removed = pruneBusEventsOlderThan(topic, 0);
    expect(removed).toBe(0);
    expect(readBusEventsSince(topic, 0).items).toHaveLength(1);
  });
});

describe('bus-event-log — DB path resolution', () => {
  test('agent DB path lives under CLAWDAO_CONFIG_HOME', () => {
    // getAgentDbPath() is called without opening the DB — pure
    // path resolver. Verifies the env-var wiring is correct.
    const path = getAgentDbPath();
    expect(path).toContain(tmpConfigHome);
    expect(path).toMatch(/agent-server\.db$/);
  });
});

/**
 * v1.0.30 runtime-stability fix — regression coverage for the SSE/bus
 * unbounded-growth root causes (huge rows, never-pruned topics,
 * missing global budget). These are the invariants whose absence made
 * the packaged app log "network connection was lost" and get slower
 * the longer it ran.
 */
describe('bus-event-log — v1.0.30 size cap', () => {
  test('serializeBusEvent passes a small event through unchanged', () => {
    const event = { type: 'delta', text: 'hello' } as any;
    expect(JSON.parse(serializeBusEvent(event))).toEqual(event);
  });

  test('serializeBusEvent replaces an oversized event with a tiny stub', () => {
    // 300 KiB of CJK text → 900 K UTF-8 bytes, well over the 256 KiB cap.
    const huge = { type: 'tool_event', text: '中'.repeat(300 * 1024) } as any;
    const json = serializeBusEvent(huge);
    expect(Buffer.byteLength(json, 'utf8')).toBeLessThanOrEqual(1024);
    const parsed = JSON.parse(json);
    expect(parsed.type).toBe('bus-event-truncated');
    expect(parsed.originalType).toBe('tool_event');
    expect(parsed.originalBytes).toBeGreaterThan(BUS_EVENT_MAX_JSON_BYTES);
    // The payload must NOT survive — that is the whole point.
    expect(json).not.toContain('中');
  });

  test('appendBusEvent applies the cap before it hits disk', () => {
    const topic = 'test:oversize';
    appendBusEvent(topic, 1, { type: 'tool_event', text: 'x'.repeat(2 * 1024 * 1024) } as any);
    const row = getAgentDb()
      .prepare('SELECT event_json FROM bus_events WHERE topic = ? AND seq = ?')
      .get(topic, 1) as { event_json: string };
    expect(Buffer.byteLength(row.event_json, 'utf8')).toBeLessThanOrEqual(BUS_EVENT_MAX_JSON_BYTES);
    expect(JSON.parse(row.event_json).type).toBe('bus-event-truncated');
  });
});

describe('bus-event-log — v1.0.30 pruneStaleBusTopics is time-based', () => {
  test('drops rows older than maxIdleMs and keeps fresh ones', () => {
    appendBusEvent('stale:topic', 1, { type: 'a' } as any);
    appendBusEvent('fresh:topic', 2, { type: 'b' } as any);
    // Backdate only the stale topic 2 hours.
    const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
    getAgentDb()
      .prepare('UPDATE bus_events SET created_at = ? WHERE topic = ?')
      .run(twoHoursAgo, 'stale:topic');

    const deleted = pruneStaleBusTopics(60 * 60 * 1000); // 1h idle window
    expect(deleted).toBe(1);
    expect(readBusEventsSince('stale:topic', 0).items).toHaveLength(0);
    expect(readBusEventsSince('fresh:topic', 0).items).toHaveLength(1);
  });

  test('maxIdleMs <= 0 is a guard, never a wipe', () => {
    appendBusEvent('t', 1, { type: 'a' } as any);
    expect(pruneStaleBusTopics(0)).toBe(0);
    expect(readBusEventsSince('t', 0).items).toHaveLength(1);
  });
});

describe('bus-event-log — v1.0.30 global row/byte budget', () => {
  test('maxRows bounds the table and keeps the newest rows', () => {
    for (let i = 1; i <= 120; i++) {
      appendBusEvent('budget', i, { type: 'x', n: i } as any);
    }
    const { rowsDeleted } = pruneBusLogBudget({ maxRows: 50, maxBytes: 0 });
    expect(rowsDeleted).toBe(70);
    const remaining = readBusEventsSince('budget', 0, 1000);
    expect(remaining.items).toHaveLength(50);
    // Oldest kept seq is 71.
    expect(remaining.items[0]!.seq).toBe(71);
    expect(remaining.items[49]!.seq).toBe(120);
  });

  test('maxBytes bounds the table by cumulative event_json size', () => {
    // 40 rows × ~1 KiB = ~40 KiB; budget 8 KiB keeps only the newest few.
    const blob = 'z'.repeat(1000);
    for (let i = 1; i <= 40; i++) {
      appendBusEvent('bytes', i, { type: 'x', blob } as any);
    }
    const { rowsDeleted } = pruneBusLogBudget({ maxRows: 0, maxBytes: 8000 });
    expect(rowsDeleted).toBeGreaterThan(0);
    const bytes = getAgentDb()
      .prepare('SELECT COALESCE(SUM(LENGTH(CAST(event_json AS BLOB))),0) AS b FROM bus_events')
      .get() as { b: number };
    expect(bytes.b).toBeLessThanOrEqual(8000);
    // Newest row must always survive.
    expect(getBusEventMaxSeq('bytes')).toBe(40);
  });

  test('a table already within budget is a no-op', () => {
    appendBusEvent('small', 1, { type: 'x' } as any);
    expect(pruneBusLogBudget({ maxRows: 100, maxBytes: 100000 })).toEqual({
      rowsDeleted: 0,
      bytesDeleted: 0,
    });
  });
});
