/**
 * `features/feedback/workbenchStats.ts` —— **Issue 工作台的统计**（plan 122 W5 / 设计底稿 §10.8.2）
 *
 * ## 与任务中心统计的关系
 *
 * ⚠️ **两页口径不同、互不污染**（设计底稿 §10.8.2）：
 * - 任务中心统计 = **本机执行侧**（执行记录 / 队列 / 托管执行态）；
 * - Issue 工作台统计 = **远端 issue 队列**（待分诊 / 可认领 / 已托管 / 首响）。
 * ⇒ 托管**只换执行者**，条目仍在反馈队列里 ⇒ 工作台的统计**不因托管而减少**。
 *
 * ## ⚠️ React #185
 *
 * 派生一律 `createSelector`（与 `task-center/taskStats.ts` 同一纪律）。
 *
 * ## ⚠️ 不复制判据（G10）
 *
 * 统计里的「可认领（人）」只数 `humanClaimable === true` 的条目（**服务端算的**），
 * 客户端不按 type 推断。
 *
 * @module features/feedback/workbenchStats
 */
import { createSelector } from '@reduxjs/toolkit';
import type { FeedbackIssue } from './types';

/** 工作台统计。 */
export interface WorkbenchStats {
  /** issue 总数（当前作用域）。 */
  total: number;
  /** 门①：可认领（人）—— 只数服务端 `humanClaimable === true`。 */
  humanClaimable: number;
  /** 门②：ClawDao 能接 —— 只数服务端 `claimable === true`。 */
  agentClaimable: number;
  /** 已托管（服务端托管事实 `mgEnabled` / `srv`）。 */
  managed: number;
  /** 待分诊（`status === 'new'`）。 */
  pendingTriage: number;
  /** 私有 issue 条数（作用域 = 全部时也有意义：标出自己有几条私有单）。 */
  privateCount: number;
  /**
   * ⭐ v1.0.38 / plan 175 —— **已排期**（服务端 `mgMode='scheduled'` + `notBefore`）。
   *
   * ⚠️ 只**数**服务端给了排期的条目 —— 客户端**不判断**到点没到点（S3）。
   */
  scheduledCount: number;
  /** ⭐ 已下发但还没终态（服务端给了 `dispatchedAt`）。 */
  dispatchedCount: number;
  /** ⭐ 已下发、还没开始跑（`mgEnabled` 但没有 `dispatchedAt`）。 */
  pendingDispatchCount: number;
  /** ⭐ 服务端已结算（`terminalAt` 有值）。 */
  terminalCount: number;
  /** 平均首响（分钟）；无样本 ⇒ `null`（显示「—」）。 */
  avgFirstResponseMinutes: number | null;
  /** 本地执行中（⚠️ 只有本机执行侧知道，拿不到就不数 —— 不伪造）。 */
  localRunning: number;
}

/** 空统计（稳定引用）。 */
export const EMPTY_WORKBENCH_STATS: WorkbenchStats = {
  total: 0,
  humanClaimable: 0,
  agentClaimable: 0,
  managed: 0,
  pendingTriage: 0,
  privateCount: 0,
  scheduledCount: 0,
  dispatchedCount: 0,
  pendingDispatchCount: 0,
  terminalCount: 0,
  avgFirstResponseMinutes: null,
  localRunning: 0,
};

/** 是否已托管（服务端事实；`autoManage.mgEnabled` 与 `srv` 任一为真）。 */
export function isManagedIssue(issue: FeedbackIssue): boolean {
  return issue.autoManage?.mgEnabled === true || issue.srv === true;
}

/** 纯函数版（selector 与单测共用同一实现）。 */
export function computeWorkbenchStats(
  items: ReadonlyArray<FeedbackIssue>,
  now: Date = new Date(),
): WorkbenchStats {
  let humanClaimable = 0;
  let agentClaimable = 0;
  let managed = 0;
  let pendingTriage = 0;
  let privateCount = 0;
  let scheduledCount = 0;
  let dispatchedCount = 0;
  let pendingDispatchCount = 0;
  let terminalCount = 0;
  let firstResponseSum = 0;
  let firstResponseCount = 0;

  for (const issue of items) {
    if (issue.humanClaimable === true) humanClaimable += 1;
    if (issue.claimable === true) agentClaimable += 1;
    if (isManagedIssue(issue)) managed += 1;
    if (issue.status === 'new') pendingTriage += 1;
    if (issue.visibility === 'private') privateCount += 1;
    // ── ⭐ plan 175 —— 托管四态（**只数服务端给的事实**，不自己判「到点没到点」）──
    const auto = issue.autoManage;
    const terminal = Boolean(auto?.terminalAt);
    if (terminal) terminalCount += 1;
    if (auto?.mgMode === 'scheduled' && auto?.notBefore) scheduledCount += 1;
    if (auto?.dispatchedAt && !terminal) dispatchedCount += 1;
    if (auto?.mgEnabled === true && !auto?.dispatchedAt && !terminal) pendingDispatchCount += 1;
    if (issue.firstResponseAt) {
      const created = issue.createdAt ? new Date(issue.createdAt).getTime() : NaN;
      const responded = new Date(issue.firstResponseAt).getTime();
      if (Number.isFinite(created) && Number.isFinite(responded) && responded >= created) {
        firstResponseSum += (responded - created) / 60_000;
        firstResponseCount += 1;
      }
    }
  }

  return {
    total: items.length,
    humanClaimable,
    agentClaimable,
    managed,
    pendingTriage,
    privateCount,
    scheduledCount,
    dispatchedCount,
    pendingDispatchCount,
    terminalCount,
    avgFirstResponseMinutes:
      firstResponseCount > 0 ? firstResponseSum / firstResponseCount : null,
    // ⚠️ 本地执行中**不在此处数**：它来自 sidecar（本机执行侧），调用方有数据才覆盖
    localRunning: 0,
  };
}

/** ⭐ memo 化的统计出口（`nowMs` 量化到分钟 ⇒ 引用稳定）。 */
export const selectWorkbenchStats = createSelector(
  [(items: ReadonlyArray<FeedbackIssue>) => items, (_items: ReadonlyArray<FeedbackIssue>, nowMs: number) => nowMs],
  (items, nowMs) => computeWorkbenchStats(items, new Date(nowMs)),
);
