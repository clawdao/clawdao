/**
 * plan 076 W4 —— **cron 持久化**与**排期计算收敛**的守卫。
 *
 * ⭐ 背景：sidecar 的 cron 之前是**纯进程内存 Map** ⇒ gateway 一重启，
 * **所有定时任务静默消失**（用户以为任务还在，其实永远不会触发）
 * ⇒ 浏览器形态比桌面形态**更差**（桌面形态 Rust 侧有 `scheduled_tasks` 表兜底）。
 *
 * ⭐ 另一件事：`cron-service.ts` 原本有**自己的一份**排期计算（croner），
 * 而 `commands/scheduled-task-trigger.ts` 里还有**另一份**（Rust
 * `calculate_next_run` 的逐字镜像，已用跨实现差分验证过）⇒ 两套语义不同：
 *
 * | | cron-service 的旧实现 | Rust 对齐的那套 |
 * |---|---|---|
 * | `once` 且时间已过 | **照排**（⇒ 立刻误触发） | **不排**（null） |
 * | `cron` 时区 | **进程时区**（容器里 = UTC） | **本地时区**（生产语义） |
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import {
  registerCronJob,
  listCronJobs,
  unregisterCronJob,
  rehydrateCronJobsFromDb,
  __resetCronServiceForTests,
} from '../cron-service';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let tmpRoot = '';

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'clawdao-cron-'));
  process.env.CLAWDAO_APP_DATA_DIR = tmpRoot;
  _resetMainDbForTests();
  __resetCronServiceForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  __resetCronServiceForTests();
  rmSync(tmpRoot, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

/** 直接往 `scheduled_tasks` 插一行（模拟「前端建了任务、DB 里有」）。 */
function insertTask(opts: {
  id: string;
  triggerType: string;
  triggerConfig: Record<string, unknown>;
  enabled?: number;
  status?: string;
}): void {
  const now = new Date().toISOString();
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO scheduled_tasks
         (id, org_id, name, content, trigger_type, trigger_config, assignee_id,
          priority, enabled, status, run_count, fail_count, created_at, updated_at)
       VALUES (?, 'org-1', ?, ?, ?, ?, NULL, 'normal', ?, ?, 0, 0, ?, ?)`,
    )
    .run(
      opts.id,
      opts.id,
      opts.id,
      opts.triggerType,
      JSON.stringify(opts.triggerConfig),
      opts.enabled ?? 1,
      opts.status ?? 'pending',
      now,
      now,
    );
}

describe('cron 持久化 —— 从 DB 恢复', () => {
  test('⭐ 重启后定时任务**不丢**（interval 型能被恢复）', () => {
    insertTask({
      id: 'task-a',
      triggerType: 'interval',
      triggerConfig: { intervalSeconds: 3600 },
    });
    // 模拟「重启」：内存表是空的，只有 DB 里有
    expect(listCronJobs()).toHaveLength(0);
    const n = rehydrateCronJobsFromDb();
    expect(n).toBe(1);
    const jobs = listCronJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].taskId).toBe('task-a');
    expect(jobs[0].triggerType).toBe('interval');
  });

  test('⭐ cron 表达式型也能恢复', () => {
    insertTask({
      id: 'task-b',
      triggerType: 'cron',
      triggerConfig: { cronExpression: '0 9 * * *' },
    });
    expect(rehydrateCronJobsFromDb()).toBe(1);
    expect(listCronJobs()[0].triggerType).toBe('cron');
  });

  test('⭐ **禁用的**任务不恢复', () => {
    insertTask({
      id: 'task-off',
      triggerType: 'interval',
      triggerConfig: { intervalSeconds: 60 },
      enabled: 0,
    });
    expect(rehydrateCronJobsFromDb()).toBe(0);
    expect(listCronJobs()).toHaveLength(0);
  });

  test('⭐ **已完成**的任务不恢复（不该再触发）', () => {
    for (const status of ['completed', 'failed', 'cancelled']) {
      insertTask({
        id: `task-${status}`,
        triggerType: 'interval',
        triggerConfig: { intervalSeconds: 60 },
        status,
      });
    }
    expect(rehydrateCronJobsFromDb()).toBe(0);
    expect(listCronJobs()).toHaveLength(0);
  });

  test('⭐ **已过期**的 once 型不恢复（否则会被立刻误触发）', () => {
    insertTask({
      id: 'task-past',
      triggerType: 'once',
      triggerConfig: { onceAt: '2020-01-01 00:00:00' },
    });
    expect(rehydrateCronJobsFromDb()).toBe(0);
    expect(listCronJobs()).toHaveLength(0);
  });

  test('⭐ **未到期**的 once 型要恢复', () => {
    const future = new Date(Date.now() + 3600_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const local = `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(
      future.getDate(),
    )} ${pad(future.getHours())}:${pad(future.getMinutes())}:${pad(future.getSeconds())}`;
    insertTask({
      id: 'task-future',
      triggerType: 'once',
      triggerConfig: { onceAt: local },
    });
    expect(rehydrateCronJobsFromDb()).toBe(1);
    expect(listCronJobs()[0].triggerType).toBe('once');
  });

  test('DB 没有任务 ⇒ 恢复 0 条（不报错）', () => {
    expect(rehydrateCronJobsFromDb()).toBe(0);
  });
});

describe('排期计算 —— 只用一套（Rust 对齐版）', () => {
  test('⭐ once 型**已过期** ⇒ 注册被拒（不排期 ⇒ 不会误触发）', () => {
    const r = registerCronJob({
      taskId: 'past',
      name: '过期的一次性任务',
      content: 'x',
      triggerType: 'once',
      triggerConfig: { onceAt: '2020-01-01 00:00:00' },
      registeredAt: new Date().toISOString(),
    });
    expect(r).toBeNull();
    expect(listCronJobs()).toHaveLength(0);
  });

  test('⭐ once 型**未到期** ⇒ 正常排期', () => {
    const future = new Date(Date.now() + 3600_000);
    const r = registerCronJob({
      taskId: 'future',
      name: '未来的一次性任务',
      content: 'x',
      triggerType: 'once',
      triggerConfig: { onceAt: future.toISOString() },
      registeredAt: new Date().toISOString(),
    });
    expect(r).not.toBeNull();
    expect(r!.nextRunAt).toBeGreaterThan(Date.now());
  });

  test('⭐ cron 表达式非法 ⇒ 注册被拒（不抛错）', () => {
    const r = registerCronJob({
      taskId: 'bad',
      name: '坏表达式',
      content: 'x',
      triggerType: 'cron',
      triggerConfig: { cronExpression: '不是 cron' },
      registeredAt: new Date().toISOString(),
    });
    expect(r).toBeNull();
  });

  test('unregister 能移除任务', () => {
    registerCronJob({
      taskId: 'u1',
      name: 'u',
      content: 'x',
      triggerType: 'interval',
      triggerConfig: { intervalSeconds: 60 },
      registeredAt: new Date().toISOString(),
    });
    expect(listCronJobs()).toHaveLength(1);
    expect(unregisterCronJob('u1')).toBe(true);
    expect(listCronJobs()).toHaveLength(0);
  });
});
