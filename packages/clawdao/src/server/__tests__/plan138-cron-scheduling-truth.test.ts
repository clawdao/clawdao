/**
 * plan 138 —— **定时任务排期的真源收敛**（`next_run` 归 DB）+ **触发即推进**。
 *
 * ⭐⭐ 真机事故（2026-11-21 · 打包版 ClawDao）：
 *
 * - `每日科技图文简报`（cron `0 6 * * *`）计划 06:00 跑，
 *   **实际 12:14 才开始**（晚了 6 小时 14 分）；
 * - 任务中心却显示「运行中 · 下次 11/21 06:00」⇒ 用户读成
 *   「从 06:00 跑到现在还没结束」。
 *
 * ⇒ 拆开看是**两个独立缺陷**：
 *
 * ① **排期有两个真源**（DB 的 `next_run` vs 调度器内存里的 `nextRunAt`）
 *    ⇒ 「立即执行」按钮（只改 DB）**点了没反应**；
 *    ⇒ sidecar 重启会用重算的排期**覆盖**已排好的时刻 ⇒ 吞掉整个排期窗口。
 * ② **`next_run` 在「跑完」才推进** ⇒ 运行期间 DB 里躺着一个**过期值**
 *    ⇒ 界面把它显示成「下次」⇒ 误导。
 *
 * ⇒ 本文件把这两条钉成可回归的判据。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import {
  registerCronJob,
  listCronJobs,
  rehydrateCronJobsFromDb,
  consumePending,
  __pollDueJobsForTests,
  __resetCronServiceForTests,
} from '../cron-service';
import { scheduledTaskRecordExecution } from '../commands/scheduled-task';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let tmpRoot = '';

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'clawdao-plan138-'));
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

/** 往 `scheduled_tasks` 插一行（模拟前端建了任务）。 */
function insertTask(opts: {
  id: string;
  triggerType?: string;
  triggerConfig?: Record<string, unknown>;
  nextRun?: string | null;
  enabled?: number;
  status?: string;
}): void {
  const now = new Date().toISOString();
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO scheduled_tasks
         (id, org_id, name, content, trigger_type, trigger_config, assignee_id,
          priority, enabled, status, run_count, fail_count, created_at, updated_at, next_run)
       VALUES (?, 'org-1', ?, ?, ?, ?, NULL, 'normal', ?, ?, 0, 0, ?, ?, ?)`,
    )
    .run(
      opts.id,
      opts.id,
      opts.id,
      opts.triggerType ?? 'cron',
      JSON.stringify(opts.triggerConfig ?? { cronExpression: '0 6 * * *' }),
      opts.enabled ?? 1,
      opts.status ?? 'active',
      now,
      now,
      opts.nextRun ?? null,
    );
}

/** 读 DB 里的 next_run。 */
function readNextRun(id: string): string | null {
  const row = getMainDb()
    .prepare('SELECT next_run FROM scheduled_tasks WHERE id = ?')
    .get(id) as { next_run: string | null } | undefined;
  return row?.next_run ?? null;
}

const REGISTRATION = {
  taskId: 'task-a',
  name: '每日科技图文简报',
  content: 'do it',
  triggerType: 'cron' as const,
  triggerConfig: { cronExpression: '0 6 * * *' },
  registeredAt: new Date().toISOString(),
};

describe('plan 138 · 排期真源 = DB 的 next_run', () => {
  test('⭐ ① 注册时**沿用 DB 的 next_run**，不重算', () => {
    // 已排好、但还没到点（明天 06:00）
    const tomorrow = new Date(Date.now() + 24 * 3600_000).toISOString();
    insertTask({ id: 'task-a', nextRun: tomorrow });

    registerCronJob(REGISTRATION);

    const jobs = listCronJobs();
    expect(jobs.length).toBe(1);
    expect(jobs[0].nextRunAt).toBe(tomorrow);
  });

  test('⭐ ② 重启（rehydrate）**不吞掉已排好的排期窗口**', () => {
    const tomorrow = new Date(Date.now() + 24 * 3600_000).toISOString();
    insertTask({ id: 'task-a', nextRun: tomorrow });

    const restored = rehydrateCronJobsFromDb();
    expect(restored).toBe(1);

    const jobs = listCronJobs();
    expect(jobs[0].nextRunAt).toBe(tomorrow);
  });

  test('⭐ ③ DB 里没有 next_run ⇒ 回落到重算（老数据自愈）', () => {
    insertTask({ id: 'task-a', nextRun: null });

    registerCronJob(REGISTRATION);

    const jobs = listCronJobs();
    expect(jobs.length).toBe(1);
    // 重算出来的是一个**未来**时刻
    expect(new Date(jobs[0].nextRunAt).getTime()).toBeGreaterThan(Date.now());
  });
});

describe('plan 138 · 触发即推进 next_run', () => {
  test('⭐ ④ 到点触发 ⇒ DB 的 next_run **立刻**推进到下一次（不是等跑完）', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    insertTask({ id: 'task-a', nextRun: past });

    registerCronJob(REGISTRATION);
    await __pollDueJobsForTests();

    // 事件确实发出去了
    const { events } = consumePending();
    expect(events.length).toBe(1);
    expect(events[0].taskId).toBe('task-a');

    // ⭐ 关键判据：DB 的 next_run 已经推进成**未来**（不再是那个过期值）
    const next = readNextRun('task-a');
    expect(next).not.toBeNull();
    expect(new Date(next as string).getTime()).toBeGreaterThan(Date.now());
  });

  test('⭐ ⑤ 「立即执行」：DB 的 next_run 被改成过去 ⇒ 下一轮就被捡起', async () => {
    // 先按正常排期注册（未来）
    const future = new Date(Date.now() + 24 * 3600_000).toISOString();
    insertTask({ id: 'task-a', nextRun: future });
    registerCronJob(REGISTRATION);

    // 不该触发
    await __pollDueJobsForTests();
    expect(consumePending().events.length).toBe(0);

    // ⭐ 「立即执行」= 把 DB 的 next_run 改成现在（`scheduled_task_trigger` 的行为）
    const now = new Date().toISOString();
    getMainDb()
      .prepare('UPDATE scheduled_tasks SET next_run = ? WHERE id = ?')
      .run(now, 'task-a');

    // 下一轮轮询必须把它捡起来（旧实现：内存排期不变 ⇒ 点了没反应）
    await __pollDueJobsForTests();
    expect(consumePending().events.length).toBe(1);
  });

  test('⭐ ⑥ 记执行结果时**不覆盖**已推进的 next_run（幂等）', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    insertTask({ id: 'task-a', nextRun: past });

    registerCronJob(REGISTRATION);
    await __pollDueJobsForTests();
    consumePending();

    const advanced = readNextRun('task-a');
    expect(advanced).not.toBeNull();

    // 模拟前端回报执行结果
    scheduledTaskRecordExecution({
      taskId: 'task-a',
      execId: 'exec-1',
      status: 'completed',
      result: 'ok',
    });

    // ⭐ 排期不该被二次重算改掉
    expect(readNextRun('task-a')).toBe(advanced);
  });
});
