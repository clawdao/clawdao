/**
 * `features/task-center/__tests__/taskBadgeCount.test.ts`
 * —— 左栏「任务」角标口径（2026-12-11 真机 bug）
 *
 * ── 现象 ─────────────────────────────────────────────────────────────
 * 任务中心顶部写着「运行中 1」（一条**托管承接单**正在跑），
 * 但左侧轨道「任务」Tab 上**没有角标**。
 *
 * ── 旧口径（错的）──────────────────────────────────────────────────
 * `App.tsx` 里直接数 `state.taskQueue.items` 里 `running` / `queued` 的条数：
 *   ① **漏掉托管承接单**（它的真源是 sidecar 的 `managed_issue_list`，不在 taskQueue）；
 *   ② 把 `queued` 也算进「在执行」（与「运行中」统计卡对不上）。
 *
 * ── 新口径（本测试钉住的）───────────────────────────────────────────
 * 角标 = `countRunningTasks(mergeUnifiedTasks(...))` —— 与任务中心「运行中」统计卡
 * **同源同口径**（canonical `running`）：三层（定义层 / 运行时队列 / 托管承接单）都算，
 * 队列项覆盖定时定义时**不重复计数**，**不含派工**（派工是会话里的临时子回合）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import { computeTaskStats, countRunningTasks } from '../taskStats';
import { mergeUnifiedTasks, type ManagedIssueInput } from '../unifiedTask';
import type { ScheduledTask } from '../taskCenter.thunks';
import type { TaskItem } from '../../../store/slices/taskQueue.slice';

function makeScheduled(overrides: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: 'st-1',
    orgId: 'org-1',
    name: '每日巡检',
    content: '检查服务状态',
    triggerType: 'cron',
    triggerConfig: { cronExpression: '0 9 * * *' },
    priority: 'normal',
    enabled: true,
    status: 'active',
    nextRun: '2026-12-12T01:00:00.000Z',
    runCount: 0,
    failCount: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeQueueItem(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id: 'q-1',
    content: '安装应用 X',
    assignerId: 'user',
    assigneeId: 'lisa',
    priority: 'normal',
    status: 'running',
    dependsOn: [],
    createdAt: '2026-12-11T00:00:00.000Z',
    executionLogs: [],
    ...overrides,
  };
}

function makeManaged(overrides: Partial<ManagedIssueInput> = {}): ManagedIssueInput {
  return {
    publicNo: 'CL-3',
    title: 'Windows 兼容性',
    remoteStatus: 'open',
    autoManage: { mgEnabled: true, mgMode: 'normal' },
    managed: { status: 'running', percent: 0 },
    assigneeName: 'Zuckerberg',
    ...overrides,
  };
}

function badgeOf(params: {
  scheduledTasks?: ScheduledTask[];
  queueItems?: TaskItem[];
  managedIssues?: ManagedIssueInput[];
}): number {
  return countRunningTasks(
    mergeUnifiedTasks({
      scheduledTasks: params.scheduledTasks ?? [],
      executions: {},
      queueItems: params.queueItems ?? [],
      managedIssues: params.managedIssues ?? [],
    }),
  );
}

describe('countRunningTasks —— 左栏「任务」角标口径', () => {
  it('⭐⭐ 验收：只有托管承接单在跑 ⇒ 角标 = 1（旧口径数 taskQueue ⇒ 0，角标不亮）', () => {
    expect(badgeOf({ managedIssues: [makeManaged()] })).toBe(1);
  });

  it('⭐⭐ 角标数 == 任务中心「运行中」统计卡（同一批数据、同一口径）', () => {
    const params = {
      scheduledTasks: [makeScheduled()],
      queueItems: [makeQueueItem(), makeQueueItem({ id: 'q-2', status: 'queued' })],
      managedIssues: [makeManaged(), makeManaged({ publicNo: 'CL-1', managed: { status: 'queued' } })],
    };
    const tasks = mergeUnifiedTasks({
      scheduledTasks: params.scheduledTasks,
      executions: {},
      queueItems: params.queueItems,
      managedIssues: params.managedIssues,
    });
    const stats = computeTaskStats(tasks, {}, new Date('2026-12-11T08:00:00.000Z'));
    expect(countRunningTasks(tasks)).toBe(stats.running);
    expect(stats.running).toBe(2);
  });

  it('⭐ 排队中 / 待触发 / 待验收 **不算**「在执行」', () => {
    expect(badgeOf({ queueItems: [makeQueueItem({ status: 'queued' })] })).toBe(0);
    expect(badgeOf({ scheduledTasks: [makeScheduled()] })).toBe(0);
    expect(
      badgeOf({ managedIssues: [makeManaged({ managed: { status: 'verifying' } })] }),
    ).toBe(0);
  });

  it('⭐ 队列项覆盖定时定义时**不重复计数**（两层各数一遍会变成 2）', () => {
    const count = badgeOf({
      scheduledTasks: [makeScheduled()],
      queueItems: [makeQueueItem({ scheduledTaskId: 'st-1', status: 'running' })],
    });
    expect(count).toBe(1);
  });

  it('已取消 / 失败 / 完成的托管承接单不算', () => {
    expect(badgeOf({ managedIssues: [makeManaged({ managed: { status: 'cancelled' } })] })).toBe(0);
    expect(badgeOf({ managedIssues: [makeManaged({ managed: { status: 'failed' } })] })).toBe(0);
    expect(badgeOf({ managedIssues: [makeManaged({ managed: { status: 'done' } })] })).toBe(0);
  });

  it('空输入 ⇒ 0（不抛）', () => {
    expect(badgeOf({})).toBe(0);
  });
});

describe('接线守卫 —— App.tsx 的「任务」角标', () => {
  const app = stripSourceComments(
    readFileSync(join(__dirname, '../../../App.tsx'), 'utf-8'),
  );

  it('⭐ 角标必须吃三层合并（`mergeUnifiedTasks` + `countRunningTasks` + 托管数据）', () => {
    expect(app).toContain('mergeUnifiedTasks');
    expect(app).toContain('countRunningTasks');
    expect(app).toContain('useManagedIssues');
  });

  it('⭐ 角标块仍只认 `runningTasksCount`，且**不含派工**（否则「角标有、列表空」）', () => {
    const start = app.indexOf("item.key === 'taskCenter'");
    expect(start, 'App.tsx 里找不到 taskCenter 角标').toBeGreaterThan(-1);
    const next = app.indexOf('item.key ===', start + 10);
    const block = app.slice(start, next > start ? next : start + 400);
    expect(block).toContain('runningTasksCount');
    expect(block).not.toContain('runningDispatchCount');
  });

  it('⭐ 不许退回「只数 taskQueue」的旧口径', () => {
    expect(app).not.toContain("state.taskQueue?.items?.filter");
  });
});
