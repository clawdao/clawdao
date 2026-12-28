/**
 * Tests for CronService ops — adaptive + llm-trigger execution paths.
 *
 * v1.0.10 — 数字员工主动任务。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 */
import { describe, it, expect, vi } from 'vitest';
import { processDueJob } from '../service/ops';
import type { CronJob, CronScheduleLlmTrigger, CronScheduleAdaptive } from '../types';
import type { CronServiceDeps } from '../service/state';

vi.mock('../../../store', () => ({
  store: {
    dispatch: vi.fn(),
    getState: vi.fn(() => ({ employee: { items: [{ id: 'emp-1' }] } })),
  },
}));

function makeDeps(overrides: Partial<CronServiceDeps> = {}): CronServiceDeps {
  return {
    store: {
      list: vi.fn(async () => []),
      listDue: vi.fn(async () => []),
      get: vi.fn(async () => null),
      create: vi.fn(async (j) => j as CronJob),
      update: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
    },
    dispatcher: {
      dispatch: vi.fn(async () => ({ errored: false, reply: 'ok' })),
    },
    ...overrides,
  };
}

function makeLlmTriggerJob(threshold = 0.5): CronJob {
  const schedule: CronScheduleLlmTrigger = {
    kind: 'llm-trigger',
    promptTemplate: 'check health',
    threshold,
    cooldownMs: 60_000,
    maxIntervalMs: 600_000,
    initialIntervalMs: 30_000,
  };
  return {
    id: 'job-1',
    name: 'health-check',
    schedule,
    assigneeId: 'emp-1',
    payload: 'ping',
    state: { consecutiveErrors: 0, runCount: 0 },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function makeAdaptiveJob(): CronJob {
  const schedule: CronScheduleAdaptive = {
    kind: 'adaptive',
    baseIntervalMs: 10_000,
    minIntervalMs: 2_000,
    maxIntervalMs: 60_000,
  };
  return {
    id: 'job-2',
    name: 'high-freq-poll',
    schedule,
    assigneeId: 'emp-1',
    payload: 'fetch',
    state: { consecutiveErrors: 0, runCount: 0 },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

describe('processDueJob — adaptive', () => {
  it('persists currentIntervalMs + averageDurationMs in state', async () => {
    const deps = makeDeps();
    const job = makeAdaptiveJob();
    await processDueJob(deps, job);
    expect(deps.store.update).toHaveBeenCalled();
    const updated = vi.mocked(deps.store.update).mock.calls[0][0] as CronJob;
    expect(updated.state.currentIntervalMs).toBeDefined();
    expect(updated.state.averageDurationMs).toBeDefined();
    expect(updated.state.currentIntervalMs).toBeGreaterThanOrEqual(2_000);
    expect(updated.state.currentIntervalMs).toBeLessThanOrEqual(60_000);
  });

  it('increases interval when previous run was slow', async () => {
    const deps = makeDeps();
    const job = makeAdaptiveJob();
    job.state.currentIntervalMs = 5_000;
    job.state.averageDurationMs = 8_000;
    await processDueJob(deps, job);
    const updated = vi.mocked(deps.store.update).mock.calls[0][0] as CronJob;
    expect(updated.state.currentIntervalMs).toBeGreaterThan(5_000);
  });

  it('clamps interval to maxIntervalMs', async () => {
    const deps = makeDeps();
    const job = makeAdaptiveJob();
    job.state.currentIntervalMs = 50_000;
    job.state.averageDurationMs = 100_000;
    await processDueJob(deps, job);
    const updated = vi.mocked(deps.store.update).mock.calls[0][0] as CronJob;
    expect(updated.state.currentIntervalMs).toBeLessThanOrEqual(60_000);
  });
});

describe('processDueJob — llm-trigger', () => {
  it('skips run when threshold is 0 (no chance to score below 0)', async () => {
    const deps = makeDeps();
    const job = makeLlmTriggerJob(0); // impossible to score below 0 → always skip
    await processDueJob(deps, job);
    const updated = vi.mocked(deps.store.update).mock.calls[0][0] as CronJob;
    expect(updated.state.lastRunStatus).toBe('skipped');
    expect(deps.dispatcher.dispatch).not.toHaveBeenCalled();
  });

  it('runs the dispatcher when threshold is 1 (any score will trigger)', async () => {
    const deps = makeDeps();
    const job = makeLlmTriggerJob(1);
    await processDueJob(deps, job);
    // Production evolution (v1.0.25-pi): processDueJob passes a fresh
    // AbortSignal as the third argument (dispatcher contract requires it).
    expect(deps.dispatcher.dispatch).toHaveBeenCalledWith('emp-1', 'ping', expect.any(AbortSignal));
  });

  it('persists lastScore and lastReasoning for skipped runs', async () => {
    const deps = makeDeps();
    const job = makeLlmTriggerJob(0);
    await processDueJob(deps, job);
    const updated = vi.mocked(deps.store.update).mock.calls[0][0] as CronJob;
    expect(updated.state.lastScore).toBeDefined();
    expect(updated.state.lastReasoning).toBeDefined();
  });
});
