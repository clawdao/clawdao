/**
 * store/migrations/v0ToV1.ts — Stage 0-B chatSession.slice schema migration
 *
 * Pure function that takes legacy `Session[]` (from sessionSlice) and
 * produces `ChatSession[]` for chatSession.slice (schemaVersion 1).
 *
 * v1.0.26 — 见 docs/plans/v1/22_chatsession-full-migration.md §stage B
 */

import type { Session } from '../sessionSlice';
// v1.0.32 / plan 070 W3 —— 会话 key 的唯一来源。
import { legacyEmployeeTopic } from '../../services/session/sessionIdentity';
import type { ChatSession, ChatMessage, ChatSessionMeta } from '../../services/chat/types';
import { migrateLegacyMessages } from '../../services/chat/types';

export interface V0ToV1Result {
  /** Migrated ChatSession objects for chatSession.slice */
  chatSessions: ChatSession[];
  /** Number of sessions successfully migrated */
  migratedCount: number;
  /** Number of sessions that failed migration */
  failedCount: number;
  /** Error messages from failed migrations */
  errors: string[];
  /** Target schema version */
  schemaVersion: 1;
}

/**
 * Options for the migration.
 */
export interface MigrateOptions {
  /** If true, log errors instead of throwing (default: true) */
  graceful?: boolean;
}

/**
 * Build a sessionKey from a legacy Session object.
 */
function toSessionKey(session: Session): string {
  // ⭐ v1.0.32 / plan 070 W3 —— 收拢到 sessionIdentity（前端唯一来源）。
  if (session.characterId) return legacyEmployeeTopic(session.characterId);
  return session.id; // fallback to UUID as sessionKey
}

/**
 * Create an empty ChatSessionMeta for new migrations.
 */
function emptyMeta(): ChatSessionMeta {
  return {
    compactions: [],
    labels: [],
    branchSummaries: [],
    modelChanges: [],
    thinkingLevelChanges: [],
    citations: [],
    execSteps: [],
  };
}

/**
 * Migrate legacy `Session[]` (sessionSlice) to `ChatSession[]` (chatSession.slice).
 *
 * This function:
 * 1. Converts `SessionMessage[]` → `ChatMessage[]` via `migrateLegacyMessages()`
 * 2. Creates `ChatSession` objects with the unified shape
 * 3. Handles failures gracefully (log + skip, never throw)
 *
 * @param sessions - Legacy sessions from sessionSlice
 * @param options - Migration options
 * @returns V0ToV1Result with migrated data and error information
 */
export function migrateSessionsToV1(
  sessions: Session[],
  options: MigrateOptions = { graceful: true },
): V0ToV1Result {
  const chatSessions: ChatSession[] = [];
  const errors: string[] = [];
  let migratedCount = 0;
  let failedCount = 0;

  for (const session of sessions) {
    try {
      // Convert SessionMessage[] → ChatMessage[] using existing helper
      const messages: ChatMessage[] = migrateLegacyMessages(
        (session.messages ?? []).map((m: any) => ({
          id: m.id || `migrated-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          role: m.role || 'user',
          content: m.content || '',
          timestamp: m.createdAt || new Date().toISOString(),
          status: m.status,
          stoppedAt: m.stoppedAt,
          thinkingBlocks: m.thinkingBlocks,
          toolCalls: m.toolCalls,
          toolResults: m.toolResults,
          toolCall: m.toolCall,
          attachments: m.attachments,
        })),
      );

      const sessionKey = toSessionKey(session);

      // Create unified ChatSession
      chatSessions.push({
        id: sessionKey,
        title: session.title || '',
        role: session.characterId ? 'employee' : 'employee',
        projectId: session.projectId ?? null,
        sessionKey,
        messages,
        meta: emptyMeta(),
        createdAt: session.createdAt || new Date().toISOString(),
        updatedAt: session.updatedAt || new Date().toISOString(),
      });

      migratedCount++;
    } catch (e: any) {
      failedCount++;
      const msg = `Failed to migrate session ${session.id}: ${e?.message || e}`;
      errors.push(msg);
      if (!options.graceful) throw e;
      console.warn(`[migrateV0ToV1] ${msg}`);
    }
  }

  return { chatSessions, migratedCount, failedCount, errors, schemaVersion: 1 };
}

/**
 * Check if migration is needed based on session data characteristics.
 * Returns true if any session appears to be in v0 format.
 */
export function needsMigration(sessions: Session[]): boolean {
  return sessions.some((s) => {
    // Check if messages look like old SessionMessage format
    // (v0 messages store role as string without normalization)
    if (s.messages && s.messages.length > 0) {
      const firstMsg = s.messages[0] as any;
      // v1 ChatMessages always have ChatMessage-specific fields;
      // if the message has `toolCall` (legacy field) or lacks
      // `contentBlocks`, it's likely v0
      return !!firstMsg.toolCall || (firstMsg.content !== undefined && !firstMsg.contentBlocks);
    }
    return false;
  });
}

export default migrateSessionsToV1;
