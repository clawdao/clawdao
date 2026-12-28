/**
 * services/telemetry/sseHealth.ts —— v1.0.34 / plan 083 / W1 · E8
 *
 * 「**事件流断流**」的判据（**纯函数，零 IO**）。
 *
 * ── 为什么单独一个文件 ──────────────────────────────────────────────────
 *   plan 083 §2 W1 的 E8 判据是：「`EventSource.readyState === CLOSED` 持续 > 30s，
 *   或 10 分钟内重连 ≥ 5 次」。
 *   ⇒ 这是一条**纯状态机**（时间 + 计数器）⇒ 必须与「谁来喂事件」分开，
 *   否则判据就只能靠真机等（没法单测、没法回归）。
 *
 * ── 判据（逐字对齐 plan 083 §2 W1 的 E8 行）────────────────────────────
 *   ① 关闭持续 > `SSE_CLOSED_BROKEN_MS`（30s）  ⇒ 断流
 *   ② `SSE_RECONNECT_WINDOW_MS`（10min）内重连 ≥ `SSE_RECONNECT_THRESHOLD`（5） ⇒ 断流
 *
 * ⭐ **边沿触发**：一次断流只报**一次**（`lastBroken` 标记），
 *   恢复（`onopen`）后复位 ⇒ 不因为「每 30s 评估一次」而重复落盘。
 *
 * @module services/telemetry/sseHealth
 */

/** ① 关闭持续多久算断流（30s）。 */
export const SSE_CLOSED_BROKEN_MS = 30_000;
/** ② 重连计数的滚动窗口（10 分钟）。 */
export const SSE_RECONNECT_WINDOW_MS = 10 * 60 * 1000;
/** ② 窗口内重连多少次算断流。 */
export const SSE_RECONNECT_THRESHOLD = 5;

/** SSE 健康状态（纯数据）。 */
export interface SseHealthState {
  /** 最近一次「连接已关闭」的时刻（`null` = 当前没有关闭）。 */
  closedAt: number | null;
  /** 最近的「重连」时刻（滚动窗口内的那些）。 */
  reconnects: number[];
  /** 上一次判定为「断流」的时刻（用于边沿触发 + 恢复后复位）。 */
  lastBrokenAt: number | null;
  /** 上一次判定结果。 */
  lastBroken: boolean;
}

/** 判定结论。 */
export interface SseHealthVerdict {
  /** 是否判定为断流。 */
  broken: boolean;
  /** 断流原因（`broken` 为 true 时才有）。 */
  reason?: 'closed-too-long' | 'too-many-reconnects';
  /** 当前关闭已持续多久（ms）。 */
  closedForMs: number;
  /** 窗口内重连次数。 */
  reconnectsInWindow: number;
}

/** 新建一份状态。 */
export function createSseHealthState(): SseHealthState {
  return { closedAt: null, reconnects: [], lastBrokenAt: null, lastBroken: false };
}

/**
 * ⭐ **连接打开**（`onopen`）⇒ 复位。
 *
 * ⚠️ 复位 `lastBroken` ⇒ 断流恢复后再次断流**还会再报一次**
 *   （否则一次断流只报一次，之后永远沉默）。
 */
export function recordSseOpen(state: SseHealthState): SseHealthState {
  return {
    ...state,
    closedAt: null,
    lastBroken: false,
    lastBrokenAt: null,
  };
}

/**
 * ⭐ **连接异常**（`onerror`）。
 *
 * @param closed `readyState === EventSource.CLOSED`（真关闭）还是「正在重连」。
 */
export function recordSseError(
  state: SseHealthState,
  now: number,
  closed: boolean,
): SseHealthState {
  if (closed) {
    // 真关闭：记下关闭时刻（**不覆盖**已有的关闭时刻 ⇒ 持续时间累计正确）。
    return {
      ...state,
      closedAt: state.closedAt ?? now,
      lastBroken: false,
      lastBrokenAt: null,
    };
  }
  // 正在重连：记一次重连（滚动窗口裁剪）。
  const windowStart = now - SSE_RECONNECT_WINDOW_MS;
  const reconnects = [...state.reconnects.filter((t) => t >= windowStart), now];
  return { ...state, reconnects };
}

/**
 * ⭐ **判定**（纯读，不改状态）。
 *
 * ⚠️ 判据 ① 需要「关闭已持续 > 30s」⇒ 判定方要在 30s 后**再调一次**
 *   （调用方负责定时器；本函数不做 IO）。
 */
export function evaluateSseHealth(state: SseHealthState, now: number): SseHealthVerdict {
  const closedForMs = state.closedAt === null ? 0 : Math.max(0, now - state.closedAt);
  const windowStart = now - SSE_RECONNECT_WINDOW_MS;
  const reconnectsInWindow = state.reconnects.filter((t) => t >= windowStart).length;

  if (closedForMs > SSE_CLOSED_BROKEN_MS) {
    return { broken: true, reason: 'closed-too-long', closedForMs, reconnectsInWindow };
  }
  if (reconnectsInWindow >= SSE_RECONNECT_THRESHOLD) {
    return { broken: true, reason: 'too-many-reconnects', closedForMs, reconnectsInWindow };
  }
  return { broken: false, closedForMs, reconnectsInWindow };
}

/**
 * ⭐ **边沿触发**：本次评估**新**变成断流吗？
 *
 * ⇒ 只在「上一次不是断流、这次是断流」时返回 true
 *   ⇒ 一次断流只报一次（plan 083 §4 R-2「不上报风暴」）。
 */
export function isNewSseOutage(state: SseHealthState, now: number): SseHealthVerdict {
  const verdict = evaluateSseHealth(state, now);
  return { ...verdict, broken: verdict.broken && !state.lastBroken };
}

/**
 * 标记「已经报过这次断流」（调用方在真正上报后调用）。
 */
export function markSseOutageReported(state: SseHealthState, now: number): SseHealthState {
  return { ...state, lastBroken: true, lastBrokenAt: now };
}
