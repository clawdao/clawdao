/**
 * `features/task-center/calendarModel.ts` —— 日历的**日期语义层**（plan 122 W6 / 设计底稿 §5②）
 *
 * ## 为什么日期要单独一层
 *
 * 日历只认「有日期语义」的任务，而三类任务/四种来源的日期语义**完全不同**：
 *
 * | 来源 | 落点字段 | 语义 |
 * |---|---|---|
 * | 定时任务（一次性） | `onceAt` | **计划执行日** |
 * | 定时任务（间隔/循环） | `nextRun` | **下次触发日** |
 * | 运行时队列任务 | `startedAt` / `createdAt` | **实际开跑日** |
 * | ⭐ 托管承接单 | `notBefore` | **计划开始跑的时刻**（**不是**「被提出的日子」） |
 *
 * ⇒ 组件里**不许**自己猜日期；一律走 `dateOfTask()`。
 *   否则同一天的两类条目会被误读成同一件事。
 *
 * ## ⚠️ 修掉的两个既有 bug（原 `CalendarView.tsx:62`）
 *
 * 1. **月份 off-by-one**：上月填充用 `String(viewMonth).padStart(2,'0')`，
 *    而 `viewMonth` 是 0-indexed ⇒ 1 月时算出 `2026-00-xx`（**非法月份**）；
 * 2. **跨年不减年**：1 月的「上月填充」还是当年 ⇒ 填出 `2026-12-31` 这种**未来日期**。
 *
 * ⇒ 现在所有日期串统一走 `formatDateKey(year, monthIndex, day)`（**唯一**格式化入口），
 *   跨月/跨年一律先算成真实 `Date` 再格式化。
 *
 * @module features/task-center/calendarModel
 */
import type { UnifiedTask } from './unifiedTask';

/** 日期键 `YYYY-MM-DD`（**唯一**格式，本地时区）。 */
export function formatDateKey(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** 日期键 `YYYY-MM-DD`（从 `Date`）。 */
export function dateKeyOf(date: Date): string {
  return formatDateKey(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * 解析一个任务时间串 ⇒ `YYYY-MM-DD`。
 *
 * ⚠️ 支持两种**真实格式**（设计底稿 §5② 第 1 条点名要统一）：
 * - `YYYY-MM-DD HH:mm`（DB 里 `onceAt` 的格式）—— `new Date()` 在 Safari 里解析不了
 *   （不认空格分隔）⇒ **必须**手动拆；
 * - ISO 8601（`nextRun` / 本地执行态）。
 * 解析不出来 ⇒ `null`（**不猜**，宁可日历上没有这一天）。
 */
export function parseDateKey(value?: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // ① `YYYY-MM-DD[ HH:mm[:ss]]`（无可用于 `Date` 解析的可靠语义 ⇒ 手动切）
  const simple = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(trimmed);
  if (simple) return `${simple[1]}-${simple[2]}-${simple[3]}`;
  // ② 其它（带时区的 ISO）⇒ 交给 `Date`，但**按本地时区**取日期（用户看的是本地日历）
  const t = new Date(trimmed).getTime();
  if (!Number.isFinite(t)) return null;
  return dateKeyOf(new Date(t));
}

/** 日期语义（图例要区分）。 */
export type DateSemantic = 'once' | 'next-run' | 'started' | 'not-before';

/** 图例说明（**界面直接用这一份** —— 文案不许各写一套）。 */
export const DATE_SEMANTIC_LEGEND: Array<{ key: DateSemantic; label: string; description: string }> = [
  { key: 'once', label: '一次性任务', description: '计划执行日' },
  { key: 'next-run', label: '间隔 / 循环任务', description: '下次触发日' },
  { key: 'started', label: '运行时作业', description: '实际开跑日' },
  { key: 'not-before', label: '托管承接单', description: '计划开始跑的日期（不是被提出的日期）' },
];

/**
 * 一个任务在日历上落在哪一天、按什么语义。
 *
 * 优先级（同一任务可能同时有多个字段，取**最贴合「什么时候会发生」**的那个）：
 * 1. 托管承接单 ⇒ `notBefore`（排期时刻；没有排期则 `managed.startedAt`）
 * 2. 一次性定时任务 ⇒ `onceAt`
 * 3. 间隔 / 循环 ⇒ `nextRun`
 * 4. 运行时 ⇒ `startedAt`（没有则 `finishedAt`）
 */
export function resolveTaskDate(task: UnifiedTask): { dateKey: string; semantic: DateSemantic } | null {
  if (task.source === 'managed') {
    const notBefore = parseDateKey(task.notBefore);
    if (notBefore) return { dateKey: notBefore, semantic: 'not-before' };
    const started = parseDateKey(task.managed?.startedAt ?? task.startedAt);
    if (started) return { dateKey: started, semantic: 'started' };
    return null;
  }
  if (task.onceAt) {
    const key = parseDateKey(task.onceAt);
    if (key) return { dateKey: key, semantic: 'once' };
  }
  if (task.nextRun) {
    const key = parseDateKey(task.nextRun);
    if (key) return { dateKey: key, semantic: 'next-run' };
  }
  const started = parseDateKey(task.startedAt ?? task.finishedAt);
  if (started) return { dateKey: started, semantic: 'started' };
  return null;
}

/** 按日期分组（`YYYY-MM-DD` → 任务列表）。 */
export function groupTasksByDate(tasks: ReadonlyArray<UnifiedTask>): Record<string, UnifiedTask[]> {
  const map: Record<string, UnifiedTask[]> = {};
  for (const task of tasks) {
    const resolved = resolveTaskDate(task);
    if (!resolved) continue;
    (map[resolved.dateKey] ||= []).push(task);
  }
  return map;
}

/** 日历格子里的一天。 */
export interface CalendarDay {
  /** 这个格子代表哪一天（`YYYY-MM-DD`）。 */
  dateKey: string;
  /** 日号（1~31）。 */
  day: number;
  /** 是否属于当前展示月（上月/下月填充格为 `false`）。 */
  inMonth: boolean;
}

/**
 * 生成月份网格（**42 格 = 6 行 × 7 列**，周日为首）。
 *
 * ⚠️ 这是原 `CalendarView.tsx:52-84` 那段的重写：所有日期都先算成真实 `Date`，
 *   再由 `dateKeyOf()` 格式化 ⇒ off-by-one 与跨年 bug **在结构上不可能复现**。
 */
export function buildMonthGrid(year: number, monthIndex: number): CalendarDay[] {
  const firstOfMonth = new Date(year, monthIndex, 1);
  const startWeekday = firstOfMonth.getDay(); // 0 = 周日
  const gridStart = new Date(year, monthIndex, 1 - startWeekday);

  const days: CalendarDay[] = [];
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    days.push({
      dateKey: dateKeyOf(d),
      day: d.getDate(),
      inMonth: d.getMonth() === monthIndex && d.getFullYear() === year,
    });
  }
  return days;
}

/** 月份导航（±1 月，**跨年自动进位**）。 */
export function navigateMonth(
  year: number,
  monthIndex: number,
  delta: number,
): { year: number; monthIndex: number } {
  const base = new Date(year, monthIndex + delta, 1);
  return { year: base.getFullYear(), monthIndex: base.getMonth() };
}
