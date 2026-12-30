/**
 * `features/task-center/taskStats.ts` —— **统计的唯一出口**（plan 122 W6 / 设计底稿 §5① + §10.8.2）
 *
 * ## 铁律（plan 122 §1.1 第 9 条）
 *
 * > **统计只有一个出口**（`selectTaskStats`），三个视图共用同一数据源。
 *
 * ⇒ 页面里**任何**数字都必须来自这里；不许在组件里 `items.filter(...).length`。
 *
 * ## ⭐ 「今日完成」+「本周完成」合并成一张卡（用户 2026-11-15 批注原话）
 *
 * > 「**今日完成和本周完成合并到一个里面**」
 *
 * ⇒ 两个周期**同源、同一次聚合**（都来自执行记录的 `finishedAt`）⇒ 一张卡里两个数，
 *   **不拆两张**（拆开就会占两格、窄屏时被挤到第二行 —— 用户截图里的原始 bug）。
 *
 * ## ⚠️ React #185
 *
 * 与 `unifiedTask.ts` 同一条纪律：派生一律 `createSelector`，零现算数组。
 *
 * ## ⚠️ 托管承接单计入统一统计（设计底稿 §10.8.2）
 *
 * ⇒ 卡片副标题要写明「含托管承接单 N 条」，否则用户会以为那些是定时任务。
 * ⚠️ 但「发现 › 反馈」的统计**不因托管而减少** —— 托管只换执行者 ⇒ 两页口径不同、互不污染。
 *
 * @module features/task-center/taskStats
 */
import { createSelector } from '@reduxjs/toolkit';
import type { TaskExecution } from './taskCenter.thunks';
import type { CanonicalStatus, UnifiedKind, UnifiedSource, UnifiedTask } from './unifiedTask';
import { CANONICAL_STATUSES } from './unifiedTask';

/** 某一类任务（来源）的统计明细（plan 201 类别卡片 / 统计分卡共用，**唯一**出口）。 */
export interface SourceStats {
  /** 该类任务条数。 */
  total: number;
  /** 该类任务在各 canonical 状态的条数。 */
  byStatus: Record<CanonicalStatus, number>;
}

/** 空状态数表（每次新建，避免共享引用被改写）。 */
function emptyStatusCounts(): Record<CanonicalStatus, number> {
  const counts = {} as Record<CanonicalStatus, number>;
  for (const status of CANONICAL_STATUSES) counts[status] = 0;
  return counts;
}

/** 空类别统计（三类来源固定键集）。 */
function emptyBySource(): Record<UnifiedSource, SourceStats> {
  return {
    queue: { total: 0, byStatus: emptyStatusCounts() },
    scheduled: { total: 0, byStatus: emptyStatusCounts() },
    managed: { total: 0, byStatus: emptyStatusCounts() },
  };
}

/** 统计结果（**唯一**形状 —— 界面别另造一份）。 */
export interface TaskStats {
  /** 全部任务条数（含托管承接单）。 */
  total: number;
  /** 各 canonical 状态的条数（固定键集，直接可当 Map 用）。 */
  byStatus: Record<CanonicalStatus, number>;
  running: number;
  /** 排队 + 待触发（「在等」的口径）。 */
  waiting: number;
  done: number;
  failed: number;
  cancelled: number;

  // ── 执行记录维度（`task_executions`）────────────────────────────────
  /** 累计执行次数（执行记录条数）。 */
  runCount: number;
  /** 累计失败次数。 */
  failCount: number;
  /** ⭐ 今日完成（与 `doneWeek` **同源同聚合** —— 合并成一张卡）。 */
  doneToday: number;
  /** ⭐ 本周完成（周一为一周之首）。 */
  doneWeek: number;
  /** 成功率 = 完成 ÷（完成 + 失败）；无样本 ⇒ `null`（界面显示「—」，不是 0%）。 */
  successRate: number | null;
  /** 平均耗时（秒）；无样本 ⇒ `null`。 */
  avgDuration: number | null;

  // ── 分类维度 ────────────────────────────────────────────────────────
  byKind: Record<UnifiedKind, number>;
  /** 按执行人 Top（只统计有 `assigneeId` 的）。 */
  byAssignee: Array<{ assigneeId: string; count: number }>;

  // ── 类别维度（plan 201：队列作业 / 定时任务 / 托管承接单）────────────
  /** 按来源（类别）分统计 —— 类别卡片与统计分卡的**唯一**计数来源。 */
  bySource: Record<UnifiedSource, SourceStats>;

  // ── 托管维度 ────────────────────────────────────────────────────────
  /** 托管承接单条数（用于卡片副标题「含托管承接单 N 条」）。 */
  managedCount: number;
  /** 已完成 / 失败 / 待验收的托管承接单（**本机执行侧**口径）。 */
  managedByStatus: Record<CanonicalStatus, number>;
}

/** 空统计（无任务时的稳定引用）。 */
export const EMPTY_TASK_STATS: TaskStats = {
  total: 0,
  byStatus: {
    running: 0,
    queued: 0,
    scheduled: 0,
    pending: 0,
    verifying: 0,
    failed: 0,
    done: 0,
    cancelled: 0,
  },
  running: 0,
  waiting: 0,
  done: 0,
  failed: 0,
  cancelled: 0,
  runCount: 0,
  failCount: 0,
  doneToday: 0,
  doneWeek: 0,
  successRate: null,
  avgDuration: null,
  byKind: { once: 0, interval: 0, cron: 0, instant: 0 },
  byAssignee: [],
  bySource: emptyBySource(),
  managedCount: 0,
  managedByStatus: {
    running: 0,
    queued: 0,
    scheduled: 0,
    pending: 0,
    verifying: 0,
    failed: 0,
    done: 0,
    cancelled: 0,
  },
};

/** 一天的毫秒数。 */
const DAY_MS = 86_400_000;

function startOfDay(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

/** 本周起点（**周一**为一周之首，符合中文界面的「本周」直觉）。 */
function startOfWeek(now: Date): number {
  const day = now.getDay(); // 0=周日
  const offset = day === 0 ? 6 : day - 1; // 周一 ⇒ 0
  return startOfDay(now) - offset * DAY_MS;
}

/** 解析时间戳；非法值返回 `null`（**不猜**）。 */
function toTime(value?: string | null): number | null {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * 统计执行记录里的完成 / 失败次数（按 `finishedAt` 落在哪个窗口）。
 *
 * ⚠️ 只统计**已完成 / 已失败**的记录（`running` 不算完成 —— 否则「今日完成」会虚高）。
 */
export function countExecutions(
  executions: Record<string, TaskExecution[]> | undefined,
  now: Date,
): {
  runCount: number;
  failCount: number;
  doneToday: number;
  doneWeek: number;
  avgDuration: number | null;
} {
  const dayStart = startOfDay(now);
  const weekStart = startOfWeek(now);
  let runCount = 0;
  let failCount = 0;
  let doneToday = 0;
  let doneWeek = 0;
  let durationSum = 0;
  let durationCount = 0;

  if (!executions) {
    return { runCount, failCount, doneToday, doneWeek, avgDuration: null };
  }
  for (const taskId of Object.keys(executions)) {
    const list = executions[taskId];
    if (!Array.isArray(list)) continue;
    for (const exec of list) {
      runCount += 1;
      if (exec.status === 'failed') failCount += 1;
      if (
        typeof exec.durationSeconds === 'number' &&
        Number.isFinite(exec.durationSeconds) &&
        exec.durationSeconds >= 0
      ) {
        durationSum += exec.durationSeconds;
        durationCount += 1;
      }
      if (exec.status !== 'completed') continue;
      const finished = toTime(exec.finishedAt);
      if (finished === null) continue;
      // ⭐ 「今日 / 本周」两个窗口**同一次遍历**算出 ⇒ 真正同源同聚合
      if (finished >= dayStart) doneToday += 1;
      if (finished >= weekStart) doneWeek += 1;
    }
  }
  return {
    runCount,
    failCount,
    doneToday,
    doneWeek,
    avgDuration: durationCount > 0 ? durationSum / durationCount : null,
  };
}

/** 纯函数版统计（**唯一**计算实现 —— selector 与单测共用）。 */
export function computeTaskStats(
  tasks: UnifiedTask[],
  executions: Record<string, TaskExecution[]> | undefined,
  now: Date = new Date(),
): TaskStats {
  const byStatus: Record<CanonicalStatus, number> = {
    running: 0,
    queued: 0,
    scheduled: 0,
    pending: 0,
    verifying: 0,
    failed: 0,
    done: 0,
    cancelled: 0,
  };
  const byKind: Record<UnifiedKind, number> = { once: 0, interval: 0, cron: 0, instant: 0 };
  const managedByStatus: Record<CanonicalStatus, number> = { ...byStatus };
  const bySource = emptyBySource();
  const assigneeCounts = new Map<string, number>();
  let managedCount = 0;

  for (const task of tasks) {
    byStatus[task.status] += 1;
    byKind[task.kind] += 1;
    // ⭐ plan 201：类别维度与总览**同一次遍历** ⇒ 不可能与总数 / 状态数口径分叉
    const sourceStats = bySource[task.source];
    if (sourceStats) {
      sourceStats.total += 1;
      sourceStats.byStatus[task.status] += 1;
    }
    if (task.source === 'managed') {
      managedCount += 1;
      managedByStatus[task.status] += 1;
    }
    if (task.assigneeId) {
      assigneeCounts.set(task.assigneeId, (assigneeCounts.get(task.assigneeId) ?? 0) + 1);
    }
  }

  const exec = countExecutions(executions, now);
  const successBase = exec.runCount;
  const successRate =
    successBase > 0 ? Math.round(((successBase - exec.failCount) / successBase) * 100) : null;

  const byAssignee = Array.from(assigneeCounts.entries())
    .map(([assigneeId, count]) => ({ assigneeId, count }))
    .sort((a, b) => (b.count - a.count) || a.assigneeId.localeCompare(b.assigneeId))
    .slice(0, 5);

  return {
    total: tasks.length,
    byStatus,
    running: byStatus.running,
    // 「在等」= 排队中 + 待触发（含 `verifying`？不含 —— 待验收不是在等执行）
    waiting: byStatus.queued + byStatus.scheduled + byStatus.pending,
    done: byStatus.done,
    failed: byStatus.failed,
    cancelled: byStatus.cancelled,
    runCount: exec.runCount,
    failCount: exec.failCount,
    doneToday: exec.doneToday,
    doneWeek: exec.doneWeek,
    successRate,
    avgDuration: exec.avgDuration,
    byKind,
    byAssignee,
    bySource,
    managedCount,
    managedByStatus,
  };
}

/**
 * ⭐ 左栏「任务」角标口径 —— **与「运行中」统计卡同源**（同一个 canonical `running`）。
 *
 * ⚠️ 为什么不能直接在 App 里数 `taskQueue.items`：
 * - 队列项只是**三层之一**（定义层 / 运行时队列 / 托管承接单），只数队列会漏掉
 *   **正在跑的托管承接单**（真机 2026-12-11 截图：任务中心「运行中 1」而左栏无角标）；
 * - 且队列项会「覆盖」同一定时任务的定义层条目 ⇒ 各自数一遍会**重复计数**。
 * ⇒ 角标必须吃 `mergeUnifiedTasks` 的结果（与列表、统计卡同一批数据）。
 */
export function countRunningTasks(tasks: ReadonlyArray<UnifiedTask>): number {
  let n = 0;
  for (const task of tasks) {
    if (task.status === 'running') n += 1;
  }
  return n;
}

/**
 * ⭐⭐ **统计唯一出口**（页面里所有数字都从这里来）。
 *
 * 调用形状：`selectTaskStats(tasks, executions, nowMs)`。
 *
 * ⚠️ `nowMs` 作为第三个 input：调用方**把它量化到分钟**（`useStatsClock()`），
 *   否则每次渲染 `Date.now()` 都不同 ⇒ memo 永远 miss ⇒ 回到 React #185 的老路。
 */
export const selectTaskStats = createSelector(
  [
    (tasks: ReadonlyArray<UnifiedTask>) => tasks,
    (_tasks: ReadonlyArray<UnifiedTask>, executions: Record<string, TaskExecution[]> | undefined) =>
      executions,
    (_tasks: ReadonlyArray<UnifiedTask>, _executions: Record<string, TaskExecution[]> | undefined, nowMs: number) =>
      nowMs,
  ],
  (tasks, executions, nowMs) => computeTaskStats(tasks as UnifiedTask[], executions, new Date(nowMs)),
);

/** 一分钟的毫秒数（`nowMs` 量化粒度）。 */
export const STATS_CLOCK_TICK_MS = 60_000;

/**
 * 把当前时刻**量化到分钟**（统计 memo 的稳定 key）。
 *
 * ⚠️ 刻意不用定时器在组件里 tick：统计的「今日 / 本周」边界最多差 1 分钟即可，
 *   换来的是**引用稳定**（React #185 红线）。
 */
export function quantizeNow(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / STATS_CLOCK_TICK_MS) * STATS_CLOCK_TICK_MS;
}
