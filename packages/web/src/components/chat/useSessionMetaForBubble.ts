/**
 * components/chat/useSessionMetaForBubble.ts — 2026-07-20
 *
 * Resolves the `ChatSessionMeta` for a given session key. The legacy
 * `session` slice and the unified `chatSession` slice use different
 * key formats (bare uuid vs `clawdao:<uuid>`); this hook normalises
 * to the `chatSession` shape so callers can drop the result straight
 * into `<ChatBubble meta={...} />`.
 *
 * ponytail: pure derivation — no side effects. Falls back to `null`
 * when the slice is empty (legacy path), letting the bubble render
 * without a meta block.
 */

import { useAppSelector } from '../../store/hooks';
import type { RootState } from '../../store';
import type { ChatSessionMeta } from '../../services/chat/types';
// v1.0.32 / plan 070 W3 —— 会话 key 的唯一构造入口。
import { legacyEmployeeTopic } from '../../services/session/sessionIdentity';

export function useSessionMetaForBubble(sessionKey: string | null | undefined): ChatSessionMeta | null {
  return useAppSelector((state: RootState) => {
    if (!sessionKey) return null;
    // Try multiple key formats to handle different session key conventions:
    //   1. Literal key (bare uuid) — legacy sessionSlice
    //   2. `clawdao:<uuid>` — chatSession slice (from chatWithCharacter)
    //   3. `clawdao:employee:<uuid>` — Pi employee session format
    // ⭐ v1.0.32 / plan 070 W3 —— 构造收拢到 sessionIdentity（前端唯一入口）。
    const candidates = [
      sessionKey,
      `clawdao:${sessionKey}`,
      legacyEmployeeTopic(sessionKey),
    ];
    for (const key of candidates) {
      const meta = state.chatSession?.sessions?.[key]?.meta;
      if (meta) {
        // v1.0.25 bug 006 — only log in dev mode
        if (import.meta.env.DEV) {
          console.log('[MetaBubble:diag] resolved', {
            sessionKey,
            matchedKey: key,
            execStepCount: meta.execSteps?.length ?? 0,
          });
        }
        return meta;
      }
    }
    // bug 003 diag: trace when no session meta is found
    const availableKeys = Object.keys(state.chatSession?.sessions ?? {});
    if (availableKeys.length > 0) {
      // Only log when there are sessions (avoid noise on empty store)
      const matching = availableKeys.filter(k => candidates.some(c => k === c));
      if (matching.length === 0) {
        // v1.0.25 bug 006 — only log in dev mode
        if (import.meta.env.DEV) {
          console.log('[MetaBubble:diag] no match', {
            sessionKey,
            tried: candidates,
            available: availableKeys.slice(0, 5),
          });
        }
      }
    }
    return null;
  });
}
