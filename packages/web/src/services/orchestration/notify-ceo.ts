/**
 * v1.0.26 — 编排失败通知 CEO（plan 31 §Stage D D-4）。
 *
 * Orchestrator 的 `notifyCeo` 注入点的生产实现：把失败/升级消息写进
 * CEO 会话的消息流（role=system，随会话日志持久化），CEO 下一轮对话
 * 时自然看到。同时经进程内 pub-sub 广播给 UI（编排看板红色标记）。
 *
 * 与 plan 的差异说明：plan 假设有 CEO Chat 专用推送通道；当前代码库的
 * 会话消息统一走 sessionSlice（§10 单一机制），所以通知就是一条
 * system 消息 + 一次事件广播，不新建通道。
 *
 * @module services/orchestration/notify-ceo
 */

import { store } from '../../store';
import { addMessage } from '../../store/sessionSlice';

export interface CeoNotification {
  sessionId: string;
  message: string;
  timestamp: string;
}

export type CeoNotificationListener = (notification: CeoNotification) => void;

const listeners = new Set<CeoNotificationListener>();

/** 订阅 CEO 通知（编排看板 / 测试用）。返回取消订阅函数。 */
export function subscribeCeoNotifications(listener: CeoNotificationListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 消息来源可注入（测试不碰 Redux store）。 */
export interface CeoNotifierDeps {
  postMessage?: (sessionId: string, message: string, timestamp: string) => void;
  now?: () => number;
}

/**
 * 构造 notifyCeo 函数（OrchestratorDeps.notifyCeo 的生产实现）。
 * `sessionId` 为 CEO 会话 ID（消息写入该会话的消息流）。
 */
export function createCeoNotifier(
  sessionId: string,
  deps: CeoNotifierDeps = {},
): (message: string) => void {
  const postMessage =
    deps.postMessage ??
    ((sid: string, message: string, timestamp: string) => {
      store.dispatch(
        addMessage({
          sessionId: sid,
          message: {
            id: `ceo-notify-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            role: 'system',
            content: `[编排通知] ${message}`,
            timestamp,
          },
        }),
      );
    });
  const now = deps.now ?? (() => Date.now());

  return (message: string) => {
    const timestamp = new Date(now()).toISOString();
    postMessage(sessionId, message, timestamp);
    for (const listener of listeners) {
      listener({ sessionId, message, timestamp });
    }
  };
}
