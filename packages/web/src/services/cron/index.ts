/**
 * CronService — barrel export (U2).
 *
 * Usage:
 * ```ts
 * import { tauriCronStore, computeNextRunAtMs, deterministicStagger } from '~/services/cron';
 * ```
 */

export type {
  CronScheduleKind,
  CronScheduleAt,
  CronScheduleEvery,
  CronScheduleCron,
  CronSchedule,
  CronRunStatus,
  CronJobState,
  CronDelivery,
  CronFailureAlert,
  CronJob,
} from './types';

export { computeNextRunAtMs, computePreviousRunAtMs } from './schedule';
export type { CronStore } from './store';
export { tauriCronStore } from './store';
export { deterministicStagger } from './stagger';
