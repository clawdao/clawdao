/**
 * ws-bus-fallback.test.ts — Plan 045 (v1.0.29) T1/T2 buffer + DB integration.
 *
 * Covers the cross-layer contract:
 *   - 4096-event ring buffer (BUFFER_CAP)
 *   - 75% flush threshold (BUS_FLUSH_THRESHOLD)
 *   - drainBusSinceWithFallback merging buffer + DB
 *   - `source` field tells the caller which store(s) were hit
 *
 * The DB is redirected to a tmpdir via CLAWDAO_CONFIG_HOME so the
 * test never touches `~/.clawdao/agent-server.db`. Each test case
 * resets the in-memory bus AND the DB handle so the assertions
 * don't bleed across cases.
 *
 * Run with `bun test src/__tests__/ws-bus-fallback.test.ts` from
 * the agent-server root.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { _resetAgentDbForTests } from '../db';
import {
  _resetBusForTests,
  busBufferOldestSeq,
  busPublish,
  busSubscribe,
  drainBusSinceWithFallback,
} from '../ws-bus';
import { getBusEventMaxSeq } from '../bus-event-log';

let tmpConfigHome: string;
let savedClawdaoConfigHome: string | undefined;

beforeEach(() => {
  tmpConfigHome = mkdtempSync(join(tmpdir(), 'clawdao-ws-bus-fallback-'));
  savedClawdaoConfigHome = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_CONFIG_HOME = tmpConfigHome;
  _resetBusForTests();
  _resetAgentDbForTests();
});

afterEach(() => {
  _resetBusForTests();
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

describe('ws-bus — BUFFER_CAP 4096 with flush at 3072', () => {
  test('publish 5000 events: in-memory buffer stays ≤ 4096 and DB has the rest', () => {
    const topic = 'test:flood';
    for (let i = 1; i <= 5000; i++) {
      busPublish(topic, { type: 'delta', n: i } as any);
    }

    // The DB has every event older than the live tail. The buffer
    // holds the most recent BUFFER_CAP. The threshold is hit
    // multiple times during the 5000-publish flood, each time
    // moving half the buffer to SQLite. After the last publish
    // the buffer is at 4096 and the DB has every event that ever
    // aged out.
    //
    // Verify: a drain that asks for "everything" must return all
    // 5000 events in order (buffer + DB merged).
    const full = drainBusSinceWithFallback(topic, 0, 10000);
    expect(full.events).toHaveLength(5000);
    expect(full.nextSince).toBe(5000);
    expect(full.source).toBe('merged');

    // The first event is n=1, the last is n=5000 — proves no
    // duplicates and no gaps from the merge.
    expect((full.events[0] as unknown as { n: number }).n).toBe(1);
    expect((full.events[4999] as unknown as { n: number }).n).toBe(5000);
  });

  test('pure buffer path: small publish count never hits the DB', () => {
    const topic = 'test:buffer-only';
    for (let i = 1; i <= 100; i++) {
      busPublish(topic, { type: 'x', n: i } as any);
    }
    // 100 < 3072 threshold → no flush ever happened.
    expect(getBusEventMaxSeq(topic)).toBe(0);
    const result = drainBusSinceWithFallback(topic, 0);
    expect(result.source).toBe('buffer');
    expect(result.events).toHaveLength(100);
  });
});

describe('drainBusSinceWithFallback — cursor and source semantics', () => {
  test('source = "buffer" when sinceSeq is covered by in-memory tail', () => {
    const topic = 'test:buf-only-drain';
    for (let i = 1; i <= 50; i++) {
      busPublish(topic, { type: 'x', n: i } as any);
    }
    const result = drainBusSinceWithFallback(topic, 25);
    expect(result.source).toBe('buffer');
    expect(result.events).toHaveLength(25);
    expect(result.nextSince).toBe(50);
  });

  test('source = "merged" when DB has the head and buffer has the tail', () => {
    const topic = 'test:merged';
    // Force a flush by publishing past the threshold.
    for (let i = 1; i <= 3500; i++) {
      busPublish(topic, { type: 'x', n: i } as any);
    }
    // DB has the head (1..~2048), buffer has the tail.
    expect(getBusEventMaxSeq(topic)).toBeGreaterThan(0);
    const result = drainBusSinceWithFallback(topic, 0, 10000);
    expect(result.source).toBe('merged');
    expect(result.events).toHaveLength(3500);
    expect(result.nextSince).toBe(3500);
  });

  test('sinceSeq past the tail returns an empty drain without erroring', () => {
    const topic = 'test:idle';
    for (let i = 1; i <= 10; i++) {
      busPublish(topic, { type: 'x', n: i } as any);
    }
    const result = drainBusSinceWithFallback(topic, 9999);
    expect(result.events).toEqual([]);
    expect(result.nextSince).toBe(9999);
  });

  test('per-topic isolation: drain of topic A does not see events of topic B', () => {
    busPublish('topic:a', { type: 'from-a' } as any);
    busPublish('topic:b', { type: 'from-b' } as any);
    const aOnly = drainBusSinceWithFallback('topic:a', 0);
    expect(aOnly.events).toHaveLength(1);
    expect((aOnly.events[0] as { type: string }).type).toBe('from-a');

    const bOnly = drainBusSinceWithFallback('topic:b', 0);
    expect(bOnly.events).toHaveLength(1);
    expect((bOnly.events[0] as { type: string }).type).toBe('from-b');
  });
});

/**
 * v1.0.30 — every frame the SSE client sees must carry `seq`, because
 * that is the client's `?since=` resume cursor (`entry.lastSeq` in
 * agent-events.ts). Live frames used to be emitted without it, so the
 * cursor stayed parked at the last replay's tail and every reconnect
 * re-delivered everything published since — including
 * `ask:user-question` frames the user had already answered, which
 * re-opened the modal ("弹窗反复出现").
 */
describe('ws-bus — seq travels on every frame (v1.0.30)', () => {
  test('live fan-out carries seq', () => {
    const topic = 'test:seq-live';
    const seen: Array<{ type: string; seq?: number }> = [];
    const unsub = busSubscribe(topic, (e) => seen.push(e as unknown as { type: string; seq?: number }));
    busPublish(topic, { type: 'delta', n: 1 } as any);
    busPublish(topic, { type: 'delta', n: 2 } as any);
    unsub();
    expect(seen.map((e) => e.seq)).toEqual([1, 2]);
  });

  test('drained (replayed) frames carry seq', () => {
    const topic = 'test:seq-replay';
    for (let i = 1; i <= 3; i++) busPublish(topic, { type: 'delta', n: i } as any);
    const { events } = drainBusSinceWithFallback(topic, 0);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  test('advancing the cursor stops re-delivery (the reconnect loop)', () => {
    const topic = 'test:seq-cursor';
    for (let i = 1; i <= 5; i++) busPublish(topic, { type: 'delta', n: i } as any);

    // A client that just drained takes the tail seq as its cursor.
    const first = drainBusSinceWithFallback(topic, 0);
    const cursor = first.events[first.events.length - 1]!.seq;
    expect(cursor).toBe(5);

    // Reconnecting from that cursor must be empty — this is the
    // assertion that fails if live frames ever lose their seq again.
    expect(drainBusSinceWithFallback(topic, cursor).events).toEqual([]);

    // Only genuinely new events come through.
    busPublish(topic, { type: 'delta', n: 6 } as any);
    const third = drainBusSinceWithFallback(topic, cursor);
    expect(third.events.map((e) => (e as unknown as { n: number }).n)).toEqual([6]);
    expect(third.events[0]!.seq).toBe(6);
  });
});

/**
 * v1.0.30 runtime-stability fix — `busBufferOldestSeq` is the "live
 * boundary" the SSE replay uses to stop the DB backlog read before it
 * re-sends what the in-memory buffer already covers.
 */
describe('busBufferOldestSeq — v1.0.30 replay boundary', () => {
  test('empty topic → 0 (no boundary, drain the DB tail)', () => {
    expect(busBufferOldestSeq('nothing:here')).toBe(0);
  });

  test('small publish → oldest buffered seq', () => {
    for (let i = 1; i <= 5; i++) busPublish('live:boundary', { type: 'x', n: i } as any);
    expect(busBufferOldestSeq('live:boundary')).toBe(1);
  });

  test('after a flush the boundary advances to the retained tail', () => {
    for (let i = 1; i <= 3500; i++) busPublish('live:flush', { type: 'x', n: i } as any);
    const oldest = busBufferOldestSeq('live:flush');
    // The buffer holds the newest ≤4096 (here 3500 total, so still all),
    // but the DB has the flushed head — the boundary must be > 0 so the
    // replay does not double-read the flushed rows.
    expect(oldest).toBeGreaterThan(0);
    expect(oldest).toBeLessThanOrEqual(3500);
  });
});
