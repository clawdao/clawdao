/**
 * `dispatchReportBridge.ts` —— **异步派工的回报 ⇒ CEO 会话**（v1.0.33 / fix-43）。
 *
 * ## ⭐ 它接的是什么
 *
 * 侧写的派工是**异步**的（fix-43）：`dispatch_to_employee` 立刻返回，
 * 员工跑完后侧写往 **CEO 会话 topic** 发一条 `dispatch.completed` 事件。
 *
 * ```
 * CEO 回合            侧写                          前端
 * ─────────          ────                          ────
 * 派工（立刻返回）
 *                     员工跑完
 *                     ├─ bus: dispatch.completed ──→ 本桥 → CEO 会话多一条「员工回报」
 *                     └─ 落进 CEO 会话 JSONL ───────→ （重载后仍在）
 * ```
 *
 * ## 为什么回报要落**两条**通道
 *
 * - **bus 事件**：实时（用户正看着界面 ⇒ 立刻看到结果）；
 * - **会话 JSONL**：**重载后仍在**（只走 bus 的话，重启应用回报就没了）。
 *
 * ⇒ 两条通道的**正文由侧写同一个函数渲染**（`renderDispatchReportText`）
 * ⇒ 前端与落库**不可能**漂移。
 *
 * @module services/bus/dispatchReportBridge
 */

import { store } from '../../store';
// ⭐ v1.0.33 / fix-52 —— 回报同时收敛「派工列表」的状态（任务 Tab）
import { dispatchCompleted } from '../../store/slices/dispatch.slice';
// ⭐ v1.0.34 / plan 112 —— 回报**唤醒**派工会话（此前只写气泡，从不唤醒回合）。
import { dispatchReportArrived } from '../../store/slices/dispatchWake.slice';
// ⭐ v1.0.34 / plan 109 —— 回报写回**派工的那次会话**（不是「此刻用户正在看的会话」）。
import { sessionIdFromTopic } from '../session/sessionIdentity';
import { deliverSessionNotice } from '../chat/sessionNotice';

/** 回报事件的类型名（与侧写 `DISPATCH_COMPLETED_EVENT_TYPE` 一致）。 */
export const DISPATCH_COMPLETED_EVENT_TYPE = 'dispatch.completed';

/** 回报事件（侧写 → 前端）。 */
export interface DispatchCompletedEvent {
  type: typeof DISPATCH_COMPLETED_EVENT_TYPE;
  /** 发起派工的 CEO 会话 topic（= `clawdao:ceo:<sessionId>`）。 */
  sessionKey: string;
  /** 目标员工 id。 */
  employeeId: string;
  /** 目标员工名字。 */
  employeeName: string;
  /** 是否成功。 */
  ok: boolean;
  /** 员工回话。 */
  reply: string;
  /** 失败原因。 */
  error?: string;
  /** 渲染好的正文（实时事件与落库文本共用同一份渲染）。 */
  text: string;
  /**
   * ⭐ v1.0.35 / plan 128 —— 过程明细的**落盘路径**（指针）。
   *
   * ⚠️ `text` 现在是**交接稿（结论层）** ⇒ 前端/唤醒 prompt 拿到的
   * 是结论；细节在这个文件里（**不进 LLM 上下文**）。
   */
  fullTextPath?: string;
  /**
   * ⭐ v1.0.36 / plan 145 —— 这一单是不是「**被新的派工取代**」。
   *
   * ⚠️ 「被取代」**照常显示**（用户要看见「这单被接管了」），
   *   但**不唤醒** CEO（那是 CEO 自己派新单的预期结果 ⇒ 唤醒会自激）。
   */
  superseded?: boolean;
  /** 回报时刻。 */
  at: string;
}

/**
 * ⭐ 校验一个帧是不是「派工回报」。
 *
 * ⚠️ 必须**严格**校验：SSE 上来的帧**来源不可信**（任何 topic 上的任何事件
 * 都会被投递给订阅者）⇒ 形状不对的帧必须**静默丢弃**，不许进 UI。
 */
export function isDispatchCompletedEvent(evt: unknown): evt is DispatchCompletedEvent {
  if (!evt || typeof evt !== 'object') return false;
  const e = evt as Partial<DispatchCompletedEvent>;
  return (
    e.type === DISPATCH_COMPLETED_EVENT_TYPE &&
    typeof e.sessionKey === 'string' &&
    e.sessionKey.length > 0 &&
    typeof e.text === 'string' &&
    e.text.length > 0
  );
}

/**
 * ⭐ 处理一条回报。
 *
 * @param evt 原始 SSE 帧。
 * @returns 是否真的把它显示出来了（形状不对 / 不是当前会话 ⇒ false）。
 */
export function handleDispatchCompletedEvent(evt: unknown): boolean {
  if (!isDispatchCompletedEvent(evt)) return false;
  // ⭐ fix-52 —— 无论当前看的是哪个会话，先把列表状态收敛
  //   （任务 Tab 是全局视图；老代码只看 activeSessionId，切走就漏更新）。
  const raw = evt as {
    dispatchId?: string;
    ok?: boolean;
    error?: string;
    at?: string;
  };
  if (raw.dispatchId) {
    store.dispatch(
      dispatchCompleted({
        dispatchId: raw.dispatchId,
        ok: raw.ok !== false,
        error: raw.error,
        at: raw.at,
      }),
    );
  }

  // ⭐⭐ v1.0.34 / plan 109 —— 回报写回**它自己的**会话。
  //
  // ⚠️ 旧实现有一道闸：「当前会话 == 派工会话」才渲染，否则**整条丢弃**
  // ⇒ 用户切到别的会话后，派工回报**哪儿都不去**（用户 2026-11-11 截图：
  // 「执行结果应该在本会话回复，但是显示在了另一个会话」——这里更糟：它没出现在任何地方）。
  //
  // ⇒ 现在：从事件自带的 `sessionKey`（bus topic）解析出**派工会话 id**
  // ⇒ 直接写进那个会话（用户此刻在看哪个会话**不影响**）。
  const sessionId = sessionIdFromTopic(evt.sessionKey);
  if (!sessionId) return false;

  deliverSessionNotice({
    dispatch: store.dispatch,
    sessionId,
    text: evt.text,
    // ⭐ 派工回报**已经由侧写落盘**（`appendSessionCustomMessage(sessionKey,'dispatch-report',text)`
    //   —— dispatch-to-employee.ts）⇒ 前端**不要再落一次**（否则重载后会出现两条）。
    persist: false,
    // 消息 id 用 dispatchId（可追踪 + 天然去重）。
    messageId: `dispatch-report-${evt.sessionKey}-${raw.dispatchId ?? ''}`,
  });

  // ⭐⭐⭐ v1.0.34 / plan 112 —— **唤醒**（此前只写气泡，从不唤醒回合）。
  //
  // ⛔ 旧行为（2026-11-12 真机取证）：派工是**异步**的 ⇒ CEO 回合在派工那一刻
  //   就结束了 ⇒ 回报到达时**没有任何回合在跑** ⇒ 回报只是**一条气泡**
  //   ⇒ 老板页**静止 5 小时 4 分钟**（12:22:24 回报到达 → 17:28:18 用户手动戳）。
  //
  // ⇒ 现在把回报登记成「待唤醒」⇒ `useCeoChat` 订阅它并**发起一轮续跑**
  //   ⇒ CEO 自己看到回报、决定重派 / 接手 / 收尾 ⇒ 用户不用再戳。
  store.dispatch(
    dispatchReportArrived({
      dispatchId: raw.dispatchId ?? '',
      sessionId,
      ok: raw.ok !== false,
      employeeName: evt.employeeName ?? '',
      text: evt.text,
      ...(evt.fullTextPath ? { fullTextPath: evt.fullTextPath } : {}),
      // ⭐ v1.0.36 / plan 145 —— 「被取代」标记透传 ⇒ slice 侧**不登记**它
      //   （不唤醒 CEO；但这条回报**照常显示**在上面对话里）。
      ...(evt.superseded ? { superseded: true } : {}),
      at: Date.now(),
    }),
  );
  return true;
}
