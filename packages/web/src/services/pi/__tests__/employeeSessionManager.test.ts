/**
 * EmployeeSessionManager — Plan 053 §3.2 unit tests.
 *
 * jsdom env. We mock `createEmployeeSessionViaAgentServer` to avoid
 * hitting the sidecar, and inject a fake `resolveSession` so the
 * manager has nothing to do with Redux or the employee registry.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ToolDefinition } from '@clawdao/shared-types';
import type { AgentServerSession } from '../../adapters/agent-server';

const mockOpen = vi.fn();
const mockAbort = vi.fn();
const mockDispose = vi.fn();

vi.mock('../../adapters/agent-server', () => ({
  createEmployeeSessionViaAgentServer: (...args: unknown[]) => mockOpen(...args),
}));

import {
  EmployeeSessionManager,
  MAX_EMPLOYEE_SESSIONS,
  DEFAULT_EMPLOYEE_SESSION_ID,
  makeSessionKey,
  parseSessionKey,
  _resetEmployeeSessionManagerForTest,
} from '../employeeSessionManager';

const FAKE_TOOLS: ToolDefinition[] = [
  { name: 'bash', label: 'Bash', description: 'run shell', parameters: { type: 'object' } } as unknown as ToolDefinition,
];

function makeFakeSession(id: string): AgentServerSession {
  return {
    subscribe: () => () => undefined,
    prompt: async () => ({ reply: `ok:${id}` }),
    // ponytail: wrap the vi.fn() mocks so callers can `await` them.
    // The raw `vi.fn()` returns `undefined`, and `.catch()` on
    // `undefined` would throw synchronously, which would skip the
    // dispose() that follows in the eviction chain.
    abort: async () => mockAbort(),
    dispose: () => mockDispose(),
  } as unknown as AgentServerSession;
}

function makeManager(opts: {
  maxSessions?: number;
  now?: () => number;
  resolveSession?: (id: string) => Promise<{ systemPrompt: string; tools: ToolDefinition[] }>;
} = {}) {
  const resolveSession =
    opts.resolveSession ??
    (async () => ({ systemPrompt: 'fake-prompt', tools: FAKE_TOOLS }));
  return new EmployeeSessionManager({
    resolveSession,
    maxSessions: opts.maxSessions,
    now: opts.now,
  });
}

beforeEach(() => {
  mockOpen.mockReset();
  mockAbort.mockReset();
  mockDispose.mockReset();
  _resetEmployeeSessionManagerForTest();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('makeSessionKey / parseSessionKey', () => {
  it('round-trips a canonical key', () => {
    const key = makeSessionKey('emp-1', 'default');
    expect(key).toBe('clawdao:employee:emp-1:default');
    expect(parseSessionKey(key)).toEqual({ employeeId: 'emp-1', sessionId: 'default' });
  });

  it('round-trips a custom sessionId', () => {
    const key = makeSessionKey('emp-2', 'background');
    expect(parseSessionKey(key)).toEqual({ employeeId: 'emp-2', sessionId: 'background' });
  });

  it('treats legacy "clawdao:employee:<id>" form as default sessionId', () => {
    // The legacy `buildEmployeeSessionKey` helper emits this form.
    // Plan 053 §3.1 keeps it readable; the manager treats it as the
    // default session.
    expect(parseSessionKey('clawdao:employee:emp-3')).toEqual({
      employeeId: 'emp-3',
      sessionId: DEFAULT_EMPLOYEE_SESSION_ID,
    });
  });

  it('rejects keys without the clawdao:employee: prefix', () => {
    expect(parseSessionKey('not-a-key')).toBeNull();
    expect(parseSessionKey('clawdao:ceo')).toBeNull();
  });
});

describe('EmployeeSessionManager.getOrCreate', () => {
  it('returns the same session for repeated calls with the same key', async () => {
    const mgr = makeManager();
    mockOpen.mockResolvedValue(makeFakeSession('emp-1'));
    const a = await mgr.getOrCreate('emp-1');
    const b = await mgr.getOrCreate('emp-1');
    expect(a).toBe(b);
    expect(mockOpen).toHaveBeenCalledTimes(1);
  });

  it('creates a new session for a different key', async () => {
    const mgr = makeManager();
    mockOpen.mockResolvedValueOnce(makeFakeSession('emp-1'));
    mockOpen.mockResolvedValueOnce(makeFakeSession('emp-2'));
    const a = await mgr.getOrCreate('emp-1');
    const b = await mgr.getOrCreate('emp-2');
    expect(a).not.toBe(b);
    expect(mockOpen).toHaveBeenCalledTimes(2);
  });

  it('uses "default" as the sessionId when none is passed', async () => {
    const mgr = makeManager();
    mockOpen.mockResolvedValue(makeFakeSession('emp-1'));
    await mgr.getOrCreate('emp-1');
    const [opts] = mockOpen.mock.calls[0] as [{ employeeId: string }];
    expect(opts.employeeId).toBe('emp-1');
    expect(mgr.list()[0].sessionId).toBe(DEFAULT_EMPLOYEE_SESSION_ID);
  });

  it('tracks separate sessions per sessionId for the same employee', async () => {
    const mgr = makeManager();
    mockOpen.mockResolvedValueOnce(makeFakeSession('emp-1-default'));
    mockOpen.mockResolvedValueOnce(makeFakeSession('emp-1-bg'));
    const a = await mgr.getOrCreate('emp-1', 'default');
    const b = await mgr.getOrCreate('emp-1', 'background');
    expect(a).not.toBe(b);
    expect(mgr.list()).toHaveLength(2);
  });

  it('memoizes the open promise across concurrent first calls', async () => {
    const mgr = makeManager();
    let resolveOpen!: (s: AgentServerSession) => void;
    const session = makeFakeSession('emp-1');
    const openPromise = new Promise<AgentServerSession>((r) => (resolveOpen = r));
    mockOpen.mockReturnValue(openPromise);
    const aPromise = mgr.getOrCreate('emp-1');
    const bPromise = mgr.getOrCreate('emp-1');
    // Let the openSession() async function start so mockOpen is
    // called and the memoized promise is set on the cache entry.
    await Promise.resolve();
    await Promise.resolve();
    expect(mockOpen).toHaveBeenCalledTimes(1);
    resolveOpen(session);
    const [a, b] = await Promise.all([aPromise, bPromise]);
    expect(a).toBe(session);
    expect(b).toBe(session);
  });

  it('rejects an empty employeeId without calling open', async () => {
    const mgr = makeManager();
    await expect(mgr.getOrCreate('')).rejects.toThrow(/employeeId is required/);
    expect(mockOpen).not.toHaveBeenCalled();
  });

  it('invokes the resolver with the right employeeId', async () => {
    const resolveSession = vi.fn(async () => ({ systemPrompt: 'p', tools: FAKE_TOOLS }));
    const mgr = makeManager({ resolveSession });
    mockOpen.mockResolvedValue(makeFakeSession('emp-7'));
    await mgr.getOrCreate('emp-7');
    expect(resolveSession).toHaveBeenCalledWith('emp-7');
  });
});

describe('EmployeeSessionManager.list', () => {
  it('returns an empty array when nothing has been opened', () => {
    const mgr = makeManager();
    expect(mgr.list()).toEqual([]);
  });

  it('returns an entry per live session with correct shape', async () => {
    const mgr = makeManager();
    mockOpen.mockResolvedValue(makeFakeSession('emp-1'));
    await mgr.getOrCreate('emp-1');
    const [info] = mgr.list();
    expect(info).toMatchObject({
      employeeId: 'emp-1',
      sessionId: 'default',
      sessionKey: 'clawdao:employee:emp-1:default',
      taskCount: 1,
    });
    expect(typeof info.createdAt).toBe('string');
    expect(typeof info.lastUsedAt).toBe('string');
  });

  it('increments taskCount on each getOrCreate call', async () => {
    const mgr = makeManager();
    mockOpen.mockResolvedValue(makeFakeSession('emp-1'));
    await mgr.getOrCreate('emp-1');
    await mgr.getOrCreate('emp-1');
    await mgr.getOrCreate('emp-1');
    expect(mgr.list()[0].taskCount).toBe(3);
  });
});

describe('EmployeeSessionManager.evict', () => {
  it('removes the entry and aborts the underlying session', async () => {
    const mgr = makeManager();
    mockOpen.mockResolvedValue(makeFakeSession('emp-1'));
    const session = await mgr.getOrCreate('emp-1');
    await mgr.evict('emp-1');
    expect(mgr.list()).toEqual([]);
    expect(mockAbort).toHaveBeenCalledTimes(1);
    expect(mockDispose).toHaveBeenCalledTimes(1);
    // Reference held to ensure it's the same session we opened.
    expect(session).toBeDefined();
  });

  it('removes every session belonging to the employee, not just the default', async () => {
    const mgr = makeManager();
    mockOpen.mockResolvedValueOnce(makeFakeSession('emp-1-default'));
    mockOpen.mockResolvedValueOnce(makeFakeSession('emp-1-bg'));
    await mgr.getOrCreate('emp-1', 'default');
    await mgr.getOrCreate('emp-1', 'background');
    expect(mgr.list()).toHaveLength(2);
    await mgr.evict('emp-1');
    expect(mgr.list()).toEqual([]);
  });

  it('leaves other employees alone', async () => {
    const mgr = makeManager();
    mockOpen.mockResolvedValueOnce(makeFakeSession('emp-1'));
    mockOpen.mockResolvedValueOnce(makeFakeSession('emp-2'));
    await mgr.getOrCreate('emp-1');
    await mgr.getOrCreate('emp-2');
    await mgr.evict('emp-1');
    expect(mgr.list().map((i) => i.employeeId)).toEqual(['emp-2']);
  });

  it('is a no-op for an unknown employee', async () => {
    const mgr = makeManager();
    await expect(mgr.evict('never-opened')).resolves.toBeUndefined();
    expect(mockAbort).not.toHaveBeenCalled();
  });

  it('swallows abort failures (best-effort teardown)', async () => {
    const mgr = makeManager();
    mockOpen.mockResolvedValue(makeFakeSession('emp-1'));
    await mgr.getOrCreate('emp-1');
    mockAbort.mockRejectedValueOnce(new Error('already gone'));
    await expect(mgr.evict('emp-1')).resolves.toBeUndefined();
    expect(mgr.list()).toEqual([]);
  });
});

describe('EmployeeSessionManager LRU eviction', () => {
  it('evicts the oldest entry when capacity is reached', async () => {
    // Cap = 2 so we can drive eviction with a tiny test.
    const mgr = makeManager({ maxSessions: 2 });
    const now = vi.fn(() => 1_000);
    mgr._setNowForTest(now);
    mockOpen.mockImplementation(async () => makeFakeSession('s'));

    await mgr.getOrCreate('emp-1');
    now.mockReturnValue(2_000);
    await mgr.getOrCreate('emp-2');
    expect(mgr.list().map((i) => i.employeeId)).toEqual(['emp-1', 'emp-2']);

    // Adding emp-3 should evict emp-1 (oldest lastUsedAt).
    now.mockReturnValue(3_000);
    await mgr.getOrCreate('emp-3');
    expect(mgr.list().map((i) => i.employeeId).sort()).toEqual(['emp-2', 'emp-3']);
  });

  it('refreshes lastUsedAt on every getOrCreate so active sessions survive eviction', async () => {
    const mgr = makeManager({ maxSessions: 2 });
    const now = vi.fn(() => 1_000);
    mgr._setNowForTest(now);
    mockOpen.mockImplementation(async () => makeFakeSession('s'));

    await mgr.getOrCreate('emp-1'); // lastUsedAt = 1_000
    now.mockReturnValue(2_000);
    await mgr.getOrCreate('emp-2'); // lastUsedAt = 2_000
    // Touch emp-1 to refresh its lastUsedAt.
    now.mockReturnValue(3_000);
    await mgr.getOrCreate('emp-1'); // lastUsedAt = 3_000
    // Now emp-2 is the oldest; opening emp-3 should evict emp-2.
    now.mockReturnValue(4_000);
    await mgr.getOrCreate('emp-3');
    expect(mgr.list().map((i) => i.employeeId).sort()).toEqual(['emp-1', 'emp-3']);
  });

  it('uses MAX_EMPLOYEE_SESSIONS as the default cap', () => {
    expect(MAX_EMPLOYEE_SESSIONS).toBe(50);
  });

  it('aborts the evicted session in the background', async () => {
    const mgr = makeManager({ maxSessions: 1 });
    mockOpen.mockImplementation(async () => makeFakeSession('s'));
    await mgr.getOrCreate('emp-1');
    expect(mockAbort).not.toHaveBeenCalled();
    await mgr.getOrCreate('emp-2');
    // Eviction is fire-and-forget — let the .then chain flush
    // (the sidecar session promise already resolved, but the
    // .then → abort → dispose chain is a few microtasks deep).
    await new Promise((r) => setTimeout(r, 10));
    expect(mockAbort).toHaveBeenCalledTimes(1);
    expect(mockDispose).toHaveBeenCalledTimes(1);
  });
});
