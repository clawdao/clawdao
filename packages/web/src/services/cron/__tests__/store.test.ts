/**
 * Tests for tauriCronStore (U2).
 *
 * The Tauri `invoke` function is fully mocked so no Rust backend is needed.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Mock } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';
import { tauriCronStore } from '../store';
import type { CronJob, CronSchedule } from '../types';

const mockInvoke = invoke as Mock;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-001',
    orgId: '__cron__',
    name: 'Test Job',
    content: 'echo hello',
    triggerType: 'cron',
    triggerConfig: { cronExpression: '*/5 * * * *' },
    assigneeId: 'user-1',
    priority: 'normal',
    channel: '#general',
    enabled: true,
    status: 'active',
    lastRun: null,
    nextRun: new Date(Date.now() + 300_000).toISOString(),
    runCount: 0,
    failCount: 0,
    createdAt: new Date(Date.now() - 86_400_000).toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------

describe('tauriCronStore.create', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it('creates a cron-type job via invoke', async () => {
    mockInvoke.mockResolvedValue(makeRow());
    const input: Omit<CronJob, 'id' | 'createdAt' | 'updatedAt' | 'state'> = {
      name: 'Test Job',
      schedule: { kind: 'cron', expr: '*/5 * * * *' },
      assigneeId: 'user-1',
      payload: 'echo hello',
      delivery: { mode: 'announce', channel: '#general' },
    };
    const job = await tauriCronStore.create(input);
    expect(job.id).toBe('job-001');
    expect(job.name).toBe('Test Job');
    expect(mockInvoke).toHaveBeenCalledWith('scheduled_task_create', expect.any(Object));
  });

  it('creates an "at" job', async () => {
    const future = new Date(Date.now() + 3600_000).toISOString();
    mockInvoke.mockResolvedValue(makeRow({ triggerType: 'once', triggerConfig: { onceAt: future } }));
    const input: Omit<CronJob, 'id' | 'createdAt' | 'updatedAt' | 'state'> = {
      name: 'Once Job',
      schedule: { kind: 'at', at: future },
      assigneeId: 'user-1',
      payload: 'do something',
    };
    const job = await tauriCronStore.create(input);
    expect(job.schedule.kind).toBe('at');
    expect((job.schedule as CronSchedule & { kind: 'at' }).at).toBe(future);
  });

  it('creates an "every" interval job', async () => {
    mockInvoke.mockResolvedValue(makeRow({ triggerType: 'interval', triggerConfig: { intervalSeconds: 300 } }));
    const input: Omit<CronJob, 'id' | 'createdAt' | 'updatedAt' | 'state'> = {
      name: 'Interval Job',
      schedule: { kind: 'every', everyMs: 300_000 },
      assigneeId: 'user-1',
      payload: 'poll',
    };
    const job = await tauriCronStore.create(input);
    expect(job.schedule.kind).toBe('every');
    expect((job.schedule as CronSchedule & { kind: 'every' }).everyMs).toBe(300_000);
  });
});

// ---------------------------------------------------------------------------
// update
// ---------------------------------------------------------------------------

describe('tauriCronStore.update', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it('updates a job via invoke', async () => {
    const row = makeRow({ name: 'Updated Job' });
    mockInvoke.mockResolvedValue(row);
    const job: CronJob = {
      id: 'job-001',
      name: 'Updated Job',
      schedule: { kind: 'cron', expr: '*/10 * * * *' },
      assigneeId: 'user-1',
      payload: 'echo updated',
      state: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const updated = await tauriCronStore.update(job);
    expect(updated.name).toBe('Updated Job');
    expect(mockInvoke).toHaveBeenCalledWith('scheduled_task_update', expect.any(Object));
  });
});

// ---------------------------------------------------------------------------
// remove
// ---------------------------------------------------------------------------

describe('tauriCronStore.remove', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it('deletes a job via invoke', async () => {
    mockInvoke.mockResolvedValue(undefined);
    await tauriCronStore.remove('job-001');
    expect(mockInvoke).toHaveBeenCalledWith('scheduled_task_delete', { id: 'job-001' });
  });
});

// ---------------------------------------------------------------------------
// get
// ---------------------------------------------------------------------------

describe('tauriCronStore.get', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it('returns the job when found', async () => {
    mockInvoke.mockResolvedValue([makeRow({ id: 'job-001' }), makeRow({ id: 'job-002' })]);
    const job = await tauriCronStore.get('job-002');
    expect(job).not.toBeNull();
    expect(job!.id).toBe('job-002');
  });

  it('returns null when not found', async () => {
    mockInvoke.mockResolvedValue([makeRow({ id: 'job-001' })]);
    const job = await tauriCronStore.get('job-999');
    expect(job).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------

describe('tauriCronStore.list', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it('lists jobs for a given org', async () => {
    mockInvoke.mockResolvedValue([makeRow({ id: 'a' }), makeRow({ id: 'b' })]);
    const jobs = await tauriCronStore.list('__cron__');
    expect(jobs).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// listDue
// ---------------------------------------------------------------------------

describe('tauriCronStore.listDue', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it('returns only enabled jobs with nextRun <= now', async () => {
    const nowMs = Date.now();
    const pastIso = new Date(nowMs - 10_000).toISOString();
    const futureIso = new Date(nowMs + 10_000).toISOString();
    mockInvoke.mockResolvedValue([
      makeRow({ id: 'due-1', enabled: true, nextRun: pastIso }),       // due
      makeRow({ id: 'due-2', enabled: true, nextRun: futureIso }),      // not due
      makeRow({ id: 'disabled', enabled: false, nextRun: pastIso }),    // disabled
    ]);
    const due = await tauriCronStore.listDue(nowMs);
    expect(due).toHaveLength(1);
    expect(due[0].id).toBe('due-1');
  });
});

// ---------------------------------------------------------------------------
// toggle
// ---------------------------------------------------------------------------

describe('tauriCronStore.toggle', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it('enables a job', async () => {
    mockInvoke.mockResolvedValue(makeRow({ id: 'job-001', enabled: true }));
    const job = await tauriCronStore.toggle('job-001', true);
    expect(job.state.enabled).toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith('scheduled_task_toggle', { id: 'job-001', enabled: true });
  });

  it('disables a job', async () => {
    mockInvoke.mockResolvedValue(makeRow({ id: 'job-001', enabled: false }));
    const job = await tauriCronStore.toggle('job-001', false);
    expect(job.state.enabled).toBe(false);
  });
});
