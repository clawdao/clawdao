/**
 * `features/task-center/scheduleTruth.ts` —— 定时任务卡片的**时间线事实**（v1.0.36 / plan 138）
 *
 * ## 为什么要有这一层
 *
 * 真机取证（2026-11-21 · 打包版 ClawDao）：
 *
 * - `每日科技图文简报`（cron `0 6 * * *`）的 `scheduled_tasks.next_run` 在
 *   **执行完成之前**一直是上一轮遗留的值 `2026-11-21 06:00`；
 * - 而它这一轮**实际是 12:14 才开始跑**（06:00 的触发被推迟了 6 小时）。
 * - ⇒ 卡片上「下次 11/21 06:00」+「运行中」被用户读成「**从 06:00 跑到现在还没结束**」。
 *
 * 两个事实同时错位：
 *
 * 1. **运行中的任务不显示「本次开始于」** ⇒ 用户无从判断它跑了多久；
 * 2. **运行中显示的 `next_run` 是过期值** ⇒ 它其实是「上一轮的遗留排期」，
 *    不是「下次」。
 *
 * ⇒ 本模块只做一件事：**把这两个事实算清楚，交给界面如实显示**。
 * 纯函数（无 React、无 IO）⇒ 可直接单测。
 *
 * @module features/task-center/scheduleTruth
 */
import type { UnifiedTask } from './unifiedTask';

/** 卡片要如实显示的三条时间线事实。 */
export interface ScheduleTruth {
  /** 运行中：本次执行的开始时刻（ISO）—— 有它才能回答「跑了多久」。 */
  runningStartedAt?: string;
  /** 运行中：已跑多久（人话，如「42 分钟」「1 小时 12 分」）。 */
  elapsedText?: string;
  /** 逾期：计划时刻已过、却还没开始跑，逾期多久（人话）。 */
  overdueText?: string;
  /**
   * `next_run` 是**过期值**（运行中且已过点）⇒ 界面**不得**把它标成「下次」。
   *
   * ⭐ 判据只认「是否已过点」，不认「当前是不是 running」——
   *   这样无论 `next_run` 是在**派工时**推进（未来值）还是在**完成时**推进
   *   （遗留的过期值），界面都不会说错话。
   */
  nextRunIsStale: boolean;
}

/** 解析 ISO 时刻；非法 / 缺失 ⇒ `null`（不抛）。 */
function parseMs(iso: string | undefined | null): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 人话时长：`0~59 秒` ⇒ 「N 秒」；`1~59 分` ⇒ 「N 分钟」；`≥1 小时` ⇒ 「N 小时 M 分」。
 *
 * ⚠️ 负数（时钟回拨）夹到 0 —— 不显示「-3 分钟」这种鬼话。
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) return '';
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes > 0 ? `${hours} 小时 ${restMinutes} 分` : `${hours} 小时`;
}

/**
 * 算出这条任务在**时间线**上该如实显示什么。
 *
 * @param task   三层合并后的统一任务
 * @param nowMs  当前时刻（毫秒）—— 由调用方注入，便于测试用假时钟
 */
export function computeScheduleTruth(task: UnifiedTask, nowMs: number): ScheduleTruth {
  const nextRunMs = parseMs(task.nextRun);
  const nextRunIsStale = nextRunMs !== null && nextRunMs <= nowMs;

  const truth: ScheduleTruth = { nextRunIsStale };

  if (task.status === 'running') {
    const startedMs = parseMs(task.startedAt);
    if (startedMs !== null) {
      truth.runningStartedAt = task.startedAt;
      truth.elapsedText = formatDuration(nowMs - startedMs);
    }
    return truth;
  }

  // 不在跑 + 排期已过点 ⇒ **逾期未执行**（用户最需要看见的信号）。
  //
  // ⚠️ 终态排除：`done` / `failed` / `cancelled` 的任务**已经跑过了**，
  //   它的 `next_run` 只是一个**历史时刻**（`once` 型更是永远留在过去）
  //   ⇒ 拿它算「逾期」是误报。
  const isTerminal = task.status === 'done' || task.status === 'failed' || task.status === 'cancelled';
  if (!isTerminal && nextRunMs !== null && nextRunMs <= nowMs) {
    truth.overdueText = formatDuration(nowMs - nextRunMs);
  }

  return truth;
}
