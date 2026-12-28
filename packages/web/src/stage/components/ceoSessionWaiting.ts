/**
 * `ceoSessionWaiting.ts` —— 右栏 CEO 会话行的「**已派工、等员工回报**」状态。
 *
 * ⭐ v1.0.38（用户 2026-12-09 截图反馈）
 *
 * ## 要解决的
 *
 * 右栏「会话」Tab 里，CEO 会话行长得**一模一样** —— 用户扫一眼分不清
 * 「这条还在等员工回报」和「这条早就结束了」。
 * ⇒ 现在等派工的会话行有**琥珀色 chip + 琥珀色行底色**。
 *
 * ## 单一机制（不许在这里另写一份判据）
 *
 * - 「在途」的**唯一口径** = `isRunningDispatch`（`running` + `queued`）
 *   ⇒ 本模块**不**判断 `status`，而是调用既有的
 *   `selectWaitingDispatchesForSession`（v1.0.36 / plan 146）。
 * - 「CEO 会话 id ⇒ 会话 key」的**唯一口径** = `toCeoSessionKey`
 *   （`services/session/sessionIdentity.ts`）⇒ 与主聊天区那条
 *   「⏳ 正在等待 Zuckerberg 完成派工」用的是**同一个 key**。
 * - 数据源**只有一处** = `dispatch.items`（sidecar 事件投影）⇒
 *   派工回报到达（`dispatch.completed`）后状态收敛 ⇒ chip **自动消失**，
 *   不需要额外轮询、也不存在「只存在于组件内存」的临时状态。
 *
 * @module stage/components/ceoSessionWaiting
 */

import {
  selectWaitingDispatchesForSession,
  type DispatchItem,
  type DispatchState,
} from '../../store/slices/dispatch.slice';
import { toCeoSessionKey } from '../../services/session/sessionIdentity';

/**
 * 徽章文案（**全站统一口径**）。
 *
 * ⭐ 刻意**不叫**「运行中」—— 那是 CEO 本轮正在跑（蓝色徽章）的语义，
 *   两者的含义必须一眼可分（蓝 = 在跑，琥珀 = 在等）。
 */
export const WAITING_DISPATCH_BADGE_LABEL = '等待回报';

/** 一个在途派工的**展示信息**（组件只认这个，不认整个 dispatch 行）。 */
export interface WaitingDispatchInfo {
  /** 员工名（空则回落 employeeId）。 */
  employeeName: string;
  /** 派工开始时刻（ISO）—— tooltip 里显示「几点开始等的」。 */
  startedAt?: string;
}

/**
 * 把 `dispatch.items` 按 **CEO 会话 key** 分组（只收**在途**派工）。
 *
 * ⚠️ 返回的 Map 以 `toCeoSessionKey(ceoSessionId)` 为键 ⇒ 调用方拿
 *   同一个 key 就能查到（键的构造**只有一处**）。
 */
export function buildWaitingDispatchMap(
  ceoSessionIds: readonly string[],
  dispatchItems: readonly DispatchItem[] | null | undefined,
): Map<string, WaitingDispatchInfo[]> {
  const out = new Map<string, WaitingDispatchInfo[]>();
  if (!ceoSessionIds.length || !dispatchItems?.length) return out;
  // 复用既有 selector（内部走 `isRunningDispatch`）⇒ 不另写一份判据。
  const state = {
    dispatch: { items: dispatchItems, loading: false } as DispatchState,
  };
  for (const id of ceoSessionIds) {
    const key = toCeoSessionKey(id);
    const waiting = selectWaitingDispatchesForSession(state, key);
    if (waiting.length === 0) continue;
    out.set(
      key,
      waiting.map((d) => ({
        employeeName: d.employeeName || d.employeeId || '员工',
        startedAt: d.startedAt,
      })),
    );
  }
  return out;
}

/** 派工开始时刻 → 「12/9 18:15」（本机时区；解析失败 ⇒ 空串）。 */
export function formatWaitingStartedAt(startedAt: string | undefined): string {
  if (!startedAt) return '';
  const t = Date.parse(startedAt);
  if (Number.isNaN(t)) return '';
  return new Date(t).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * chip 的 tooltip 文案：
 * - 单单：`等待 Zuckerberg 完成派工 · 12/9 18:15`
 * - 多单：`等待 2 位员工完成派工：Zuckerberg、某某`
 */
export function waitingDispatchTooltip(
  infos: readonly WaitingDispatchInfo[] | null | undefined,
): string {
  if (!infos || infos.length === 0) return '';
  if (infos.length === 1) {
    const name = infos[0].employeeName;
    const at = formatWaitingStartedAt(infos[0].startedAt);
    return at ? `等待 ${name} 完成派工 · ${at}` : `等待 ${name} 完成派工`;
  }
  const names = infos.map((i) => i.employeeName).join('、');
  return `等待 ${infos.length} 位员工完成派工：${names}`;
}
