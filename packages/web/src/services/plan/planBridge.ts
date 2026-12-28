/**
 * v1.0.26 — plan 事件桥（plan 30 §2.2 Event Layer / Stage A A-3/A-5）。
 *
 * 与 plan 设计的差异说明（与 ADR-029 同源）：
 *   * plan 30 写的是「注册 plan:updated 事件到 moduleBus」，但当前代码库没有
 *     moduleBus（module bus 已收敛到 session-engine）。因此事件层用进程内
 *     pub-sub 实现：MCP 工具 handler → planBridge.emit → Redux dispatch +
 *     订阅者（GoalContinuation 等）。
 *   * 「plan:snapshot」由 `getSnapshot(sessionId)` 提供（同步读取 Redux 镜像），
 *     而不是异步事件 —— 读取侧不需要事件语义。
 *
 * @module services/plan/planBridge
 */

import type { UpdatePlanArgs } from '@clawdao/shared-types';
import { store } from '../../store';
import { addPlanUpdate, selectCurrentPlan } from '../../store/slices/planSlice';
import { resetPlan } from './planGuard';
import { extractPlanArgsFromToolResult, extractPlanSnapshot } from './planEcho';

// W1 API 兼容：解析实现在纯模块 planEcho（UI 层可直接复用），这里 re-export。
export { extractPlanArgsFromToolResult };

export interface PlanUpdatedEvent {
  sessionId: string;
  plan: UpdatePlanArgs;
}

export type PlanEventListener = (event: PlanUpdatedEvent) => void;

const listeners = new Set<PlanEventListener>();

/** 订阅 plan:updated。返回取消订阅函数。 */
export function subscribePlanUpdates(listener: PlanEventListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * plan 更新的唯一入口（§10 单一机制）：
 * dispatch Redux + 广播给订阅者。
 *
 * ⭐⭐ v1.0.34 / plan 110 —— **不再往消息流追加合成工具消息**。
 *
 * ## 为什么删掉 `addToolCall`
 *
 * 旧实现会往会话消息流塞一条 `role:'tool'` 的 `update_plan` 消息
 * ⇒ 渲染器 `PlanToolMessage` 会**再画一张计划卡**。
 * 而执行步骤（`chatSession.meta.execSteps`）**已经**画了一张
 * （`ExecSummary` → `PlanBlock`）⇒ **同一份事实画两遍**。
 *
 * 更糟的是：那条合成消息**从不落盘**（`addToolCall` 不持久化）
 * ⇒ 「实时两张卡 / 重载一张卡」⇒ 两个面在**同一时刻**给出不同答案
 * —— 这正是用户 2026-11-12 报的「两个面不一致」的同款病。
 *
 * ⇒ 消息流里的计划卡**只**由执行步骤渲染（实时 / 重载都在）
 * ⇒ 胶囊由本模块写 `planSlice` ⇒ 两个面**同源**。
 */
export function emitPlanUpdated(sessionId: string, plan: UpdatePlanArgs): void {
  // Plan 044 (W2) — plan 落地即结束护栏 episode：清空「无 plan 连跑」计数
  // 与提醒标记，下一个无 plan 的多步骤作业会重新计时。
  resetPlan(sessionId);
  store.dispatch(addPlanUpdate({ sessionId, plan }));
  for (const listener of listeners) {
    listener({ sessionId, plan });
  }
}

/** 读取某 session 的当前 plan 快照（同步，无 IPC）。 */
export function getPlanSnapshot(sessionId: string): UpdatePlanArgs | null {
  return selectCurrentPlan(store.getState(), sessionId);
}

/**
 * Plan 044 (W1) — desktop consumer for the sidecar `update_plan` tool.
 *
 * The sidecar extension echoes `{ ok: true, args }` inside the
 * tool_result; this function parses that payload (tolerating the
 * content-block / object shapes the event pipe can produce), validates
 * with the shared `normalizePlanArgs`, and mirrors the snapshot into
 * planSlice via the existing single write path `emitPlanUpdated`
 * (§10 — no new side-effect logic here).
 *
 * ⭐⭐ v1.0.34 / plan 110 —— **接受真机的两种形状**：
 * - `tool_result` 帧的 `result`：**对象** `{content:[{type:'text',text:'{"ok":true,"args":…}'}]}`
 * - `tool_call` 帧的 `args`：**对象** `{plan:[…]}`（回执还没回来时）
 *
 * ⚠️ 旧实现在这里之前被 `String()` 拍成了 `"[object Object]"` ⇒ 解析必失败
 * ⇒ 胶囊永远空（用户 2026-11-12 截图）。**不要**再对载荷做 `String()`。
 *
 * Returns true when a valid plan snapshot was persisted.
 */
export function consumeUpdatePlanToolResult(
  sessionId: string,
  payload: unknown,
): boolean {
  const args = extractPlanSnapshot(payload);
  if (!args) return false;
  emitPlanUpdated(sessionId, args);
  return true;
}

/**
 * ⭐⭐ v1.0.34 / plan 110 —— **员工实时路径的计划镜像唯一入口**。
 *
 * ## 为什么要有这个函数
 *
 * 真机总线上，`update_plan` 的证据被拆成**两帧**（互补，缺一不可）：
 *
 * | 帧 | 带什么 | 缺什么 |
 * |---|---|---|
 * | `tool_call` | `args`（**对象** = 模型给的计划原始参数） | **没有** `result` |
 * | `tool_result` | `result`（**对象** = 侧写回执） | **没有** `args` |
 *
 * 旧实现（SessionPanel + employeeAdapter 各抄一份）把整段 gate 在
 * `result !== undefined` 上 ⇒ `tool_call` 帧被整段跳过；
 * 兜底又取「同一条事件的 params」⇒ `tool_result` 帧的 params 恒 `undefined`
 * ⇒ **两帧都进不去** ⇒ 实时面**从未**写入成功 ⇒ 胶囊永远是「计划 -」。
 *
 * ⇒ 这里**同时**试两帧，并且**两条路径都走同一个**
 *   `consumeUpdatePlanToolResult`（⇒ 同一个 `normalizePlanArgs`）——
 *   不写第二套解析（§10）。
 *
 * ## ⚠️ 载荷不许 `String()`
 *
 * 真机所有工具的 `result` 都是**对象** ⇒ `String(obj)` = `"[object Object]"`
 * ⇒ 解析必失败（这正是被修掉的那个 bug）。
 *
 * @returns `true` = 计划快照已落地；`false` = 两帧都认不出来（**不编造**）。
 */
export function mirrorUpdatePlanFromToolEvent(
  sessionId: string,
  data: {
    toolName?: unknown;
    name?: unknown;
    input?: unknown;
    parameters?: unknown;
    args?: unknown;
    output?: unknown;
    result?: unknown;
  } | null
  | undefined,
): boolean {
  const name = String(data?.toolName || data?.name || '');
  if (name !== 'update_plan') return false;
  const params = data?.input ?? data?.parameters ?? data?.args;
  const rawResult = data?.output !== undefined ? data.output : data?.result;
  if (rawResult !== undefined && consumeUpdatePlanToolResult(sessionId, rawResult)) {
    return true;
  }
  if (params !== undefined && consumeUpdatePlanToolResult(sessionId, params)) {
    return true;
  }
  return false;
}
