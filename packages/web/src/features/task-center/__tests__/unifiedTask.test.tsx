/**
 * `features/task-center/__tests__/unifiedTask.test.ts` —— 口径层的**行为级**守卫（plan 122 W6）
 *
 * 守卫清单：
 * - **G11** 统计唯一出口：同一批输入两次调用 `selectUnifiedTasks` / `selectTaskStats`
 *   ⇒ **引用相同**（memo 生效）；且 selector 内**没有**现算 `.filter()/.map()`（AST 级）。
 * - **G12a** 「今日完成」与「本周完成」**同源同聚合**（一次遍历，同一集合）；
 * - **G12b** 统计卡区**不换行**（`flex-nowrap` + `overflow-x-auto`、无第二行容器）；
 *   「今日 / 本周」合并在**一张卡**里（`values` 两个数）。
 * - **G17** 客户端**不按域自行过滤**：同一批服务端数据进去，条数与内容逐条一致
 *   （客户端不丢 D1 / 私有 / 任何一条）。
 * - **G18** 溢出指示：滚到最左 ⇒ 左缘 `《` 消失；滚到最右 ⇒ 右缘 `》` 消失；
 *   **两个统计卡区都各自独立**判断。
 * - **G14** 双层状态不合并：`remoteStatus` 不参与任何本地判据（排序 / 统计）。
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import {
  computeTaskStats,
  countExecutions,
  selectTaskStats,
  quantizeNow,
} from '../taskStats';
import {
  aggregateExecutions,
  managedToUnified,
  mergeUnifiedTasks,
  selectUnifiedTasks,
  sortUnifiedTasks,
  toCanonicalFromManaged,
  toCanonicalFromQueue,
  toCanonicalFromScheduled,
  type UnifiedTask,
} from '../unifiedTask';
import { StatCards, type StatCard } from '../components/StatCards';
import {
  buildMonthGrid,
  dateKeyOf,
  groupTasksByDate,
  navigateMonth,
  parseDateKey,
  resolveTaskDate,
} from '../calendarModel';
import type { ScheduledTask, TaskExecution } from '../taskCenter.thunks';
import type { TaskItem } from '../../../store/slices/taskQueue.slice';

const TASK_CENTER_DIR = join(__dirname, '..');

// ─────────────────────────────────────────────────────────────────────────────
// 夹具
// ─────────────────────────────────────────────────────────────────────────────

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
    status: 'pending',
    nextRun: '2026-11-16T01:00:00.000Z',
    runCount: 0,
    failCount: 0,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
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
    createdAt: '2026-11-15T00:00:00.000Z',
    executionLogs: [],
    ...overrides,
  };
}

function makeExecution(overrides: Partial<TaskExecution> = {}): TaskExecution {
  return {
    id: 'e-1',
    taskId: 'st-1',
    startedAt: '2026-11-15T00:00:00.000Z',
    finishedAt: '2026-11-15T00:00:10.000Z',
    status: 'completed',
    durationSeconds: 10,
    ...overrides,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// G11 · 统计唯一出口 + memo（React #185 红线）
// ─────────────────────────────────────────────────────────────────────────────

describe('G11 —— 统计只有一个出口，且 selector 内不现算（React #185）', () => {
  it('⭐ 同一批输入两次调用 `selectUnifiedTasks` ⇒ 引用相同（memo 生效）', () => {
    const state = {
      taskCenter: { tasks: [makeScheduled()], executions: {} },
      taskQueue: { items: [makeQueueItem()] },
    };
    const first = selectUnifiedTasks(state);
    const second = selectUnifiedTasks(state);
    expect(second).toBe(first);
    expect(first.length).toBe(2);
  });

  it('⭐ 同一批输入两次调用 `selectTaskStats` ⇒ 引用相同', () => {
    const tasks = selectUnifiedTasks({
      taskCenter: { tasks: [makeScheduled()], executions: {} },
      taskQueue: { items: [] },
    });
    const nowMs = quantizeNow(Date.parse('2026-11-15T12:00:00.000Z'));
    // ⚠️ `executions` 必须是**同一个引用**才谈得上 memo —— 每次传 `{}` 字面量
    //   就是每次一个新对象（连真实调用点也必须用稳定引用，见 `useTaskStats`）。
    const executions = {};
    const a = selectTaskStats(tasks, executions, nowMs);
    const b = selectTaskStats(tasks, executions, nowMs);
    expect(b).toBe(a);
  });

  it('⭐ 无关 state 变化（但切片引用不变）⇒ 结果引用仍相同', () => {
    const taskCenter = { tasks: [makeScheduled()], executions: {} };
    const taskQueue = { items: [] };
    const a = selectUnifiedTasks({ taskCenter, taskQueue, agentEvents: { x: 1 } });
    const b = selectUnifiedTasks({ taskCenter, taskQueue, agentEvents: { x: 2 } });
    expect(b).toBe(a);
  });

  it('⭐ 切片缺失时也有稳定空引用（`?? []` 每次新建 = memo 永远 miss）', () => {
    const a = selectUnifiedTasks({});
    const b = selectUnifiedTasks({});
    expect(a).toBe(b);
    expect(a).toEqual([]);
  });

  it('⭐⭐ AST：口径层文件里**没有**在 selector 输入/输出里现算数组', () => {
    // 判据：`unifiedTask.ts` / `taskStats.ts` 里出现 `.filter(` / `.map(` / `.sort(`
    // **只允许**在两个纯函数里（mergeUnifiedTasks / aggregateExecutions / sortUnifiedTasks），
    // 且那些函数**必须**只被 createSelector 的输出函数调用 ⇒ 用更直接的判据：
    // 「不许出现在箭头函数体内、且该箭头函数是 createSelector 的最后一个参数」。
    const files = ['unifiedTask.ts', 'taskStats.ts'];
    const offenders: string[] = [];
    for (const file of files) {
      const source = stripSourceComments(readFileSync(join(TASK_CENTER_DIR, file), 'utf-8'));
      const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && node.expression.getText(sf) === 'createSelector') {
          const args = node.arguments;
          const last = args[args.length - 1];
          if (last) {
            const text = last.getText(sf);
            // 输出函数体里直接现算 ⇒ 每次都新数组 ⇒ React #185
            if (/\.(filter|map|sort)\(/.test(text) && !/sortUnifiedTasks|mergeUnifiedTasks|computeTaskStats/.test(text)) {
              offenders.push(`${file}:${sf.getLineAndCharacterOfPosition(last.getStart(sf)).line + 1}`);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });

  it('⭐ AST：页面组件里不出现 `items.filter(...).length` 这类现算统计', () => {
    const files = ['TaskCenterPanel.tsx'];
    const offenders: string[] = [];
    for (const file of files) {
      const source = stripSourceComments(readFileSync(join(TASK_CENTER_DIR, file), 'utf-8'));
      const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && node.expression.getText(sf) === 'useSelector') {
          const fn = node.arguments[0];
          if (fn && /\.(filter|map)\(/.test(fn.getText(sf))) {
            offenders.push(`${file}: ${fn.getText(sf).slice(0, 60)}`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 状态归一
// ─────────────────────────────────────────────────────────────────────────────

describe('状态归一（canonical）', () => {
  it('定义层：`active` 是「定义生效中」⇒ 有排期 ⇒ 待触发（**不是**运行中）', () => {
    // ⭐ 2026-11-18 修：旧实现把 `'active'` 映射成 `'running'` ⇒ 每个已启用的定时/循环
    //   任务永远显示「运行中」（实测：`每日科技图文简报` cron `0 6 * * *` 已执行 12 次，
    //   `enabled=1 / status='active' / next_run=未来`，却挂着「运行中」+ 转圈图标 ⇒ 假的）。
    expect(toCanonicalFromScheduled('active', true, '2026-11-16T00:00:00.000Z')).toBe('scheduled');
    expect(toCanonicalFromScheduled('active', true, null)).toBe('pending');
    // 已暂停 ⇒ 待处理（不是运行中）
    expect(toCanonicalFromScheduled('active', false, '2026-11-16T00:00:00.000Z')).toBe('pending');
  });

  it('定义层：pending+enabled+nextRun→scheduled / completed→done / failed / cancelled', () => {
    expect(toCanonicalFromScheduled('pending', true, '2026-11-16T00:00:00.000Z')).toBe('scheduled');
    expect(toCanonicalFromScheduled('pending', false, '2026-11-16T00:00:00.000Z')).toBe('pending');
    expect(toCanonicalFromScheduled('pending', true, null)).toBe('pending');
    expect(toCanonicalFromScheduled('completed', false, null)).toBe('done');
    expect(toCanonicalFromScheduled('failed', true, null)).toBe('failed');
    expect(toCanonicalFromScheduled('cancelled', true, null)).toBe('cancelled');
  });

  it('⭐⭐ 定义层**穷举**也不产出 `running`（运行时层才是「运行中」的唯一来源）', () => {
    const statuses = ['active', 'pending', 'completed', 'failed', 'cancelled', 'some_future_status'];
    const nextRuns = [null, undefined, '2026-11-19T06:00:00.000Z'];
    for (const status of statuses) {
      for (const enabled of [true, false]) {
        for (const nextRun of nextRuns) {
          expect(
            toCanonicalFromScheduled(status, enabled, nextRun),
            `status=${status} enabled=${enabled} nextRun=${nextRun} 不该是 running`,
          ).not.toBe('running');
        }
      }
    }
  });

  it('运行时：6 个状态都能归一，且不静默丢数', () => {
    expect(toCanonicalFromQueue('running')).toBe('running');
    expect(toCanonicalFromQueue('queued')).toBe('queued');
    expect(toCanonicalFromQueue('scheduled')).toBe('scheduled');
    expect(toCanonicalFromQueue('pending')).toBe('pending');
    expect(toCanonicalFromQueue('done')).toBe('done');
    expect(toCanonicalFromQueue('failed')).toBe('failed');
  });

  it('托管本机执行态：managed→queued（已托管待编排）/ verifying 单独一态', () => {
    expect(toCanonicalFromManaged('managed')).toBe('queued');
    expect(toCanonicalFromManaged('queued')).toBe('queued');
    expect(toCanonicalFromManaged('running')).toBe('running');
    expect(toCanonicalFromManaged('verifying')).toBe('verifying');
    expect(toCanonicalFromManaged('done')).toBe('done');
    expect(toCanonicalFromManaged('failed')).toBe('failed');
    expect(toCanonicalFromManaged('cancelled')).toBe('cancelled');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 三层合并
// ─────────────────────────────────────────────────────────────────────────────

describe('三层合并规则（设计底稿 §4.2 逐条）', () => {
  it('规则①：定义层的每条都出现（即使还没跑过）', () => {
    const tasks = mergeUnifiedTasks({
      scheduledTasks: [makeScheduled({ id: 'a' }), makeScheduled({ id: 'b' })],
      executions: {},
      queueItems: [],
    });
    expect(tasks.map(t => t.id).sort()).toEqual(['a', 'b']);
  });

  it('规则②：执行历史聚合出 runCount / failCount / 平均耗时', () => {
    const agg = aggregateExecutions({
      'st-1': [
        makeExecution({ id: 'e1', durationSeconds: 10, status: 'completed' }),
        makeExecution({ id: 'e2', durationSeconds: 30, status: 'failed' }),
      ],
    });
    expect(agg['st-1'].runCount).toBe(2);
    expect(agg['st-1'].failCount).toBe(1);
    expect(agg['st-1'].totalSeconds).toBe(40);
    expect(agg['st-1'].timedCount).toBe(2);

    const tasks = mergeUnifiedTasks({
      scheduledTasks: [makeScheduled({ id: 'st-1' })],
      executions: {
        'st-1': [
          makeExecution({ id: 'e1', durationSeconds: 10 }),
          makeExecution({ id: 'e2', durationSeconds: 30, status: 'failed' }),
        ],
      },
      queueItems: [],
    });
    expect(tasks[0].runCount).toBe(2);
    expect(tasks[0].failCount).toBe(1);
    expect(tasks[0].durationSeconds).toBe(20);
  });

  it('规则③：运行时状态**覆盖**定义层（实时态优先）', () => {
    const tasks = mergeUnifiedTasks({
      scheduledTasks: [makeScheduled({ id: 'st-1', status: 'pending' })],
      executions: {},
      queueItems: [makeQueueItem({ id: 'q-9', scheduledTaskId: 'st-1', status: 'running' })],
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('running');
  });

  it('⭐⭐⭐ 真机回归：cron 定义 `status=active` + 还没到点 ⇒ **待触发**，不是「运行中」', () => {
    // ⭐ 2026-11-18 修（用户报「任务中心一直显示运行中」）。
    //   真机数据：`每日科技图文简报` / cron `0 6 * * *` / enabled=1 / status='active'
    //   / next_run=2026-11-19 06:00 / 已执行 12 次 ⇒ 压根没在跑，却显示「运行中」。
    const tasks = mergeUnifiedTasks({
      scheduledTasks: [
        makeScheduled({
          id: 'st-cron',
          name: '每日科技图文简报',
          status: 'active',
          enabled: true,
          nextRun: '2026-11-18T22:00:00.000Z',
          runCount: 12,
        }),
      ],
      executions: {},
      queueItems: [],
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('scheduled');
    expect(tasks[0].status).not.toBe('running');
  });

  it('⭐⭐ cron 到点执行中（有运行时队列项）⇒ 仍然正确显示「运行中」', () => {
    const tasks = mergeUnifiedTasks({
      scheduledTasks: [
        makeScheduled({ id: 'st-cron', status: 'active', enabled: true, nextRun: '2026-11-18T22:00:00.000Z' }),
      ],
      executions: {},
      queueItems: [makeQueueItem({ id: 'q-cron', scheduledTaskId: 'st-cron', status: 'running' })],
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('running');
  });

  it('规则④：纯运行时任务直接并入（DB 里没有对应定义）', () => {
    const tasks = mergeUnifiedTasks({
      scheduledTasks: [makeScheduled({ id: 'st-1' })],
      executions: {},
      queueItems: [makeQueueItem({ id: 'q-1', status: 'done' })],
    });
    expect(tasks).toHaveLength(2);
    expect(tasks.some(t => t.id === 'q-1' && t.source === 'queue')).toBe(true);
  });

  it('规则⑤：排序 = 运行中 → 排队 → 待触发 → … → 已完成 → 取消', () => {
    const tasks = sortUnifiedTasks([
      { ...managedToUnified({ publicNo: 'CL-1', title: 'x' }), status: 'done' as const },
      { ...managedToUnified({ publicNo: 'CL-2', title: 'y' }), status: 'running' as const },
      { ...managedToUnified({ publicNo: 'CL-3', title: 'z' }), status: 'cancelled' as const },
      { ...managedToUnified({ publicNo: 'CL-4', title: 'w' }), status: 'queued' as const },
    ]);
    expect(tasks.map(t => t.status)).toEqual(['running', 'queued', 'done', 'cancelled']);
  });

  it('⭐ 托管承接单并入统一列表（source = managed，带 publicNo）', () => {
    const tasks = mergeUnifiedTasks({
      scheduledTasks: [],
      executions: {},
      queueItems: [],
      managedIssues: [
        {
          publicNo: 'CL-2130',
          title: '给官网写一份对比表',
          remoteStatus: 'in_progress',
          autoManage: { mgEnabled: true, mgMode: 'scheduled', notBefore: '2026-11-16T09:00:00+08:00' },
          managed: { status: 'queued', queueReason: 'not_before' },
        },
      ],
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].source).toBe('managed');
    expect(tasks[0].sourceRef).toEqual({ kind: 'issue', publicNo: 'CL-2130' });
    expect(tasks[0].queueReason).toBe('not_before');
    expect(tasks[0].notBefore).toBe('2026-11-16T09:00:00+08:00');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G14 · 双层状态不合并
// ─────────────────────────────────────────────────────────────────────────────

describe('G14 —— 本地执行态 ↔ 远端 12 态：不合并、不比较', () => {
  it('⭐⭐ `remoteStatus` 变化**不影响**本地状态与统计（只用于展示）', () => {
    const base = { publicNo: 'CL-1', title: 't', managed: { status: 'running' as const } };
    const a = managedToUnified({ ...base, remoteStatus: 'new' });
    const b = managedToUnified({ ...base, remoteStatus: 'resolved' });
    expect(a.status).toBe(b.status);
    const statsA = computeTaskStats([a], {}, new Date('2026-11-15T00:00:00Z'));
    const statsB = computeTaskStats([b], {}, new Date('2026-11-15T00:00:00Z'));
    expect(statsA).toEqual(statsB);
  });

  it('⭐⭐ 排序不受 `remoteStatus` 影响', () => {
    const x = { ...managedToUnified({ publicNo: 'CL-1', title: 'a', remoteStatus: 'stale' }), status: 'queued' as const };
    const y = { ...managedToUnified({ publicNo: 'CL-2', title: 'b', remoteStatus: 'new' }), status: 'running' as const };
    expect(sortUnifiedTasks([x, y]).map(t => t.id)).toEqual(['CL-2', 'CL-1']);
  });

  it('远端已 resolved 但本机还没跑完 ⇒ 本地仍是 running（不拿远端盖本地）', () => {
    const task = managedToUnified({
      publicNo: 'CL-1',
      title: 't',
      remoteStatus: 'resolved',
      managed: { status: 'running', percent: 40 },
    });
    expect(task.status).toBe('running');
    expect(task.progress).toBe(40);
    expect(task.remoteStatus).toBe('resolved');
  });

  it('⭐ 本机执行侧缺失 ⇒ 按「已托管待编排」渲染，**不伪造进度**', () => {
    const task = managedToUnified({ publicNo: 'CL-1', title: 't', autoManage: { mgEnabled: true } });
    expect(task.status).toBe('queued');
    expect(task.progress).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G12a · 今日 · 本周 同源同聚合
// ─────────────────────────────────────────────────────────────────────────────

describe('G12a —— 「今日完成」与「本周完成」同源同聚合（合并一张卡）', () => {
  // 2026-11-15 是**周日** ⇒ 本周（周一起） = 11-09 ~ 11-15
  const NOW = new Date('2026-11-15T20:00:00');

  it('⭐ 同一次遍历算出两个窗口（今日 ∈ 本周）', () => {
    const executions: Record<string, TaskExecution[]> = {
      'st-1': [
        // 今天 10:00
        makeExecution({ id: 'e1', finishedAt: new Date('2026-11-15T10:00:00').toISOString() }),
        // 本周三 10:00
        makeExecution({ id: 'e2', finishedAt: new Date('2026-11-11T10:00:00').toISOString() }),
        // 上周（11-08 周日）
        makeExecution({ id: 'e3', finishedAt: new Date('2026-11-08T10:00:00').toISOString() }),
      ],
    };
    const counted = countExecutions(executions, NOW);
    expect(counted.doneToday).toBe(1);
    expect(counted.doneWeek).toBe(2);
  });

  it('⭐ 只有已完成（completed）算「完成」，失败与运行中都不算', () => {
    const executions: Record<string, TaskExecution[]> = {
      'st-1': [
        makeExecution({ id: 'e1', status: 'completed', finishedAt: NOW.toISOString() }),
        makeExecution({ id: 'e2', status: 'failed', finishedAt: NOW.toISOString() }),
        makeExecution({ id: 'e3', status: 'running', finishedAt: undefined }),
      ],
    };
    const counted = countExecutions(executions, NOW);
    expect(counted.doneToday).toBe(1);
    expect(counted.doneWeek).toBe(1);
    expect(counted.runCount).toBe(3);
    expect(counted.failCount).toBe(1);
  });

  it('⭐ 周起点是**周一**（周日属于本周，而不是下一周）', () => {
    const sunday = new Date('2026-11-15T10:00:00');
    const executions: Record<string, TaskExecution[]> = {
      'st-1': [makeExecution({ id: 'e1', finishedAt: sunday.toISOString() })],
    };
    const counted = countExecutions(executions, new Date('2026-11-16T09:00:00')); // 次周周一
    expect(counted.doneWeek).toBe(0); // 周日不属于次周
    const sameWeek = countExecutions(executions, NOW);
    expect(sameWeek.doneWeek).toBe(1);
  });

  it('⭐ 无样本 ⇒ 成功率 / 平均耗时是 `null`（界面显示「—」，不是 0）', () => {
    const stats = computeTaskStats([], {}, NOW);
    expect(stats.successRate).toBeNull();
    expect(stats.avgDuration).toBeNull();
  });

  it('⭐ 托管承接单计入统一统计，且副标题需要 managedCount', () => {
    const tasks: UnifiedTask[] = [
      managedToUnified({ publicNo: 'CL-1', title: 'a' }),
      managedToUnified({ publicNo: 'CL-2', title: 'b', managed: { status: 'running' } }),
    ];
    const stats = computeTaskStats(tasks, {}, NOW);
    expect(stats.total).toBe(2);
    expect(stats.managedCount).toBe(2);
    expect(stats.running).toBe(1);
    // 「已托管待编排」（本地 managed 态）归到 `queued` —— 不是在跑，也不是已完成
    expect(stats.byStatus.queued).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G12b / G18 · 统计卡：不换行 + 溢出指示
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ⭐ jsdom 不做布局 ⇒ `scrollWidth`/`clientWidth` 恒为 0。
 *   这里给被测节点打桩（只改这两个只读属性的 getter），
 *   再手动触发 scroll ⇒ 与真实浏览器里的 `syncStatHints()` 同一条路径。
 */
function stubScrollable(el: HTMLElement, opts: { clientWidth: number; scrollWidth: number }) {
  Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => opts.clientWidth });
  Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => opts.scrollWidth });
  let scrollLeft = 0;
  Object.defineProperty(el, 'scrollLeft', {
    configurable: true,
    get: () => scrollLeft,
    set: (v: number) => {
      scrollLeft = v;
    },
  });
  return {
    setScrollLeft(v: number) {
      scrollLeft = v;
      el.dispatchEvent(new Event('scroll'));
    },
    get scrollLeft() {
      return scrollLeft;
    },
  };
}

const CARDS: StatCard[] = [
  { key: 'running', label: '运行中', value: 1 },
  { key: 'waiting', label: '排队 / 待触发', value: 2 },
  { key: 'today-week', label: '今日 · 本周完成', values: [{ label: '今日', value: 4 }, { label: '本周', value: 31 }] },
  { key: 'runs', label: '累计执行', value: 12 },
  { key: 'failed', label: '失败', value: 0 },
  { key: 'success', label: '成功率', value: '92%' },
  { key: 'avg', label: '平均耗时', value: '3.2s' },
];

describe('G12b —— 统计卡区**一行不换行**，「今日/本周」合并成一张卡', () => {
  it('⭐ 卡片容器是 `flex-nowrap` + `overflow-x-auto`（绝不出现第二行）', () => {
    render(<StatCards cards={CARDS} testId="statGrid" />);
    const grid = screen.getByTestId('statGrid');
    expect(grid.className).toContain('flex-nowrap');
    expect(grid.className).toContain('overflow-x-auto');
    expect(grid.className).not.toContain('flex-wrap');
    expect(grid.className).not.toContain('grid-cols');
  });

  it('⭐ 7 张卡都在**同一个**容器里（没有第二个行容器）', () => {
    render(<StatCards cards={CARDS} testId="statGrid" />);
    expect(screen.getAllByTestId('statGrid-card')).toHaveLength(7);
    const grid = screen.getByTestId('statGrid');
    // 全部卡都是 grid 的直接子元素 ⇒ 物理上只有一行
    expect(Array.from(grid.children)).toHaveLength(7);
  });

  it('⭐⭐ 「今日 · 本周完成」是**一张卡**里的两个数（不拆两张卡）', () => {
    render(<StatCards cards={CARDS} testId="statGrid" />);
    const cards = screen.getAllByTestId('statGrid-card');
    const merged = cards.filter(c => c.getAttribute('data-card-key') === 'today-week');
    expect(merged).toHaveLength(1);
    const v2 = screen.getByTestId('statGrid-v2');
    expect(v2.textContent).toContain('4');
    expect(v2.textContent).toContain('今日');
    expect(v2.textContent).toContain('31');
    expect(v2.textContent).toContain('本周');
    // 且没有单独的「今日完成」/「本周完成」**卡**（判据看 card key，不看文案 ——
    // 合并卡自己的标签里就含「完成」二字）
    const keys = cards.map(c => c.getAttribute('data-card-key'));
    expect(keys).not.toContain('today');
    expect(keys).not.toContain('week');
    expect(keys.filter(k => k === 'today-week')).toHaveLength(1);
  });

  it('⭐ 每张卡 `flex: 1 0 152px`（可压缩但不塌）', () => {
    render(<StatCards cards={CARDS} testId="statGrid" />);
    const card = screen.getAllByTestId('statGrid-card')[0];
    expect(card.getAttribute('style')).toContain('flex: 1 0 152px');
  });
});

describe('G18 —— 统计卡区溢出指示（左缘《 / 右缘》），滑到头该侧消失', () => {
  it('⭐⭐ 初始（最左，右侧还有内容）⇒ 左缘《 不显示、右缘》 显示', () => {
    render(<StatCards cards={CARDS} testId="statGrid" />);
    const grid = screen.getByTestId('statGrid');
    stubScrollable(grid, { clientWidth: 1000, scrollWidth: 1130 });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(screen.getByTestId('statGrid-hint-left').getAttribute('data-show')).toBe('false');
    expect(screen.getByTestId('statGrid-hint-right').getAttribute('data-show')).toBe('true');
  });

  it('⭐⭐ 滚到**最右** ⇒ 左缘《 显示、右缘》 消失', () => {
    render(<StatCards cards={CARDS} testId="statGrid" />);
    const grid = screen.getByTestId('statGrid');
    const handle = stubScrollable(grid, { clientWidth: 1000, scrollWidth: 1130 });
    act(() => {
      handle.setScrollLeft(130); // = max
    });
    expect(screen.getByTestId('statGrid-hint-left').getAttribute('data-show')).toBe('true');
    expect(screen.getByTestId('statGrid-hint-right').getAttribute('data-show')).toBe('false');
  });

  it('⭐ 不溢出（scrollWidth == clientWidth）⇒ 两侧都不显示', () => {
    render(<StatCards cards={CARDS} testId="statGrid" />);
    const grid = screen.getByTestId('statGrid');
    stubScrollable(grid, { clientWidth: 1000, scrollWidth: 1000 });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(screen.getByTestId('statGrid-hint-left').getAttribute('data-show')).toBe('false');
    expect(screen.getByTestId('statGrid-hint-right').getAttribute('data-show')).toBe('false');
  });

  it('⭐ 箭头可点：按 0.8 × clientWidth 平滑滚动', () => {
    render(<StatCards cards={CARDS} testId="statGrid" />);
    const grid = screen.getByTestId('statGrid');
    const scrollBy = vi.fn();
    (grid as any).scrollBy = scrollBy;
    stubScrollable(grid, { clientWidth: 1000, scrollWidth: 1130 });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    fireEvent.click(screen.getByTestId('statGrid-hint-right'));
    expect(scrollBy).toHaveBeenCalledWith({ left: 800, behavior: 'smooth' });
  });

  it('⭐ 无障碍：`title` + `aria-label` 都有', () => {
    render(<StatCards cards={CARDS} testId="statGrid" />);
    expect(screen.getByTestId('statGrid-hint-left').getAttribute('title')).toBe('向左查看更多');
    expect(screen.getByTestId('statGrid-hint-right').getAttribute('aria-label')).toBe('向右查看更多');
  });

  it('⭐⭐ **两个统计卡区各自独立**判断溢出（任务中心 + Issue 工作台）', () => {
    render(
      <div>
        <StatCards cards={CARDS} testId="statGrid" />
        <StatCards cards={CARDS} testId="fbStats" />
      </div>,
    );
    // 任务中心不溢出、Issue 工作台溢出 ⇒ 各自结论不同
    stubScrollable(screen.getByTestId('statGrid'), { clientWidth: 1000, scrollWidth: 1000 });
    stubScrollable(screen.getByTestId('fbStats'), { clientWidth: 986, scrollWidth: 1130 });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(screen.getByTestId('statGrid-hint-right').getAttribute('data-show')).toBe('false');
    expect(screen.getByTestId('fbStats-hint-right').getAttribute('data-show')).toBe('true');
  });

  it('⭐ 渐隐遮罩随溢出指示一起开关（被裁的卡是「淡出」不是「被压住」）', () => {
    render(<StatCards cards={CARDS} testId="statGrid" />);
    const handle = stubScrollable(screen.getByTestId('statGrid'), { clientWidth: 1000, scrollWidth: 1130 });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(screen.getByTestId('statGrid-fade-right').getAttribute('data-on')).toBe('true');
    expect(screen.getByTestId('statGrid-fade-left').getAttribute('data-on')).toBe('false');
    act(() => {
      handle.setScrollLeft(130);
    });
    expect(screen.getByTestId('statGrid-fade-left').getAttribute('data-on')).toBe('true');
    expect(screen.getByTestId('statGrid-fade-right').getAttribute('data-on')).toBe('false');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G17 · 客户端不按域自行过滤
// ─────────────────────────────────────────────────────────────────────────────

describe('G17 —— 客户端不按域自行过滤（服务端给什么渲染什么）', () => {
  it('⭐⭐ 同一批服务端数据进来 ⇒ 条数与内容逐条一致（不丢 D1 / 私有 / 任何一条）', () => {
    const managed = [
      { publicNo: 'CL-1', title: 'D0 平台公共', remoteStatus: 'ready' },
      { publicNo: 'CL-2', title: 'D1 某 DAO 域', remoteStatus: 'ready' },
      { publicNo: 'CL-3', title: 'D2 仅创建者', remoteStatus: 'new' },
    ];
    const tasks = mergeUnifiedTasks({ scheduledTasks: [], executions: {}, queueItems: [], managedIssues: managed });
    expect(tasks).toHaveLength(managed.length);
    expect(tasks.map(t => t.id)).toEqual(managed.map(m => m.publicNo));
    expect(tasks.map(t => t.content)).toEqual(managed.map(m => m.title));
  });

  it('⭐ AST：口径层里**没有**按 daoId / visibility 过滤的判据', () => {
    const files = ['unifiedTask.ts', 'taskStats.ts'];
    const offenders: string[] = [];
    for (const file of files) {
      const source = stripSourceComments(readFileSync(join(TASK_CENTER_DIR, file), 'utf-8'));
      const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      const visit = (node: ts.Node) => {
        if (ts.isPropertyAccessExpression(node)) {
          const name = node.name.text;
          if (name === 'daoId' || name === 'visibility') offenders.push(`${file}: ${name}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 日历（修 off-by-one + 跨年 + 日期语义）
// ─────────────────────────────────────────────────────────────────────────────

describe('日历：月份网格（修 off-by-one / 跨年 bug）', () => {
  it('⭐⭐ 1 月的「上月填充」是**去年 12 月**（原 `:62` 会算出 `2026-00-xx`）', () => {
    const grid = buildMonthGrid(2026, 0); // 2026-01
    const prev = grid.filter(d => !d.inMonth && d.dateKey < '2026-01-01');
    expect(prev.length).toBeGreaterThan(0);
    for (const day of prev) {
      expect(day.dateKey).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(day.dateKey.startsWith('2025-12-')).toBe(true);
    }
  });

  it('⭐⭐ 12 月的「下月填充」是**次年 1 月**（跨年进位）', () => {
    const grid = buildMonthGrid(2026, 11);
    const next = grid.filter(d => d.dateKey > '2026-12-31');
    expect(next.length).toBeGreaterThan(0);
    for (const day of next) {
      expect(day.dateKey.startsWith('2027-01-')).toBe(true);
    }
  });

  it('⭐ 任何月份都没有非法日期（`00` 月 / `00` 日 / 超出当月的日号）', () => {
    for (let month = 0; month < 12; month += 1) {
      const grid = buildMonthGrid(2026, month);
      expect(grid).toHaveLength(42);
      for (const day of grid) {
        const [, m, d] = day.dateKey.split('-').map(Number);
        expect(m).toBeGreaterThanOrEqual(1);
        expect(m).toBeLessThanOrEqual(12);
        expect(d).toBeGreaterThanOrEqual(1);
        expect(d).toBeLessThanOrEqual(31);
        // 且这个日期真的存在（2 月 30 日之类算不出来）
        const parsed = new Date(day.dateKey + 'T00:00:00');
        expect(Number.isNaN(parsed.getTime())).toBe(false);
        expect(dateKeyOf(parsed)).toBe(day.dateKey);
      }
    }
  });

  it('⭐ 网格首格是周日、42 格（6 行）', () => {
    const grid = buildMonthGrid(2026, 10);
    expect(new Date(grid[0].dateKey + 'T00:00:00').getDay()).toBe(0);
    expect(grid).toHaveLength(42);
  });

  it('⭐ 月份导航跨年进位', () => {
    expect(navigateMonth(2026, 0, -1)).toEqual({ year: 2025, monthIndex: 11 });
    expect(navigateMonth(2026, 11, 1)).toEqual({ year: 2027, monthIndex: 0 });
  });
});

describe('日历：日期语义分三类（一次性 / 周期 / 托管）', () => {
  it('⭐ `onceAt`（`YYYY-MM-DD HH:mm` 空格格式）能被解析', () => {
    expect(parseDateKey('2026-11-16 09:00')).toBe('2026-11-16');
  });

  it('⭐ ISO 时间串按**本地**时区取日期', () => {
    const local = new Date(2026, 10, 16, 9, 0);
    expect(parseDateKey(local.toISOString())).toBe('2026-11-16');
  });

  it('⭐ 非法 / 空值 ⇒ `null`（不猜）', () => {
    expect(parseDateKey('')).toBeNull();
    expect(parseDateKey(null)).toBeNull();
    expect(parseDateKey('不是时间')).toBeNull();
  });

  it('⭐⭐ 托管承接单落 **`notBefore`**（计划开始跑的日期，不是被提出的日期）', () => {
    const task = managedToUnified({
      publicNo: 'CL-1',
      title: 't',
      autoManage: { mgMode: 'scheduled', notBefore: '2026-11-16 09:00' },
      managed: { status: 'queued' },
    });
    expect(resolveTaskDate(task)).toEqual({ dateKey: '2026-11-16', semantic: 'not-before' });
  });

  it('⭐ 一次性定时任务落 `onceAt`，周期任务落 `nextRun`', () => {
    const once: UnifiedTask = {
      ...managedToUnified({ publicNo: 'X', title: 'x' }),
      source: 'scheduled',
      onceAt: '2026-11-20 08:30',
      nextRun: '2026-11-25T00:00:00',
    };
    expect(resolveTaskDate(once)).toEqual({ dateKey: '2026-11-20', semantic: 'once' });

    const interval: UnifiedTask = {
      ...once,
      onceAt: undefined,
      nextRun: '2026-11-25T09:00:00',
    };
    expect(resolveTaskDate(interval)).toEqual({ dateKey: '2026-11-25', semantic: 'next-run' });
  });

  it('⭐ 无日期语义的任务**不进日历**（不硬塞到今天）', () => {
    const task: UnifiedTask = {
      ...managedToUnified({ publicNo: 'X', title: 'x' }),
      source: 'scheduled',
      onceAt: undefined,
      nextRun: undefined,
      startedAt: undefined,
      finishedAt: undefined,
    };
    expect(resolveTaskDate(task)).toBeNull();
    expect(groupTasksByDate([task])).toEqual({});
  });
});
