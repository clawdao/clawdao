/**
 * hooks/useChatTaskStatus.ts — v1.0.28
 *
 * Thin React hook on top of `chatTaskRegistry`. Lets a component
 * (SessionPanel / CeoChat / useActiveChatSession) re-render when
 * the registry's `isProcessing` / `placeholders` change for the
 * given `sessionId`.
 *
 * Replaces the old `useState + useRef + useEffect cleanup` dance
 * that lost state on panel unmount.
 *
 * Usage:
 * ```ts
 * const { isProcessing, getPlaceholder, isPlaceholderCancelled, abort }
 *   = useChatTaskStatus(activeSessionId);
 *
 * // In the input bar:
 * <Show when={isProcessing()}>
 *   <StopButton onClick={abort} />
 * </Show>
 *
 * // In the bus listener:
 * const ph = getPlaceholder(moduleKey);
 * if (ph?.cancelled) return; // drop late event
 * ```
 */
import { useCallback, useEffect, useReducer } from 'react';
import {
  chatTaskRegistry,
  type ModuleKey,
  type TaskPlaceholder,
} from '../services/chat/chatTaskRegistry';

export interface ChatTaskStatusAPI {
  /**
   * True when the registry has an active task for this sessionId.
   * Reactive — re-renders on every registry change.
   */
  isProcessing: boolean;
  /**
   * Look up a placeholder by `moduleKey`. Returns `undefined` if
   * the task or placeholder has been cleared.
   */
  getPlaceholder: (moduleKey: ModuleKey) => TaskPlaceholder | undefined;
  /**
   * Convenience for the dispatch layer — true if the placeholder
   * was cancelled (user clicked 停止). Late bus events should
   * drop the update when this returns true.
   */
  isPlaceholderCancelled: (moduleKey: ModuleKey) => boolean;
  /**
   * Stop the in-flight task. Equivalent to the old
   * `activeAbortRef.current?.abort()` — but the registry is a
   * singleton, so the call works regardless of which component
   * originally registered the task.
   */
  abort: () => void;
}

export function useChatTaskStatus(sessionId: string | null | undefined): ChatTaskStatusAPI {
  // `useReducer` is the canonical "force re-render" trick. We don't
  // care about the value — only that the component re-renders when
  // the registry notifies.
  const [, forceUpdate] = useReducer((x: number) => x + 1, 0);

  useEffect(() => {
    if (!sessionId) return;
    return chatTaskRegistry.subscribe(sessionId, forceUpdate);
  }, [sessionId]);

  const getPlaceholder = useCallback(
    (moduleKey: ModuleKey) => {
      if (!sessionId) return undefined;
      return chatTaskRegistry.getPlaceholder(sessionId, moduleKey);
    },
    [sessionId],
  );

  const isPlaceholderCancelled = useCallback(
    (moduleKey: ModuleKey) => {
      if (!sessionId) return false;
      return chatTaskRegistry.isPlaceholderCancelled(sessionId, moduleKey);
    },
    [sessionId],
  );

  const abort = useCallback(() => {
    if (!sessionId) return;
    chatTaskRegistry.abort(sessionId);
  }, [sessionId]);

  const isProcessing = sessionId
    ? chatTaskRegistry.isProcessing(sessionId)
    : false;

  return {
    isProcessing,
    getPlaceholder,
    isPlaceholderCancelled,
    abort,
  };
}
