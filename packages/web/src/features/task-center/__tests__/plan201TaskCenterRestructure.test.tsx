/**
 * `features/task-center/__tests__/plan201TaskCenterRestructure.test.tsx` —— plan 201 守卫
 *
 * | ID | 断言 | 防的回归 |
 * |---|---|---|
 * | G-201-1 | 视图页签只有 3 个（列表 / 日历 / 统计），不存在「承接任务」页签 | 维度混用回归 |
 * | G-201-2 | 类别筛选 `managed` 只剩托管承接单；`all` 含三类 | 筛选/切面错误 |
 * | G-201-3 | 类别卡片计数 = `selectTaskStats` 的 `bySource`（单一口径，不现算） | React #185 / 口径分叉 |
 * | G-201-4 | 日历按类别着色 + 筛选后条数正确 | 日历回归 |
 * | G-201-5 | 列表行既有操作（重试/删除/立即执行/切换/历史/绑定）仍可用 | 重排误删能力 |
 *
 * @module features/task-center/__tests__
 */
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

const FIX = vi.hoisted(() => {
  const now = new Date();
  const dayKey = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + 15;
  const year = Math.floor(dayKey / 10000);
  const month = Math.floor((dayKey % 10000) / 100) - 1;
  const scheduledIso = new Date(year, month, 15, 10, 0, 0).toISOString();
  const managedIso = new Date(year, month, 15, 11, 0, 0).toISOString();
  const queueIso = new Date(year, month, 15, 12, 0, 0).toISOString();
  return {
    scheduledIso,
    managedIso,
    queueIso,
    scheduledTask: {
      id: 'st-1',
      orgId: 'org-1',
      name: '每日科技简报',
      content: '每日科技简报',
      triggerType: 'cron' as const,
      triggerConfig: { cronExpression: '0 6 * * *' },
      priority: 'normal' as const,
      enabled: true,
      status: 'active' as const,
      nextRun: scheduledIso,
      runCount: 2,
      failCount: 0,
      createdAt: scheduledIso,
      updatedAt: scheduledIso,
    },
    queueItem: {
      id: 'q-1',
      content: '安装应用 X',
      displayContent: '安装应用 X',
      assignerId: 'ceo',
      assigneeId: 'lisa',
      priority: 'normal' as const,
      status: 'running' as const,
      dependsOn: [] as string[],
      createdAt: queueIso,
      startedAt: queueIso,
      executionLogs: [],
      progress: 30,
    },
    managedItems: [
      {
        publicNo: 'CL-1',
        title: 'Windows 兼容性',
        remoteStatus: 'open',
        autoManage: { mgEnabled: true, mgMode: 'normal' as const, notBefore: managedIso },
        managed: { status: 'running' as const, percent: 10, startedAt: managedIso },
      },
    ],
  };
});

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string) =>
    cmd === 'scheduled_task_list_all' ? [FIX.scheduledTask] : [],
  ),
  isTauriMode: () => false,
}));

vi.mock('../useManagedIssues', () => ({
  useManagedIssues: () => ({
    items: FIX.managedItems,
    daemon: null,
    orchestrator: { maxParallel: 2, running: 1, queued: 0 },
    instanceId: null,
    available: true,
    unavailableReason: null,
    loading: false,
    refresh: () => {},
  }),
}));

import { TaskCenterPanel } from '../TaskCenterPanel';
import { invoke } from '../../../services/tauri';
import { CalendarView } from '../CalendarView';
import taskCenterReducer from '../taskCenter.slice';
import { computeTaskStats } from '../taskStats';
import { filterTasksByCategory, groupTasksBySource, TASK_CATEGORIES, TASK_SECTIONS } from '../taskCategory';
import { managedToUnified, type UnifiedTask } from '../unifiedTask';
import { dateKeyOf } from '../calendarModel';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

function makeStore() {
  return configureStore({
    reducer: {
      taskCenter: taskCenterReducer,
      taskQueue: (state = { items: [FIX.queueItem] }) => state,
    },
    preloadedState: {
      taskCenter: {
        tasks: [FIX.scheduledTask],
        executions: {},
        loading: false,
        error: null,
      },
      taskQueue: { items: [FIX.queueItem] },
    },
  });
}

function renderPanel() {
  const store = makeStore();
  render(
    <Provider store={store}>
      <TaskCenterPanel />
    </Provider>,
  );
  return store;
}

const MANAGED_TASK: UnifiedTask = managedToUnified(FIX.managedItems[0]);

describe('plan 201 —— 任务中心：视图 × 类别正交', () => {
  it('⭐⭐ G-201-1：视图页签只有 3 个（列表 / 日历 / 统计），没有「承接任务」页签', () => {
    renderPanel();
    const tabs = screen.getByTestId('task-center-tabs');
    const buttons = Array.from(tabs.querySelectorAll('button'));
    expect(buttons.map(b => b.getAttribute('data-testid'))).toEqual([
      'task-center-tab-list',
      'task-center-tab-calendar',
      'task-center-tab-stats',
    ]);
    expect(buttons.map(b => b.textContent?.replace(/\d+/g, '').trim())).toEqual([
      '列表',
      '日历',
      '统计',
    ]);
    expect(screen.queryByTestId('task-center-tab-managed')).toBeNull();
    expect(screen.queryByText('承接任务')).toBeNull();
    // 类别卡片行存在（筛选不是页签）
    expect(screen.getByTestId('task-category-cards')).toBeTruthy();

    // 源码守卫：TabKey / TABS 里不再有 managed
    const src = stripSourceComments(
      readFileSync(join(__dirname, '..', 'TaskCenterPanel.tsx'), 'utf-8'),
    );
    expect(src).toContain("type TabKey = 'list' | 'calendar' | 'stats';");
    const tabsBlock = src.slice(src.indexOf('const TABS'), src.indexOf('];', src.indexOf('const TABS')));
    expect(tabsBlock).not.toContain("'managed'");
    expect(tabsBlock).not.toContain('承接任务');
  });

  it('⭐⭐ G-201-2：类别筛选 managed 只剩托管承接单；all 含三类；列表按类别分段', () => {
    renderPanel();
    // 默认「全部」：三类都在，且按类别分段（队列作业 / 定时任务 / 托管承接单）
    expect(screen.getAllByTestId('task-row-queue')).toHaveLength(1);
    expect(screen.getAllByTestId('task-row-scheduled')).toHaveLength(1);
    expect(screen.getAllByTestId('task-row-managed')).toHaveLength(1);
    expect(screen.getByTestId('task-section-queue').getAttribute('data-count')).toBe('1');
    expect(screen.getByTestId('task-section-scheduled').getAttribute('data-count')).toBe('1');
    expect(screen.getByTestId('task-section-managed').getAttribute('data-count')).toBe('1');

    // 切到「托管承接单」：另外两类消失
    fireEvent.click(screen.getByTestId('task-category-managed'));
    expect(screen.queryAllByTestId('task-row-queue')).toHaveLength(0);
    expect(screen.queryAllByTestId('task-row-scheduled')).toHaveLength(0);
    expect(screen.getAllByTestId('task-row-managed')).toHaveLength(1);
    expect(screen.getByTestId('task-section-managed').getAttribute('data-count')).toBe('1');

    // 切到「队列作业」：只剩运行时队列项
    fireEvent.click(screen.getByTestId('task-category-queue'));
    expect(screen.getAllByTestId('task-row-queue')).toHaveLength(1);
    expect(screen.queryAllByTestId('task-row-managed')).toHaveLength(0);

    // 回到「全部」：三类恢复
    fireEvent.click(screen.getByTestId('task-category-all'));
    expect(screen.getAllByTestId('task-row-queue')).toHaveLength(1);
    expect(screen.getAllByTestId('task-row-scheduled')).toHaveLength(1);
    expect(screen.getAllByTestId('task-row-managed')).toHaveLength(1);
  });

  it('⭐⭐ G-201-3：类别卡片计数与 selectTaskStats 的 bySource 一致（单一口径，不现算）', () => {
    const store = renderPanel();
    const state = store.getState() as Record<string, any>;
    // 直接从 store 重算统计（与面板同一出口 computeTaskStats）
    const stats = computeTaskStats(
      [
        {
          id: FIX.scheduledTask.id,
          name: FIX.scheduledTask.name,
          content: FIX.scheduledTask.content,
          kind: 'cron',
          status: 'scheduled',
          source: 'scheduled',
          priority: 'normal',
          nextRun: FIX.scheduledIso,
          runCount: 2,
          failCount: 0,
          enabled: true,
        },
        {
          id: FIX.queueItem.id,
          name: FIX.queueItem.content,
          content: FIX.queueItem.content,
          kind: 'instant',
          status: 'running',
          source: 'queue',
          priority: 'normal',
          startedAt: FIX.queueIso,
          progress: 30,
          runCount: 0,
          failCount: 0,
        },
        MANAGED_TASK,
      ],
      state.taskCenter?.executions ?? {},
      new Date(),
    );
    expect(stats.bySource.queue.total).toBe(1);
    expect(stats.bySource.scheduled.total).toBe(1);
    expect(stats.bySource.managed.total).toBe(1);
    expect(stats.total).toBe(3);

    // 卡片 data-count 必须与 stats 完全一致
    const count = (key: string) =>
      Number(screen.getByTestId(`task-category-${key}`).getAttribute('data-count'));
    expect(count('all')).toBe(stats.total);
    expect(count('queue')).toBe(stats.bySource.queue.total);
    expect(count('scheduled')).toBe(stats.bySource.scheduled.total);
    expect(count('managed')).toBe(stats.bySource.managed.total);
    expect(screen.getByTestId('task-category-count-managed').textContent).toBe(
      String(stats.bySource.managed.total),
    );

    // 源码守卫：计数只能来自 stats.bySource（不在面板里数数组）
    const src = stripSourceComments(
      readFileSync(join(__dirname, '..', 'TaskCenterPanel.tsx'), 'utf-8'),
    );
    expect(src).toContain('stats.bySource.queue.total');
    expect(src).toContain('stats.bySource.scheduled.total');
    expect(src).toContain('stats.bySource.managed.total');
    expect(src).not.toContain('managedTasks.length');
  });

  it('⭐⭐ G-201-4：日历按类别着色 + 筛选后条数正确', () => {
    renderPanel();
    fireEvent.click(screen.getByTestId('task-center-tab-calendar'));
    expect(screen.getByTestId('calendar-category-legend')).toBeTruthy();

    const key = dateKeyOf(
      new Date(
        new Date(FIX.scheduledIso).getFullYear(),
        new Date(FIX.scheduledIso).getMonth(),
        15,
      ),
    );
    // 当前月 15 日：三条任务（三类各一）
    const day = () => screen.getByTestId(`calendar-day-${key}`);
    expect(day().getAttribute('data-task-count')).toBe('3');
    expect(screen.getByTestId(`calendar-dot-${key}-queue`).className).toContain('bg-claude-blue');
    expect(screen.getByTestId(`calendar-dot-${key}-scheduled`).className).toContain(
      'bg-claude-warning',
    );
    expect(screen.getByTestId(`calendar-dot-${key}-managed`).className).toContain('bg-claude-purple');

    // 筛选「托管承接单」⇒ 当天条数 3 → 1，只余托管承接单色点
    fireEvent.click(screen.getByTestId('task-category-managed'));
    expect(day().getAttribute('data-task-count')).toBe('1');
    expect(screen.getByTestId(`calendar-dot-${key}-managed`)).toBeTruthy();
    expect(screen.queryByTestId(`calendar-dot-${key}-queue`)).toBeNull();
    expect(screen.queryByTestId(`calendar-dot-${key}-scheduled`)).toBeNull();

    // 点选这一天：列表只剩托管承接单，且带类别徽章
    fireEvent.click(day());
    const selected = screen.getByTestId('calendar-selected');
    expect(selected.querySelectorAll('[data-source]')).toHaveLength(1);
    expect(selected.querySelector('[data-source="managed"]')).toBeTruthy();

    // 回到「全部」⇒ 恢复 3 条
    fireEvent.click(screen.getByTestId('task-category-all'));
    expect(day().getAttribute('data-task-count')).toBe('3');
  });

  it('G-201-4b：CalendarView 纯组件按类别筛选后条数正确（不依赖当前月份）', () => {
    const today = new Date(2026, 11, 15);
    const all: UnifiedTask[] = [
      {
        id: 's1',
        name: '定时 A',
        content: '定时 A',
        kind: 'cron',
        status: 'scheduled',
        source: 'scheduled',
        priority: 'normal',
        nextRun: new Date(2026, 11, 20, 6, 0, 0).toISOString(),
        runCount: 0,
        failCount: 0,
      },
      MANAGED_TASK_SIMPLE,
      {
        id: 'q1',
        name: '队列 A',
        content: '队列 A',
        kind: 'instant',
        status: 'running',
        source: 'queue',
        priority: 'normal',
        startedAt: new Date(2026, 11, 20, 9, 0, 0).toISOString(),
        runCount: 0,
        failCount: 0,
      },
    ];
    const key = '2026-12-20';
    const { rerender } = render(
      <CalendarView tasks={all} onOpenTask={() => {}} today={today} colorBySource />,
    );
    expect(screen.getByTestId(`calendar-day-${key}`).getAttribute('data-task-count')).toBe('3');
    expect(screen.queryByTestId(`calendar-dot-${key}-queue`)).toBeTruthy();
    expect(screen.queryByTestId(`calendar-dot-${key}-scheduled`)).toBeTruthy();
    expect(screen.queryByTestId(`calendar-dot-${key}-managed`)).toBeTruthy();

    rerender(
      <CalendarView
        tasks={filterTasksByCategory(all, 'managed')}
        onOpenTask={() => {}}
        today={today}
        colorBySource
      />,
    );
    expect(screen.getByTestId(`calendar-day-${key}`).getAttribute('data-task-count')).toBe('1');
    expect(screen.queryByTestId(`calendar-dot-${key}-queue`)).toBeNull();
    expect(screen.queryByTestId(`calendar-dot-${key}-scheduled`)).toBeNull();
    expect(screen.queryByTestId(`calendar-dot-${key}-managed`)).toBeTruthy();
  });

  it('⭐⭐ G-201-5：列表行既有操作（立即执行 / 暂停 / 编辑 / 删除 / 历史 / 绑定）仍可用', () => {
    renderPanel();
    // 定时任务行
    expect(screen.getByTestId('task-trigger-st-1')).toBeTruthy();
    expect(screen.getByTestId('task-toggle-st-1')).toBeTruthy();
    expect(screen.getByTestId('task-edit-st-1')).toBeTruthy();
    expect(screen.getByTestId('task-delete-st-1')).toBeTruthy();
    expect(screen.getByTestId('task-history-st-1')).toBeTruthy();
    // 暂停按钮真的接着 onToggle（点了会调 scheduled_task_toggle）
    fireEvent.click(screen.getByTestId('task-toggle-st-1'));
    expect(vi.mocked(invoke)).toHaveBeenCalledWith('scheduled_task_toggle', {
      id: 'st-1',
      enabled: false,
    });
    // 托管承接单行
    expect(screen.getByTestId('task-history-CL-1')).toBeTruthy();
    expect(screen.getByTestId('task-bind-CL-1')).toBeTruthy();
    // 绑定项目表单可展开
    fireEvent.click(screen.getByTestId('task-bind-CL-1'));
    expect(screen.getByTestId('task-bind-input-CL-1')).toBeTruthy();
    // 筛选后的列表里操作同样保留
    fireEvent.click(screen.getByTestId('task-category-scheduled'));
    expect(screen.getByTestId('task-trigger-st-1')).toBeTruthy();
    expect(screen.getByTestId('task-delete-st-1')).toBeTruthy();
  });

  it('统计视图：按类别分卡（数据来自 stats.bySource）', () => {
    renderPanel();
    fireEvent.click(screen.getByTestId('task-center-tab-stats'));
    expect(screen.getByTestId('task-center-category-stats')).toBeTruthy();
    expect(screen.getByTestId('task-category-stat-queue').getAttribute('data-total')).toBe('1');
    expect(screen.getByTestId('task-category-stat-scheduled').getAttribute('data-total')).toBe('1');
    expect(screen.getByTestId('task-category-stat-managed').getAttribute('data-total')).toBe('1');
    // 原有统计明细仍保留（未删除能力）
    expect(screen.getByTestId('task-center-stats-detail')).toBeTruthy();
  });
});

/** 简化托管单（CalendarView 纯组件用，日期落在 2026-12-20）。 */
const MANAGED_TASK_SIMPLE: UnifiedTask = {
  id: 'CL-9',
  name: 'CL-9 托管单',
  content: '托管单',
  kind: 'instant',
  status: 'running',
  source: 'managed',
  priority: 'normal',
  notBefore: new Date(2026, 11, 20, 8, 0, 0).toISOString(),
  runCount: 0,
  failCount: 0,
};

describe('taskCategory 纯函数（类别定义唯一来源）', () => {
  it('类别轴顺序 = 全部 → 队列作业 → 定时任务 → 托管承接单', () => {
    expect(TASK_CATEGORIES.map(c => c.key)).toEqual(['all', 'queue', 'scheduled', 'managed']);
    expect(TASK_CATEGORIES.map(c => c.label)).toEqual([
      '全部',
      '队列作业',
      '定时任务',
      '托管承接单',
    ]);
    expect(TASK_SECTIONS.map(c => c.key)).toEqual(['queue', 'scheduled', 'managed']);
    expect(TASK_SECTIONS.every(c => c.source === c.key)).toBe(true);
  });

  it('filterTasksByCategory：all 原样返回同一引用；其余按 source 筛选', () => {
    const tasks = [
      { id: 'q', source: 'queue' },
      { id: 's', source: 'scheduled' },
      { id: 'm', source: 'managed' },
    ] as UnifiedTask[];
    expect(filterTasksByCategory(tasks, 'all')).toBe(tasks);
    expect(filterTasksByCategory(tasks, 'managed').map(t => t.id)).toEqual(['m']);
    expect(filterTasksByCategory(tasks, 'queue').map(t => t.id)).toEqual(['q']);
    expect(filterTasksByCategory(tasks, 'scheduled').map(t => t.id)).toEqual(['s']);
  });

  it('groupTasksBySource：固定三段 key（空段也给空数组）', () => {
    const grouped = groupTasksBySource([{ id: 'm', source: 'managed' }] as UnifiedTask[]);
    expect(grouped.queue).toEqual([]);
    expect(grouped.scheduled).toEqual([]);
    expect(grouped.managed.map(t => t.id)).toEqual(['m']);
  });

  it('computeTaskStats.bySource 与 byStatus / total 自洽（同一次遍历）', () => {
    const stats = computeTaskStats(
      [
        { id: 'q', source: 'queue', status: 'running' },
        { id: 's', source: 'scheduled', status: 'scheduled' },
        { id: 'm', source: 'managed', status: 'queued' },
      ] as UnifiedTask[],
      {},
      new Date('2026-12-30T00:00:00Z'),
    );
    expect(stats.total).toBe(3);
    expect(stats.bySource.queue.total + stats.bySource.scheduled.total + stats.bySource.managed.total).toBe(3);
    expect(stats.bySource.managed.byStatus.queued).toBe(1);
    expect(stats.bySource.managed.total).toBe(stats.managedCount);
  });
});
