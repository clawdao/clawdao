/**
 * services/chat/turn-state.ts — v1.0.33 / fix-40
 *
 * ⭐⭐⭐ 「这一轮在跑吗」的**按会话记账**（纯函数 / 零 React / 零 store）。
 *
 * ## 为什么要有这个模块
 *
 * 用户 2026-10-28 19:34 截图反馈：
 * 「派工的员工返回了结果，但是居然出现如图的现象，一直是"正在思考…"，
 *   这条会话就一直是运行状态，且无法停止，请检查」。
 *
 * 取证 ⇒ 侧写日志里**两个 CEO 会话的回合在时间上重叠**：
 *
 * ```
 * 17:28:18  POST /api/employee/ceo:ceo-1793157507749-5/prompt   ← 会话 A
 * 17:31:10  POST /api/employee/ceo:ceo-1793159080584-7/prompt   ← 会话 B（A 还在跑！）
 * 17:33:10  promptEmployee returned (A，成功)
 * ```
 *
 * 而 19:34 时界面仍然把 A 标成「运行中」+ 挂着「正在思考…」⇒ **前端记账没收敛**。
 *
 * ## 根因
 *
 * `useCeoChat` 在整个 CEO 界面**只有一个实例**（`ceo-chat.tsx` 里 `useCeoChat()` **不接参数**），
 * `activeSessionId` 来自 Redux（**切会话时变**）⇒ 于是它持有的三个 ref
 * —— 回合序号 / 处理中标志 / 占位 id —— **全是「所有会话共用一份」**。
 *
 * 后果（逐条对应用户看到的三个症状）：
 *
 * 1. ⭐ **回合序号串味** ⇒ 别的会话发一轮，`sendIdRef` 就变了
 *    ⇒ 本会话正在跑的回合在 `finally` 里被判成「陈旧回合」
 *    ⇒ **清理整段被跳过** ⇒ 注册表条目永远 `isProcessing = true`
 *    ⇒ 右栏「运行中」永不消失、停止按钮调用的是已结束回合的 aborter ⇒ **空转**。
 * 2. ⭐ **占位 id 串味** ⇒ 别的会话的 `finally` 把 `pendingIdRef` 置成 `null`
 *    ⇒ 而占位消息的 `status` 默认是 `'completed'`（不是 `'thinking'`）
 *    ⇒ `live-placeholder.ts` **只能靠 `msg.id === pendingMessageId` 命中**
 *    ⇒ 切回本会话时认不出自己的 live 占位 ⇒ **「正在思考…」被画出来**。
 * 3. ⭐ **处理中标志 / 排队队列串味** ⇒ 「处理中…」跨会话显示；
 *    队列自动排空用的是 `_runSendCycle` 闭包里的 `activeSessionId`
 *    ⇒ **在 B 排队的消息会被发到 A**。
 *
 * ⭐ 这与 fix-38 的根因是**同一种病**（fix-38：判据只看最后一条消息；
 * fix-40：状态被跨会话共享）⇒ 都是「**状态没有按正确的维度隔离**」。
 *
 * ## 本模块的契约
 *
 * ```
 * beginTurn(state, sessionId) → { state, token }   // 开会话 S 的新一轮
 * isCurrentTurn(state, token) → boolean             // 这个 token 还是「当前回合」吗
 * ```
 *
 * ⭐ **`isCurrentTurn` 比较的是 `state.seq[token.sessionId]`** ——
 * **别的会话开一轮，不会影响本会话的 token** ⇒ 这正是 fix-40 要修的那一刀。
 *
 * @module services/chat/turn-state
 */

/** 一个 CEO 会话的回合记账（**按 sessionId 分桶**）。 */
export interface SessionTurnState {
  /** sessionId → 该会话当前的回合序号（每开一轮 +1）。 */
  seq: Record<string, number>;
  /** sessionId → 该会话当前是否有回合在跑。 */
  processing: Record<string, boolean>;
  /** sessionId → 该会话当前回合的占位消息 id（`null` = 没有占位）。 */
  pendingId: Record<string, string | null>;
}

/**
 * 初始状态。
 *
 * ⚠️ 刻意**不冻结**：测试里会拿它拼状态，冻结只会带来噪音。
 * 本模块的函数**一律返回新对象**（不原地改），所以初始值本身可共享。
 */
export const EMPTY_TURN_STATE: SessionTurnState = {
  seq: {},
  processing: {},
  pendingId: {},
};

/**
 * 回合令牌 —— `beginTurn` 发出来的「本轮身份证」。
 *
 * ⭐ 它**自带 sessionId**：这是 fix-40 的核心 ——
 * 「我是不是当前回合」必须**按会话**回答，不能拿全局序号回答。
 */
export interface TurnToken {
  readonly sessionId: string;
  readonly seq: number;
}

/**
 * 开启某个会话的新一轮。
 *
 * ⭐ 同时把该会话标成「在跑」—— 调用方应当在**同一个** state 变更里
 * 记下序号与处理中标志，避免出现「序号变了但标志没变」的中间态。
 */
export function beginTurn(
  state: SessionTurnState,
  sessionId: string,
): { state: SessionTurnState; token: TurnToken } {
  const seq = (state.seq[sessionId] ?? 0) + 1;
  return {
    state: {
      seq: { ...state.seq, [sessionId]: seq },
      processing: { ...state.processing, [sessionId]: true },
      pendingId: { ...state.pendingId },
    },
    token: { sessionId, seq },
  };
}

/**
 * 这个令牌还是它所在会话的**当前回合**吗？
 *
 * ⭐⭐ **按会话比较** ⇒ 别的会话开一轮，这里仍然是 `true`
 * （修复前是拿一个全局序号比较 ⇒ 别的会话一发就变 false ⇒ 清理被整段跳过）。
 */
export function isCurrentTurn(state: SessionTurnState, token: TurnToken): boolean {
  return (state.seq[token.sessionId] ?? 0) === token.seq;
}

/** 标记某会话「有回合在跑」。 */
export function markProcessing(
  state: SessionTurnState,
  sessionId: string,
): SessionTurnState {
  return {
    seq: { ...state.seq },
    processing: { ...state.processing, [sessionId]: true },
    pendingId: { ...state.pendingId },
  };
}

/** 标记某会话「没有回合在跑」。 */
export function markIdle(
  state: SessionTurnState,
  sessionId: string,
): SessionTurnState {
  return {
    seq: { ...state.seq },
    processing: { ...state.processing, [sessionId]: false },
    pendingId: { ...state.pendingId },
  };
}

/** 记下某会话当前回合的占位消息 id（`null` = 清掉）。 */
export function setPendingId(
  state: SessionTurnState,
  sessionId: string,
  msgId: string | null,
): SessionTurnState {
  return {
    seq: { ...state.seq },
    processing: { ...state.processing },
    pendingId: { ...state.pendingId, [sessionId]: msgId },
  };
}

/** 取某会话当前回合的占位消息 id（没有 ⇒ `null`）。 */
export function getPendingId(
  state: SessionTurnState,
  sessionId: string,
): string | null {
  return state.pendingId[sessionId] ?? null;
}

/** 某会话当前是否有回合在跑。 */
export function isTurnProcessing(
  state: SessionTurnState,
  sessionId: string,
): boolean {
  return state.processing[sessionId] === true;
}
