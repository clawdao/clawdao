/**
 * `extensions/dispatch-concurrency-host.ts` — v1.0.39 / plan 190 ③a'：
 * **派工的并发槽位 + 排队宿主**（进程内状态的可拆边界）。
 *
 * ## 为什么拆出来
 *
 * `dispatch-to-employee.ts` 在 plan 190 之后到了 **830 行**（> 800 硬门禁，CI 硬阻断）。
 * 按仓内纪律「**拆分而非豁免**」（plan 093 的做法）⇒ 把「**进程内的并发状态**」
 * 整块搬进本模块。
 *
 * ## 边界依据（coding-standards §1.1：按功能职责拆）
 *
 * | 模块 | 职责 |
 * |---|---|
 * | `dispatch-concurrency-host.ts`（本文件） | **进程内状态**：在途槽位、排队队列、每个员工的并发上限 |
 * | `dispatch-to-employee.ts` | **闸门决策**：谁能派、派给谁、在哪执行、怎么回话 |
 *
 * ⇒ 两者是「**状态** vs **决策**」，不是「按行数切」⇒ 换一次实现不用动另一个。
 *
 * ## ⚠️ 既有 import 面必须不破
 *
 * `pi-runtime.ts` 与既有测试都从 `dispatch-to-employee.ts` import
 * `cancelQueuedDispatch` / `__resetDispatchState` / `__listQueuedDispatches`
 * / `DEFAULT_MAX_CONCURRENT` ⇒ 本文件导出它们，`dispatch-to-employee.ts`
 * **继续 re-export** ⇒ 既有引用面一行不用改。
 *
 * @module server/extensions/dispatch-concurrency-host
 */

import {
  createSlotTable,
  inflightOf as slotInflightOf,
  acquireSlot as slotAcquire,
  releaseSlot as slotRelease,
} from './dispatch-slots';
import { createDispatchQueue } from './dispatch-queue';
// ⭐⭐⭐ v1.0.39 / plan 190 ③d —— **派工墙钟预算**（排队上限的唯一真值）。
import { readDispatchWallMs } from './dispatch-deadline';

/** 并发上限的默认值（用户 2026-10-25 拍板：CEO=4 / 成员=2 / 兜底=1）。 */
export const DEFAULT_MAX_CONCURRENT = {
  director: 4,
  member: 2,
  fallback: 1,
} as const;

/**
 * ⭐⭐⭐ v1.0.37 / plan 147 —— 在途槽位**按派工 id 记账**（不是纯计数）。
 *
 * ⚠️ **为什么不能只是计数**：取代会让某一单**提前**释放槽位（它马上要被停掉，
 *   不该再占着并发额度），而它自己的 `onSettled` 之后**还会再释放一次**
 *   ⇒ 纯计数会被**释放两次** ⇒ 别的在途单被「白吃」一个槽位
 *   ⇒ 并发上限形同虚设（真机 2026-11-24 的教训：宁可账目精确，不要虚高）。
 *
 * ⇒ 槽位归属于**具体派工 id** ⇒ 释放是**幂等**的（释放两次 = 释放一次）。
 *
 * ⭐ 记账本身抽进 `dispatch-slots.ts`（可注入 ⇒ 可行为级断言）。
 */
const inFlight = createSlotTable();

/** 该员工此刻占着几个槽位。 */
export function inflightOf(id: string): number {
  return slotInflightOf(inFlight, id);
}

/** 占一个槽位（按派工 id ⇒ 幂等）。 */
export function acquireSlot(id: string, dispatchId: string): void {
  slotAcquire(inFlight, id, dispatchId);
}

/** 释放一个槽位（按派工 id ⇒ 幂等）。 */
export function releaseSlot(id: string, dispatchId: string): void {
  slotRelease(inFlight, id, dispatchId);
}

/**
 * ⭐⭐⭐ v1.0.39 / plan 177 —— **员工级排队**（满员不拒任务、不阻塞 CEO 回合）。
 *
 * ⚠️ 队列是**进程内**的：sidecar 重启 ⇒ 排队中的单如实标失败
 *   （`listActiveDispatches` 对落盘的 `queued` 也做同样处理）。
 *
 * ⭐⭐⭐ v1.0.39 / plan 190 ③d —— **排队也有上限**（`maxWaitMs` 现读 env）。
 *
 *   ⚠️ 为什么排队也要上限：排队**没有上限也没有过期** ⇒ 一串慢派工会无限期堆着，
 *   任务列表里永远挂着「排队中」，用户以为它在跑。
 *   ⇒ 等超过墙钟预算还没启动 ⇒ 放弃它（并如实告诉 CEO「**根本没开始**」）。
 */
const dispatchQueue = createDispatchQueue({
  maxWaitMs: () => readDispatchWallMs(),
});

/** 每个员工最近一次算出来的并发上限（`drain` 时要用）。 */
const capByEmployee = new Map<string, number>();

/** 该员工的并发上限（没记录 ⇒ 成员默认值）。 */
function capOf(employeeId: string): number {
  return capByEmployee.get(employeeId) ?? DEFAULT_MAX_CONCURRENT.member;
}

/** 记下该员工这一轮的并发上限（派工受理时调）。 */
export function setEmployeeCap(employeeId: string, cap: number): void {
  capByEmployee.set(employeeId, cap);
}

/** 有空位就把该员工排队的单启动掉（结算后调用）。 */
export function drainQueue(employeeId: string): void {
  dispatchQueue.drain(employeeId, {
    cap: capOf(employeeId),
    inflightOf: () => inflightOf(employeeId),
  });
}

/** 测试 seam：清空在途计数。 */
export function __resetDispatchState(): void {
  inFlight.clear();
  dispatchQueue.clear();
  capByEmployee.clear();
}

/** 测试 / 诊断用：当前排队中的单。 */
export function __listQueuedDispatches() {
  return dispatchQueue.list();
}

/**
 * ⭐⭐⭐ v1.0.39 / plan 190 ③d —— 测试 seam：**排队上限现读什么**。
 *
 * ⚠️ 为什么需要：源码里「有没有 `maxWaitMs` 字样」**证明不了**上限真接上了
 *   （把它改成 `undefined` 字面量断言照样绿）⇒ 必须能**行为级**地问出来：
 *   「你这个队列现在到底等多久就过期？」
 */
export function __queueMaxWaitMs(): number | null {
  return dispatchQueue.maxWaitMs();
}

/** ⭐⭐⭐ plan 177 —— 取消一个**还在排队**的单（取代 / CEO 取消都走这里）。 */
export function cancelQueuedDispatch(dispatchId: string): boolean {
  return dispatchQueue.cancel(dispatchId);
}

/** 入队一单（满员时用）。 */
export function enqueueDispatch(entry: {
  dispatchId: string;
  employeeId: string;
  launch: () => void;
  onExpire?: () => void;
}): number {
  return dispatchQueue.enqueue(entry);
}
