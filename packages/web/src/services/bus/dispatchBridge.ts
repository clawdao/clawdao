/**
 * `services/bus/dispatchBridge.ts` —— **派工开始事件** → 派工列表。
 *
 * ⭐ v1.0.33 / fix-52：sidecar 在 `startAsyncDispatch` 时发
 * `dispatch.started`（`dispatch-async.ts` 是唯一真相源）。本桥把它落进
 * `dispatch.slice`，任务 Tab 立刻出现「进行中」条目。
 *
 * ⚠️ 完成事件不在这里：`dispatchReportBridge` 已经处理
 *   `dispatch.completed`（它同时负责往 CEO 会话插一条「员工回报」），
 *   并在那里顺手收敛本列表的状态 ⇒ 同一帧只走一条路径。
 *
 * @module services/bus/dispatchBridge
 */

import { store } from '../../store';
import { dispatchStarted } from '../../store/slices/dispatch.slice';
import type { DispatchItem } from '../../store/slices/dispatch.slice';

/** 事件类型名（与 sidecar `DISPATCH_STARTED_EVENT_TYPE` 逐字一致）。 */
export const DISPATCH_STARTED_EVENT_TYPE = 'dispatch.started';

export interface DispatchStartedEvent extends DispatchItem {
  type: typeof DISPATCH_STARTED_EVENT_TYPE;
  /** 侧写渲染好的展示文案（可选，前端不用它构造列表）。 */
  text?: string;
}

/**
 * 严格校验（SSE 来源不可信：任何 topic 上的任何帧都会投递给订阅者）。
 * 形状不对 ⇒ 静默丢弃。
 */
export function isDispatchStartedEvent(evt: unknown): evt is DispatchStartedEvent {
  if (!evt || typeof evt !== 'object') return false;
  const e = evt as Partial<DispatchStartedEvent>;
  return (
    e.type === DISPATCH_STARTED_EVENT_TYPE &&
    typeof e.dispatchId === 'string' &&
    e.dispatchId.length > 0 &&
    typeof e.employeeId === 'string' &&
    e.employeeId.length > 0
  );
}

/**
 * 处理一帧。
 *
 * @returns 是否消费了它（形状不对 ⇒ false）。
 */
export function handleDispatchStartedEvent(evt: unknown): boolean {
  if (!isDispatchStartedEvent(evt)) return false;
  store.dispatch(
    dispatchStarted({
      dispatchId: evt.dispatchId,
      sessionKey: evt.sessionKey ?? '',
      employeeId: evt.employeeId,
      employeeName: evt.employeeName ?? evt.employeeId,
      employeeSessionKey: evt.employeeSessionKey,
      taskTitle: evt.taskTitle ?? '',
      startedAt: evt.startedAt ?? new Date().toISOString(),
      status: 'running',
    }),
  );
  return true;
}
