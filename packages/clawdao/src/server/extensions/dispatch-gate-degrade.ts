/**
 * src/server/extensions/dispatch-gate-degrade.ts — CL-3：**派工失败时的「闸门降级」**。
 *
 * ## 为什么需要这个降级路径（真机事故）
 *
 * `dispatched` 在 `dispatch-to-employee.ts` 里是**派工受理时**就置位的 ——
 * 那一刻员工会话**还没真正建起来**。如果员工会话随后的创建 / 落盘失败
 * （真机：Windows 上 `sessions\employee:<owner>:<sid>.jsonl` 文件名非法 ⇒ ENOENT），
 * `dispatched` 却仍然是 `true` ⇒ 「产出收权闸」继续生效
 * ⇒ **CEO 想写一份诊断文档都被拦**（每回合最多拦 3 次，且每回合重置后又是 3 次
 * ⇒ 用户看到的是「这台机器上 CEO 什么文件都写不出来」）。
 *
 * ⇒ 派工**实际**失败（不是「被取代」、不是「排队中」）时把交付权还回去：
 * 闸门的目的是「别重复劳动」，不是「派工失败后禁止动手」。
 *
 * ## 为什么单独一个模块（而不是写在 `dispatch-async.ts` 里）
 *
 * ⭐ `dispatch-async.ts` 已经 795 行，贴着 `coding-standards §1` 的 800 行硬阈值。
 * 把这段（含理由注释）塞回去 = 直接把文件推过 CI 硬阻断。
 * ⇒ 按「功能职责边界」拆出来（§1）：本模块**纯判定 + 一次副作用调用**，
 *   不持有任何状态，快照由调用方注入 ⇒ 可直接单测（不必起会话）。
 *
 * @module server/extensions/dispatch-gate-degrade
 */

import { revokeDispatched } from './dispatch-state';

/** 判定所需的最小快照形状（只读两个字段 ⇒ 不依赖 `dispatch-async` 的内部类型）。 */
export interface InflightSnapshotLike {
  dispatchId: string;
  sessionKey: string;
}

/** 派工结果里与本判定相关的三个字段。 */
export interface DegradableReport {
  ok: boolean;
  /** 被更新的一单取代（CEO 自己派新的 ⇒ 预期结果，不算失败）。 */
  superseded?: boolean;
  /** 排队中（还没跑 ⇒ 也不算失败）。 */
  queued?: boolean;
}

/**
 * 这个会话上还有**别的**在途派工吗？
 *
 * 用途：派工失败时决定「要不要交还交付权」——
 * 同会话若还有别的单在跑，收权是对的（产出归员工）；没有在途单才交还。
 *
 * @param inflight 在途快照（调用方传 `_inflight.values()`）
 * @param sessionKey 发起派工的 CEO 会话
 * @param exceptDispatchId 正在结算的这一单（不计入）
 */
export function inflightCountOf(
  inflight: Iterable<InflightSnapshotLike>,
  sessionKey: string,
  exceptDispatchId?: string,
): number {
  let n = 0;
  for (const snapshot of inflight) {
    if (exceptDispatchId && snapshot.dispatchId === exceptDispatchId) continue;
    if (snapshot.sessionKey === sessionKey) n += 1;
  }
  return n;
}

/**
 * 这次派工结算算不算「**实际失败**」？
 *
 * ⭐ 三种「不算失败」：成功 / 被取代（有更新的一单在跑）/ 排队中（还没跑）。
 * 把判据单独抽出来 ⇒ 可单测，且与 `maybeRevokeDeliveryGate` 共用**同一份**定义。
 */
export function isActualDispatchFailure(report: DegradableReport): boolean {
  return !report.ok && !report.superseded && !report.queued;
}

/**
 * 派工**实际失败**且该会话已无其它在途单 ⇒ 交还交付权（撤回 `dispatched`）。
 *
 * ⚠️ 只撤 `dispatched`，**不动** `attempted`（本回合确实尝试过派工，
 *   不能因为失败就把 CEO 关回「先派工闸」里 —— 那正是 fix-42 修过的死循环）。
 *
 * @returns 是否真的做了降级（便于调用方 / 单测断言）
 */
export function maybeRevokeDeliveryGate(opts: {
  sessionKey: string;
  dispatchId: string;
  report: DegradableReport;
  inflight: Iterable<InflightSnapshotLike>;
}): boolean {
  if (!isActualDispatchFailure(opts.report)) return false;
  if (inflightCountOf(opts.inflight, opts.sessionKey, opts.dispatchId) !== 0) return false;
  revokeDispatched(opts.sessionKey);
  console.log(
    `[dispatch-async] 派工失败 ⇒ 交还交付权（revoke dispatched）：${opts.sessionKey}`,
  );
  return true;
}
