/**
 * active-session-state.test.ts — Plan 045 (v1.0.29) Day 5 P1
 *
 * Coverage of the durable active-session mirror:
 *   - upsert overwrites same topic (idempotent)
 *   - markFinished keeps the row but flips the flag
 *   - listActiveSessions returns only is_processing = 1, newest first
 *   - pruneStaleFinishedSessions drops finished rows past cutoff
 *
 * The DB is redirected to a tmpdir via CLAWDAO_CONFIG_HOME so the
 * test never touches `~/.clawdao/agent-server.db`. Each test case
 * resets the handle so the assertions don't bleed.
 *
 * Run with `bun test src/__tests__/active-session-state.test.ts`
 * from the agent-server root.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { _resetAgentDbForTests } from '../db';
import {
  deleteActiveSession,
  listActiveSessions,
  markFinished,
  pruneStaleFinishedSessions,
  upsertActiveSession,
} from '../active-session-state';

let tmpConfigHome: string;
let savedClawdaoConfigHome: string | undefined;

beforeEach(() => {
  tmpConfigHome = mkdtempSync(join(tmpdir(), 'clawdao-active-sessions-'));
  savedClawdaoConfigHome = process.env.CLAWDAO_CONFIG_HOME;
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

describe('active-session-state — upsert', () => {
  test('first write creates a row retrievable by list', () => {
    upsertActiveSession({
      topic: 'clawdao:ceo',
      sessionId: 'ceo-session-1',
      employeeId: 'ceo',
      lastSeq: 5,
      lastEventType: 'thinking',
      isProcessing: true,
    });
    const active = listActiveSessions();
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      topic: 'clawdao:ceo',
      sessionId: 'ceo-session-1',
      employeeId: 'ceo',
      lastSeq: 5,
      lastEventType: 'thinking',
      isProcessing: true,
    });
  });

  test('upsert on existing topic overwrites in place (no duplicate rows)', () => {
    upsertActiveSession({
      topic: 'clawdao:employee:alice',
      sessionId: 's1',
      employeeId: 'alice',
      lastSeq: 0,
      lastEventType: null,
      isProcessing: true,
    });
    upsertActiveSession({
      topic: 'clawdao:employee:alice',
      sessionId: 's1',
      employeeId: 'alice',
      lastSeq: 42,
      lastEventType: 'complete',
      isProcessing: true,
    });
    const active = listActiveSessions();
    expect(active).toHaveLength(1);
    expect(active[0]?.lastSeq).toBe(42);
    expect(active[0]?.lastEventType).toBe('complete');
  });
});

describe('active-session-state — markFinished', () => {
  test('keeps the row but flips isProcessing to false', () => {
    upsertActiveSession({
      topic: 'clawdao:ceo',
      sessionId: 's1',
      employeeId: 'ceo',
      lastSeq: 10,
      lastEventType: 'thinking',
      isProcessing: true,
    });
    markFinished('clawdao:ceo');
    // Finished rows are filtered out of listActiveSessions.
    expect(listActiveSessions()).toHaveLength(0);
  });
});

describe('active-session-state — list ordering', () => {
  test('returns newest-updated first', async () => {
    upsertActiveSession({
      topic: 'clawdao:ceo',
      sessionId: 's1',
      employeeId: 'ceo',
      lastSeq: 1,
      lastEventType: null,
      isProcessing: true,
    });
    // Force a measurable gap between the two writes so the
    // ORDER BY updated_at DESC is deterministic; SQLite's
    // unixepoch() returns the same millisecond if the calls
    // land in the same tick.
    await new Promise<void>((r) => setTimeout(r, 5));
    upsertActiveSession({
      topic: 'clawdao:employee:alice',
      sessionId: 's2',
      employeeId: 'alice',
      lastSeq: 1,
      lastEventType: null,
      isProcessing: true,
    });
    const active = listActiveSessions();
    expect(active).toHaveLength(2);
    // Alice is newer → first.
    expect(active[0]?.topic).toBe('clawdao:employee:alice');
    expect(active[1]?.topic).toBe('clawdao:ceo');
  });
});

describe('active-session-state — delete + prune', () => {
  test('deleteActiveSession removes the row entirely', () => {
    upsertActiveSession({
      topic: 'clawdao:ceo',
      sessionId: 's1',
      employeeId: 'ceo',
      lastSeq: 0,
      lastEventType: null,
      isProcessing: true,
    });
    deleteActiveSession('clawdao:ceo');
    expect(listActiveSessions()).toHaveLength(0);
  });

  test('pruneStaleFinishedSessions drops finished rows older than cutoff', async () => {
    upsertActiveSession({
      topic: 'clawdao:ceo',
      sessionId: 's1',
      employeeId: 'ceo',
      lastSeq: 0,
      lastEventType: null,
      isProcessing: true,
    });
    markFinished('clawdao:ceo');
    // 0ms cutoff = anything older than "right now" is dropped.
    // We need to give the markFinished call's updated_at a chance
    // to land in the past, otherwise the just-written timestamp
    // is still >= now and nothing matches.
    await new Promise<void>((r) => setTimeout(r, 5));
    const removed = pruneStaleFinishedSessions(0);
    expect(removed).toBe(1);
    expect(listActiveSessions()).toHaveLength(0);
  });
});
