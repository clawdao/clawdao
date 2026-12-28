/**
 * stallBridge.ts — v1.0.33 / plan 074 W4：停滞事件 → Redux
 *
 * sidecar 的停滞看门狗（`stall-watchdog.ts`）在「长时间无任何输出」时
 * 发一个 `session.stalled` 事件到**会话 topic**（与 `session.token_usage` /
 * `session.compacted` 同一个漏斗）。
 *
 * ⭐ 前端**只提示、不干预**：绝不在这里 abort / 停止会话
 * —— 深度思考本来就慢，打断会毁掉整个长回合。
 */
import { store } from '../../store';
import { setStallHint, clearStallHint } from '../../store/slices/stallHint.slice';

export interface SessionStalledEvent {
  sessionKey: string;
  waitedMs: number;
  turnElapsedMs: number;
  alertCount: number;
  thresholdMs: number;
  at: string;
}

const stallListeners = new Set<(e: SessionStalledEvent) => void>();

export function subscribeSessionStalledEvents(
  listener: (e: SessionStalledEvent) => void,
): () => void {
  stallListeners.add(listener);
  return () => {
    stallListeners.delete(listener);
  };
}

/**
 * 处理 sidecar 的 `session.stalled` 事件。
 *
 * @returns 是否被接受（形状不对 ⇒ false，调用方静默丢弃）
 */
export function handleSessionStalledEvent(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as Partial<SessionStalledEvent>;
  if (
    typeof p.sessionKey !== 'string' ||
    !p.sessionKey ||
    typeof p.waitedMs !== 'number' ||
    !Number.isFinite(p.waitedMs) ||
    typeof p.thresholdMs !== 'number' ||
    !Number.isFinite(p.thresholdMs)
  ) {
    return false;
  }
  const evt: SessionStalledEvent = {
    sessionKey: p.sessionKey,
    waitedMs: p.waitedMs,
    turnElapsedMs: typeof p.turnElapsedMs === 'number' ? p.turnElapsedMs : p.waitedMs,
    alertCount: typeof p.alertCount === 'number' ? p.alertCount : 1,
    thresholdMs: p.thresholdMs,
    at: typeof p.at === 'string' ? p.at : new Date().toISOString(),
  };
  store.dispatch(setStallHint(evt));
  for (const l of stallListeners) {
    try {
      l(evt);
    } catch (err) {
      console.error('[stallBridge] listener threw:', err);
    }
  }
  return true;
}

/** 有输出了 ⇒ 清掉该会话的停滞提示。 */
export function clearSessionStallHint(sessionKey: string): void {
  if (!sessionKey) return;
  store.dispatch(clearStallHint(sessionKey));
}
