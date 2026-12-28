/**
 * CronStore — persistence layer for CronJobs over Tauri invoke.
 *
 * Maps between the domain model (`CronJob` / `CronSchedule`) and the
 * SQLite-backed `scheduled_tasks` table accessed via Rust commands.
 *
 * The Rust commands are already wired in the codebase
 * (see `taskCenter.thunks.ts` and `taskQueue.slice.ts`):
 *   - scheduled_task_create
 *   - scheduled_task_list
 *   - scheduled_task_update
 *   - scheduled_task_delete
 *   - scheduled_task_toggle
 */

import { invoke } from '@/services/tauri';
import type {
  CronJob,
  CronSchedule,
  CronScheduleKind,
  CronJobState,
  CronDelivery,
  CronFailureAlert,
} from './types';

// ── DB schema mirror (from the Rust side) ────────────────────────────────────

interface TriggerConfig {
  intervalSeconds?: number;
  onceAt?: string;
  cronExpression?: string;
}

interface ScheduledTaskRow {
  id: string;
  orgId: string;
  name: string;
  content: string;
  triggerType: 'once' | 'interval' | 'cron';
  triggerConfig: TriggerConfig;
  assigneeId?: string;
  priority: 'low' | 'normal' | 'high';
  channel?: string;
  enabled: boolean;
  status: 'pending' | 'active' | 'completed' | 'failed' | 'cancelled';
  lastRun?: string;
  nextRun?: string;
  runCount: number;
  failCount: number;
  createdAt: string;
  updatedAt: string;
}

// ── Mappers ───────────────────────────────────────────────────────────────────

function triggerTypeFromScheduleKind(kind: CronScheduleKind): ScheduledTaskRow['triggerType'] {
  switch (kind) {
    case 'at':
      return 'once';
    case 'every':
      return 'interval';
    case 'cron':
      return 'cron';
  }
}

function scheduleKindFromTriggerType(tt: ScheduledTaskRow['triggerType']): CronScheduleKind {
  switch (tt) {
    case 'once':
      return 'at';
    case 'interval':
      return 'every';
    case 'cron':
      return 'cron';
  }
}

function toTriggerConfig(schedule: CronSchedule): TriggerConfig {
  switch (schedule.kind) {
    case 'at':
      return { onceAt: schedule.at };
    case 'every':
      return { intervalSeconds: Math.round(schedule.everyMs / 1000) };
    case 'cron':
      return { cronExpression: schedule.expr };
  }
}

function toCronSchedule(triggerType: ScheduledTaskRow['triggerType'], config: TriggerConfig): CronSchedule {
  switch (triggerType) {
    case 'once':
      return { kind: 'at', at: config.onceAt ?? new Date().toISOString() };
    case 'interval':
      return { kind: 'every', everyMs: (config.intervalSeconds ?? 300) * 1000 };
    case 'cron':
      return { kind: 'cron', expr: config.cronExpression ?? '* * * * *' };
  }
}

function rowToCronJob(row: ScheduledTaskRow): CronJob {
  const state: CronJobState = {
    lastRunAtMs: row.lastRun ? Date.parse(row.lastRun) : undefined,
    nextRunAtMs: row.nextRun ? Date.parse(row.nextRun) : undefined,
    runCount: row.runCount,
    consecutiveErrors: row.failCount,
    enabled: row.enabled,
  };

  let delivery: CronDelivery | undefined;
  if (row.channel) {
    delivery = { mode: 'announce', channel: row.channel };
  }

  return {
    id: row.id,
    name: row.name,
    schedule: toCronSchedule(row.triggerType, row.triggerConfig),
    assigneeId: row.assigneeId ?? '',
    payload: row.content,
    state,
    delivery,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toCreateInput(job: Omit<CronJob, 'id' | 'createdAt' | 'updatedAt' | 'state'>): Record<string, unknown> {
  const triggerConfig = toTriggerConfig(job.schedule);
  return {
    orgId: '__cron__', // CronService jobs live under a shared org namespace
    name: job.name,
    content: job.payload,
    triggerType: triggerTypeFromScheduleKind(job.schedule.kind),
    triggerConfig,
    assigneeId: job.assigneeId || undefined,
    priority: 'normal',
    channel: job.delivery?.channel,
  };
}

function toUpdateInput(job: CronJob): Record<string, unknown> {
  const triggerConfig = toTriggerConfig(job.schedule);
  return {
    id: job.id,
    name: job.name,
    content: job.payload,
    triggerType: triggerTypeFromScheduleKind(job.schedule.kind),
    triggerConfig,
    assigneeId: job.assigneeId || undefined,
    priority: 'normal',
    channel: job.delivery?.channel,
  };
}

// ── CronStore interface ──────────────────────────────────────────────────────

export interface CronStore {
  create(job: Omit<CronJob, 'id' | 'createdAt' | 'updatedAt' | 'state'>): Promise<CronJob>;
  update(job: CronJob): Promise<CronJob>;
  remove(id: string): Promise<void>;
  get(id: string): Promise<CronJob | null>;
  list(orgId?: string): Promise<CronJob[]>;
  /** Return jobs whose `nextRun` is <= now and that are enabled. */
  listDue(nowMs: number): Promise<CronJob[]>;
  toggle(id: string, enabled: boolean): Promise<CronJob>;
}

// ── Tauri-backed implementation ──────────────────────────────────────────────

export const tauriCronStore: CronStore = {
  async create(job) {
    const row = await invoke<ScheduledTaskRow>('scheduled_task_create', {
      input: toCreateInput(job),
    });
    return rowToCronJob(row);
  },

  async update(job) {
    const row = await invoke<ScheduledTaskRow>('scheduled_task_update', {
      input: toUpdateInput(job),
    });
    return rowToCronJob(row);
  },

  async remove(id) {
    await invoke('scheduled_task_delete', { id });
  },

  async get(id) {
    // scheduled_task_list supports filtering by org; we scan all and find by id.
    // If the Rust side adds a get-by-id command later this can be optimised.
    const rows = await invoke<ScheduledTaskRow[]>('scheduled_task_list', {
      orgId: null,
    });
    const row = rows.find((r) => r.id === id);
    return row ? rowToCronJob(row) : null;
  },

  async list(orgId) {
    const rows = await invoke<ScheduledTaskRow[]>('scheduled_task_list', {
      orgId: orgId ?? '__cron__',
    });
    return rows.map(rowToCronJob);
  },

  async listDue(nowMs) {
    const rows = await invoke<ScheduledTaskRow[]>('scheduled_task_list', {
      orgId: null,
    });
    const dueIso = new Date(nowMs).toISOString();
    return rows
      .filter((r) => r.enabled && r.nextRun && r.nextRun <= dueIso)
      .map(rowToCronJob);
  },

  async toggle(id, enabled) {
    const row = await invoke<ScheduledTaskRow>('scheduled_task_toggle', {
      id,
      enabled,
    });
    return rowToCronJob(row);
  },
};
