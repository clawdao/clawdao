/**
 * hooks/useSessionEngine.ts — v1.0.26
 *
 * React hook — 桥接 SessionEngine 到 React 组件。
 *
 * 提供:
 *  - sendMessage(sessionId, text): 发送消息（通过现有 sendMessagesViaBus 逻辑）
 *  - abortCurrent(sessionId): 取消当前消息
 *  - isProcessing(sessionId): 当前会话是否正在处理
 *  - activeSessions: 当前活跃（非 idle）引擎列表
 *
 * 不破坏现有 sendMessagesViaBus / agentRuntime.execute 调用路径。
 * SessionEngine 作为一个外层状态机包裹现有逻辑。
 *
 * 迁移步骤:
 * 1. 引入此 hook，在 SessionPanel 中初始化 engine
 * 2. handleSendMessage 调用 engine.sendMessage() 代替直接调用
 * 3. engine 内部调用 sendMessagesViaBus，同时管理 isChatProcessing 状态
 * 4. 逐步将 UI 状态（running）从 Redux 迁移到 engine 的 onEvent 回调
 */

import { useCallback, useRef, useState } from 'react';
import { getThreadManager } from '../services/session-engine/singleton';
import { SessionEngine } from '../services/session-engine/engine';
import type { EngineEvent, EngineStatus } from '../services/session-engine/types';

/** 引擎对外的 sendMessage 函数 — 由调用方注入 */
export type EngineSendFn = (
  sessionId: string,
  text: string,
  onEvent: (event: EngineEvent) => void,
  signal: AbortSignal,
) => Promise<void>;

interface SessionEngineState {
  sessionId: string;
  status: EngineStatus;
  error: string | null;
}

/**
 * useSessionEngine — React hook
 *
 * @example
 * ```tsx
 * const { sendMessage, abortCurrent, activeSessions } = useSessionEngine(async (sessionId, text, onEvent, signal) => {
 *   // 现有 sendMessagesViaBus 逻辑
 * });
 * ```
 */
export function useSessionEngine(sendFn?: EngineSendFn) {
  const [activeSessions, setActiveSessions] = useState<SessionEngineState[]>([]);
  const managerRef = useRef(getThreadManager());

  const getOrCreateEngine = useCallback(
    (sessionId: string): SessionEngine => {
      const existing = managerRef.current.get(sessionId);
      if (existing) return existing;

      const engine = new SessionEngine(
        {
          sessionId,
          agentIds: [],
          onEvent: (event: EngineEvent) => {
            // 更新活跃会话列表
            if (event.type === 'engine:status-change') {
              const payload = event.payload as { previous: EngineStatus; current: EngineStatus };
              setActiveSessions((prev) => {
                const filtered = prev.filter((s) => s.sessionId !== sessionId);
                if (payload.current !== 'idle') {
                  return [
                    ...filtered,
                    { sessionId, status: payload.current, error: null },
                  ];
                }
                return filtered;
              });
            }
            if (event.type === 'message:error') {
              setActiveSessions((prev) =>
                prev.map((s) =>
                  s.sessionId === sessionId
                    ? { ...s, error: (event.payload as { error: string }).error }
                    : s,
                ),
              );
            }
          },
        },
        sendFn ??
        // 默认: 空函数 — 由调用方在集成时提供真实 sendMessageFn
        (async (_sessionId: string, _text: string, _onEvent: (e: EngineEvent) => void, _signal: AbortSignal) => {
          console.warn('[useSessionEngine] No sendFn provided');
        }),
      );

      engine.start();
      return engine;
    },
    [sendFn],
  );

  const sendMessage = useCallback(
    async (sessionId: string, text: string): Promise<string> => {
      const engine = getOrCreateEngine(sessionId);
      return engine.sendMessage(text);
    },
    [getOrCreateEngine],
  );

  const abortCurrent = useCallback((sessionId: string) => {
    const engine = managerRef.current.get(sessionId);
    if (engine) {
      engine.abortCurrentMessage();
    }
  }, []);

  const isProcessing = useCallback(
    (sessionId: string): boolean => {
      return activeSessions.some((s) => s.sessionId === sessionId);
    },
    [activeSessions],
  );

  const cleanup = useCallback((sessionId: string) => {
    managerRef.current.remove(sessionId);
  }, []);

  return {
    sendMessage,
    abortCurrent,
    isProcessing,
    activeSessions,
    cleanup,
    /** 底层 ThreadManager — 仅在需要精细控制时使用 */
    getManager: () => managerRef.current,
  };
}
