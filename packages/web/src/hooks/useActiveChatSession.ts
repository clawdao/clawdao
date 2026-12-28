/**
 * useActiveChatSession — read-side wrapper hook
 *
 * Subscribes to the closest `activeSessionId` in the Redux store and maps
 * it to a `ChatSession` from `chatSession.slice`.  Returns `{ session }`
 * with the same shape whether the session lives in `sessionSlice` or
 * `chatSession.slice`, so consumers like `SessionPanel` get a uniform
 * read-side API.
 *
 * v1.0.26 — Stage 0-A (plan 22).  Replaces inline `sessions.find(...)`.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { store } from '../store';
// v1.0.32 / plan 070 W3 —— 会话 key 的唯一构造入口。
import { legacyEmployeeTopic } from '../services/session/sessionIdentity';
import type { ChatSession } from '../services/chat/types';

const EMPTY: { session: ChatSession | null } = Object.freeze({ session: null });

function subscribe(cb: () => void): () => void {
  return store.subscribe(cb);
}

function getSnapshot(): { session: ChatSession | null } {
  try {
    const state = store.getState();
    const activeSessionId: string | undefined = state.session?.activeSessionId;
    if (!activeSessionId) return EMPTY;

    // Map sessionId → sessionKey (same logic as SessionPanel.sessionIdToKey)
    const sessionsList: any[] = state.session?.sessions ?? [];
    const s = sessionsList.find((s_: any) => s_.id === activeSessionId);
    let sessionKey: string;
    // ⭐ v1.0.32 / plan 070 W3 —— 收拢到 sessionIdentity（前端唯一构造入口）。
    if (!s) {
      sessionKey = legacyEmployeeTopic(activeSessionId);
    } else if (s.characterId) {
      sessionKey = legacyEmployeeTopic(s.characterId);
    } else {
      sessionKey = legacyEmployeeTopic(activeSessionId);
    }

    const chatSessionMap: Record<string, ChatSession> = state.chatSession?.sessions ?? {};
    const session = chatSessionMap[sessionKey] ?? null;
    return { session };
  } catch {
    return EMPTY;
  }
}

export function useActiveChatSession(): { session: ChatSession | null } {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(() => snapshot, [snapshot]);
}
