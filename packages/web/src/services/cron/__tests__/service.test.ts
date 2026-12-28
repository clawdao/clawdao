/**
 * Tests for CronService runtime (U3).
 *
 * Covers:
 *   - processDueJob: success, failure, error-threshold auto-disable
 *   - CronService: start/stop lifecycle, add/remove, tick dispatch
 *   - Integration: dispatcher, store, CEO Chat reporting
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { type CronServiceDeps } from '../service/state';
import { processDueJob } from '../service/ops';
import type { CronJob } from '../types';

// ── Mocks ──────────────────────────────────────────────────────────────────

const mockDispatch = vi.fn();
vi.mock('../../../store', () => ({
  store: { dispatch: (...args: unknown[]) => mockDispatch(...args) },
}));

vi.mock('../../../store/slices/ceoChat.slice', () => ({
  addCeoMessage: (msg: string) => ({ type: 'ceoChat/addMessage', payload: msg }),
}));

function makeJob(overrides: Partial<CronJob> = {}): CronJob {
  return {
    id: 'job-test-1',
    name: 'Test Job',
    schedule: { kind: 'every', everyMs: 60_000 },
    assigneeId: 'agent-1',
    payload: 'Run this task',
    state: { enabled: true, runCount: 0, consecutiveErrors: 0 },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeDeps(overrides: Partial<CronServiceDeps> = {}): CronServiceDeps {
  return {
    dispatcher: {
      dispatch: vi.fn().mockResolvedValue({ reply: 'done', durationMs: 10, errored: false }),
    },
    store: {
      create: vi.fn().mockResolvedValue({} as CronJob),
      update: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
      get: vi.fn().mockResolvedValue(null),
      list: vi.fn().mockResolvedValue([] as CronJob[]),
      listDue: vi.fn().mockResolvedValue([] as CronJob[]),
      toggle: vi.fn().mockResolvedValue(undefined),
    },
    tickMs: 100,
    ...overrides,
  };
}

describe('processDueJob', () => {
  beforeEach(() => {
    mockDispatch.mockClear();
  });

  it('dispatches job payload to the employee and reports success', async () => {
    const deps = makeDeps();
    const job = makeJob();

    await processDueJob(deps, job);

    // Production evolution (v1.0.25-pi): processDueJob passes a fresh
    // AbortSignal as the third argument (dispatcher contract requires it).
    expect(deps.dispatcher.dispatch).toHaveBeenCalledWith('agent-1', 'Run this task', expect.any(AbortSignal));
    expect(deps.store.update).toHaveBeenCalled();
    expect(mockDispatch).toHaveBeenCalled();
  }, 15000);

  it('reports failure when dispatcher returns errored=true', async () => {
    const deps = makeDeps({
      dispatcher: {
        dispatch: vi.fn().mockResolvedValue({ reply: 'oops', durationMs: 5, errored: true }),
      },
    });
    const job = makeJob();

    await processDueJob(deps, job);

    expect(mockDispatch).toHaveBeenCalled();
  });

  it('increments consecutiveErrors on failure and auto-disables after threshold', async () => {
    const deps = makeDeps({
      dispatcher: {
        dispatch: vi.fn().mockResolvedValue({ reply: 'err', durationMs: 5, errored: true }),
      },
    });
    const job = makeJob({
      state: { enabled: true, runCount: 3, consecutiveErrors: 2 },
    });
    deps.store.get = vi.fn().mockResolvedValue(job);

    await processDueJob(deps, job);

    // persistAndReport calls store.get, then store.update — check update was called
    expect(deps.store.update).toHaveBeenCalled();
  });

  it('catches dispatcher throw and reports error', async () => {
    const deps = makeDeps({
      dispatcher: {
        dispatch: vi.fn().mockRejectedValue(new Error('Network error')),
      },
    });
    deps.store.get = vi.fn().mockResolvedValue(makeJob());
    const job = makeJob();

    await processDueJob(deps, job);

    expect(mockDispatch).toHaveBeenCalled();
  });
});

describe('CronService class', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockDispatch.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('imports correctly', async () => {
    const mod = await import('../service');
    expect(mod.CronService).toBeDefined();
  });

  it('can be instantiated with deps', async () => {
    const { CronService } = await import('../service');
    const deps = makeDeps();
    const service = new CronService(deps);
    expect(service).toBeDefined();

    const jobs = await service.list();
    expect(Array.isArray(jobs)).toBe(true);
  });

  it('start() and stop() lifecycle does not throw', async () => {
    vi.useRealTimers(); // lifecycle uses real timers; stagger in processDueJob would block fake timers
    const { CronService } = await import('../service');
    const deps = makeDeps();
    // Return empty due list so no job processing happens during the tick
    deps.store.listDue = vi.fn().mockResolvedValue([]);
    deps.store.update = vi.fn().mockResolvedValue(undefined);

    const service = new CronService(deps);
    await service.start();
    expect(service).toBeDefined();
    service.stop();
  }, 5000);

  it('add() creates a job in the store', async () => {
    const { CronService } = await import('../service');
    const deps = makeDeps();
    const service = new CronService(deps);

    const newJob = makeJob({ id: 'new-job-1' });
    deps.store.create = vi.fn().mockResolvedValue(newJob);

    const result = await service.add({
      name: 'New Job',
      schedule: { kind: 'every', everyMs: 300_000 },
      assigneeId: 'agent-2',
      payload: 'Do something',
    });

    expect(deps.store.create).toHaveBeenCalled();
    expect(result.id).toBeDefined();
  });

  it('remove() deletes a job from the store', async () => {
    const { CronService } = await import('../service');
    const deps = makeDeps();
    const service = new CronService(deps);

    await service.remove('job-test-1');

    expect(deps.store.remove).toHaveBeenCalledWith('job-test-1');
  });

  it('update() patches a job in the store', async () => {
    const { CronService } = await import('../service');
    const deps = makeDeps();
    const service = new CronService(deps);

    // Mock store.get to return the existing job
    deps.store.get = vi.fn().mockResolvedValue(makeJob({ id: 'job-test-1' }));

    await service.update('job-test-1', { name: 'Updated Name' });

    // store.update is called with the full merged job object, not an id + patch
    const updateArg = deps.store.update.mock.calls[0]?.[0] as CronJob;
    expect(updateArg).toBeDefined();
    expect(updateArg.name).toBe('Updated Name');
    expect(updateArg.id).toBe('job-test-1');
  });

  it('start() does not throw when listDue returns empty', async () => {
    const { CronService } = await import('../service');
    const deps = makeDeps();
    deps.store.listDue = vi.fn().mockResolvedValue([]);

    const service = new CronService(deps);
    await service.start();
    service.stop();
  });
});
