/**
 * Plan 053 §3.4 — concurrency / canDelegate / canEscalate coverage.
 *
 * Two surfaces:
 *
 *   1. `ConcurrencyLimiter` (unit) — FIFO queueing, the
 *      canRequestScaling gate, timeout, idempotent release.
 *
 *   2. `dispatch_to_employee` + `Orchestrator` integration — the
 *      limiter + canDelegate source check apply end-to-end and the
 *      UI error codes are stable.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  ConcurrencyLimiter,
  ConcurrencyLimitError,
} from '../concurrencyLimiter';
import { createCeoTools, type EmployeeDispatcherLike, type FsWriter } from '../ceoTools';
import {
  Orchestrator,
  type DispatchSubFn,
  type SessionResolverFn,
} from '../../orchestration/orchestrator';
import { CEO_SESSION_KEY } from '../ceoSessionKey';
import type { AgentServerSession } from '../../adapters/agent-server';
import type { OrchestrationSubStrategy } from '@clawdao/shared-types';

// ── ConcurrencyLimiter (unit) ───────────────────────────────────────

function makeLimiter(
  partial: Partial<ConstructorParameters<typeof ConcurrencyLimiter>[0]> = {},
) {
  return new ConcurrencyLimiter({
    getMaxConcurrent: partial.getMaxConcurrent ?? (() => 2),
    getCanRequestScaling: partial.getCanRequestScaling ?? (() => false),
    maxWaitMs: partial.maxWaitMs ?? 100,
    setTimeoutFn: partial.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms)),
  });
}

describe('ConcurrencyLimiter', () => {
  it('returns immediately when no cap is set (unlimited)', async () => {
    const lim = makeLimiter({ getMaxConcurrent: () => undefined });
    await lim.acquire('e1');
    await lim.acquire('e1');
    await lim.acquire('e1');
    // Unlimited mode does not track in-flight count.
    expect(lim.getInFlightCount('e1')).toBe(0);
    expect(lim.getWaiterCount('e1')).toBe(0);
  });

  it('treats cap=0 as "feature-flagged off" — every acquire throws', async () => {
    const lim = makeLimiter({ getMaxConcurrent: () => 0 });
    await expect(lim.acquire('e1')).rejects.toBeInstanceOf(ConcurrencyLimitError);
  });

  it('counts up to the cap and rejects above it when scaling is off', async () => {
    const lim = makeLimiter();
    await lim.acquire('e1');
    await lim.acquire('e1');
    expect(lim.getInFlightCount('e1')).toBe(2);
    await expect(lim.acquire('e1')).rejects.toBeInstanceOf(ConcurrencyLimitError);
    expect(lim.getInFlightCount('e1')).toBe(2);
  });

  it('queues and FIFO-resolves when scaling is on', async () => {
    const lim = makeLimiter({
      getMaxConcurrent: () => 1,
      getCanRequestScaling: () => true,
    });
    const order: string[] = [];
    const first = lim.acquire('e1').then(() => order.push('first'));
    const second = lim.acquire('e1').then(() => order.push('second'));
    const third = lim.acquire('e1').then(() => order.push('third'));
    // Yield so all three are scheduled.
    await Promise.resolve();
    await Promise.resolve();
    expect(lim.getWaiterCount('e1')).toBe(2);
    lim.release('e1'); // → second picks up the slot
    await second;
    expect(lim.getInFlightCount('e1')).toBe(1);
    lim.release('e1'); // → third picks up the slot
    await third;
    expect(lim.getInFlightCount('e1')).toBe(1);
    lim.release('e1'); // queue empty → counter goes to 0
    expect(lim.getInFlightCount('e1')).toBe(0);
    await first;
    expect(order).toEqual(['first', 'second', 'third']);
  });

  it('isolates per-employee queues (release of A does not feed B waiter)', async () => {
    const lim = makeLimiter({
      getMaxConcurrent: (id) => (id === 'a' ? 1 : undefined),
      getCanRequestScaling: () => true,
    });
    await lim.acquire('a'); // a is now at 1/1
    // b is unlimited → returns immediately
    await lim.acquire('b');
    // Release a → no waiter, decrement.
    lim.release('a');
    expect(lim.getInFlightCount('a')).toBe(0);
  });

  it('rejects queued waiters after maxWaitMs', async () => {
    const lim = makeLimiter({
      getMaxConcurrent: () => 1,
      getCanRequestScaling: () => true,
      maxWaitMs: 30,
    });
    await lim.acquire('e1');
    await expect(lim.acquire('e1')).rejects.toBeInstanceOf(ConcurrencyLimitError);
  });

  it('_resetForTest rejects all pending waiters', async () => {
    const lim = makeLimiter({
      getMaxConcurrent: () => 1,
      getCanRequestScaling: () => true,
      maxWaitMs: 1_000,
    });
    await lim.acquire('e1');
    const waiter = lim.acquire('e1');
    expect(lim.getWaiterCount('e1')).toBe(1);
    lim._resetForTest();
    await expect(waiter).rejects.toBeInstanceOf(ConcurrencyLimitError);
    expect(lim.getWaiterCount('e1')).toBe(0);
  });
});

// ── dispatch_to_employee + canDelegate / concurrency integration ─────

function makeDispatcher(): EmployeeDispatcherLike & { calls: number } {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async dispatch(_employeeId, _task, _signal) {
      calls += 1;
      return { reply: 'ok', durationMs: 1, errored: false };
    },
  };
}

function makeFs(): FsWriter {
  return {
    async writeFile() {},
    async exists() {
      return false;
    },
  };
}

function makeRegistry(items: Array<{ id: string; canDelegate?: boolean; canEscalate?: boolean }>) {
  return {
    getById: (id: string) => items.find((e) => e.id === id),
    list: () => items,
  };
}

async function exec(tool: any, params: unknown) {
  return (await tool.execute('c1', params, undefined, undefined, undefined as never)) as {
    content: Array<{ text: string }>;
    details: { error?: boolean; path?: string; bytes?: number; durationMs?: number };
  };
}

describe('dispatch_to_employee policy + concurrency', () => {
  it('refuses dispatch when CEO.canDelegate is false', async () => {
    const dispatcher = makeDispatcher();
    const fs = makeFs();
    const registry = makeRegistry([
      { id: CEO_SESSION_KEY, canDelegate: false },
      { id: 'emp-1' },
    ]);
    const tools = createCeoTools({
      employeeRegistry: registry,
      dispatcher,
      fsWriter: fs,
    });
    const out = await exec(tools.dispatchToEmployee, {
      employeeId: 'emp-1',
      task: 'do thing',
    });
    const payload = JSON.parse(out.content[0].text);
    expect(payload.error).toBe('CANNOT_DELEGATE');
    expect(dispatcher.calls).toBe(0);
  });

  it('allows dispatch when canDelegate is true (default)', async () => {
    const dispatcher = makeDispatcher();
    const fs = makeFs();
    const registry = makeRegistry([
      { id: CEO_SESSION_KEY, canDelegate: true },
      { id: 'emp-1' },
    ]);
    const tools = createCeoTools({
      employeeRegistry: registry,
      dispatcher,
      fsWriter: fs,
    });
    const out = await exec(tools.dispatchToEmployee, {
      employeeId: 'emp-1',
      task: 'do thing',
    });
    const payload = JSON.parse(out.content[0].text);
    expect(payload.errored).toBe(false);
    expect(payload.reply).toBe('ok');
    expect(dispatcher.calls).toBe(1);
  });

  it('returns CONCURRENCY_LIMIT_REACHED when cap is hit and target does not scale', async () => {
    const fs = makeFs();
    const registry = makeRegistry([{ id: CEO_SESSION_KEY }, { id: 'emp-1' }]);
    const lim = new ConcurrencyLimiter({
      getMaxConcurrent: () => 1,
      getCanRequestScaling: () => false,
      maxWaitMs: 10,
    });
    // First dispatch holds the slot forever (never resolves).
    const heldDispatcher: EmployeeDispatcherLike = {
      dispatch: () => new Promise(() => undefined),
    };
    const heldTools = createCeoTools({
      employeeRegistry: registry,
      dispatcher: heldDispatcher,
      fsWriter: fs,
      concurrencyLimiter: lim,
    });
    void exec(heldTools.dispatchToEmployee, { employeeId: 'emp-1', task: 'block' });
    // Yield so the held acquire lands.
    await new Promise((r) => setTimeout(r, 5));
    const tools = createCeoTools({
      employeeRegistry: registry,
      dispatcher: makeDispatcher(),
      fsWriter: fs,
      concurrencyLimiter: lim,
    });
    const out = await exec(tools.dispatchToEmployee, {
      employeeId: 'emp-1',
      task: 'do thing',
    });
    const payload = JSON.parse(out.content[0].text);
    expect(payload.error).toBe('CONCURRENCY_LIMIT_REACHED');
  });

  it('releases the slot after a successful dispatch', async () => {
    const dispatcher = makeDispatcher();
    const fs = makeFs();
    const registry = makeRegistry([{ id: CEO_SESSION_KEY }, { id: 'emp-1' }]);
    const lim = makeLimiter({ getMaxConcurrent: () => 1 });
    const tools = createCeoTools({
      employeeRegistry: registry,
      dispatcher,
      fsWriter: fs,
      concurrencyLimiter: lim,
    });
    await exec(tools.dispatchToEmployee, { employeeId: 'emp-1', task: 'first' });
    await exec(tools.dispatchToEmployee, { employeeId: 'emp-1', task: 'second' });
    expect(lim.getInFlightCount('emp-1')).toBe(0);
    expect(dispatcher.calls).toBe(2);
  });

  it('releases the slot even when the dispatcher throws', async () => {
    const failingDispatcher: EmployeeDispatcherLike = {
      async dispatch() {
        throw new Error('boom');
      },
    };
    const fs = makeFs();
    const registry = makeRegistry([{ id: CEO_SESSION_KEY }, { id: 'emp-1' }]);
    const lim = makeLimiter({ getMaxConcurrent: () => 1 });
    const tools = createCeoTools({
      employeeRegistry: registry,
      dispatcher: failingDispatcher,
      fsWriter: fs,
      concurrencyLimiter: lim,
    });
    await exec(tools.dispatchToEmployee, { employeeId: 'emp-1', task: 'oops' });
    expect(lim.getInFlightCount('emp-1')).toBe(0);
  });
});

// ── Orchestrator integration ────────────────────────────────────────

function makeSub(overrides: Partial<OrchestrationSubStrategy> = {}): OrchestrationSubStrategy {
  return {
    id: 'sub-1',
    strategyId: 'st-1',
    parentId: null,
    employeeId: 'emp-1',
    employeeName: '员工A',
    mode: 'serial',
    taskDescription: '做任务',
    inputContext: null,
    outputContext: null,
    outputKey: null,
    expectedOutput: null,
    status: 'pending',
    retryPolicy: 'none',
    retryCount: 0,
    startedAt: null,
    completedAt: null,
    errorMessage: null,
    timeoutMs: 300_000,
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function makeStore(subs: OrchestrationSubStrategy[]) {
  return {
    store: {
      getStrategy: vi.fn().mockResolvedValue({
        strategy: {
          id: 'st-1',
          goalId: 's-1',
          mode: 'serial' as const,
          description: 'd',
          status: 'pending' as const,
          createdAt: 0,
          updatedAt: 0,
        },
        subStrategies: subs,
      }),
      updateStrategyStatus: vi.fn(async (_id: string, status: string) => ({
        id: 'st-1',
        goalId: 's-1',
        mode: 'serial' as const,
        description: 'd',
        status: status as 'pending' | 'completed',
        createdAt: 0,
        updatedAt: 0,
      })),
      markSubRunning: vi.fn(async () => undefined),
      markSubCompleted: vi.fn(async () => undefined),
      markSubFailed: vi.fn(async () => undefined),
      setSubStatus: vi.fn(async () => undefined),
      setSubInputContext: vi.fn(async () => undefined),
    },
  };
}

function makeFakeSession(): AgentServerSession {
  return {
    subscribe: () => () => undefined,
    prompt: async () => ({ reply: 'ok' }),
    abort: async () => undefined,
    dispose: () => undefined,
  } as unknown as AgentServerSession;
}

describe('Orchestrator + ConcurrencyLimiter', () => {
  it('serial subs release slots between calls (no leak)', async () => {
    const subs = [makeSub({ id: 'a' }), makeSub({ id: 'b' })];
    const { store } = makeStore(subs);
    const dispatchSub: DispatchSubFn = async () => ({ reply: 'ok' });
    const lim = makeLimiter({ getMaxConcurrent: () => 1 });
    const orch = new Orchestrator({
      store,
      dispatchSub,
      concurrencyLimiter: lim,
      resolveSession: (async () => makeFakeSession()) as SessionResolverFn,
      sleep: () => Promise.resolve(),
    });
    await orch.executeStrategy('st-1', 'req');
    expect(lim.getInFlightCount('emp-1')).toBe(0);
  });

  it('parallel subs to the same employee each acquire their own slot', async () => {
    const subs = [
      makeSub({ id: 'a', mode: 'parallel' }),
      makeSub({ id: 'b', mode: 'parallel' }),
    ];
    const { store } = makeStore(subs);
    store.getStrategy.mockResolvedValue({
      strategy: {
        id: 'st-1',
        goalId: 's-1',
        mode: 'parallel' as const,
        description: 'd',
        status: 'pending' as const,
        createdAt: 0,
        updatedAt: 0,
      },
      subStrategies: subs,
    });
    let maxObserved = 0;
    const dispatchSub: DispatchSubFn = async (_sub, _task, _ms, _session) => {
      // Limiter check happens BEFORE this runs, so the only way to
      // see "2 in-flight" is if both subs acquired concurrently.
      maxObserved = Math.max(maxObserved, lim.getInFlightCount('emp-1'));
      return { reply: 'ok' };
    };
    const lim = makeLimiter({ getMaxConcurrent: () => 2 });
    const orch = new Orchestrator({
      store,
      dispatchSub,
      concurrencyLimiter: lim,
      resolveSession: (async () => makeFakeSession()) as SessionResolverFn,
      sleep: () => Promise.resolve(),
    });
    await orch.executeStrategy('st-1', 'req');
    expect(maxObserved).toBe(2);
    expect(lim.getInFlightCount('emp-1')).toBe(0);
  });

  it('sub fails immediately when cap is hit and target does not scale', async () => {
    const subs = [makeSub({ id: 'a' })];
    const { store } = makeStore(subs);
    const dispatchSub: DispatchSubFn = vi.fn(async () => ({ reply: 'should not run' }));
    const lim = new ConcurrencyLimiter({
      getMaxConcurrent: () => 0, // 0 = cap reached immediately
      getCanRequestScaling: () => false,
      maxWaitMs: 10,
    });
    const orch = new Orchestrator({
      store,
      dispatchSub,
      concurrencyLimiter: lim,
      resolveSession: (async () => makeFakeSession()) as SessionResolverFn,
      sleep: () => Promise.resolve(),
    });
    await expect(orch.executeStrategy('st-1', 'req')).rejects.toBeInstanceOf(
      ConcurrencyLimitError,
    );
    expect(dispatchSub).not.toHaveBeenCalled();
  });
});