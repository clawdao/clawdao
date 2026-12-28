/**
 * services/memory/sessionHooks.ts — Phase 1 M1.6
 *
 * Lifecycle hooks for sessions. The renderer wires session start/end and
 * topic-change events into these functions; they handle the memory side
 * effects (extract, save, enqueue) deterministically.
 *
 * Hooks are intentionally **thin**: they fan out to the extractor, the
 * manager, and the storage queue. No LLM prompts live here.
 *
 * ## When to call each hook
 *
 * - `onSessionStart(sessionId, agentId?)` — once at session creation. Sets
 *   the scope context, ensures the SESSION-scope scratchpad exists, records
 *   a SESSION_META memory.
 *
 * - `onTopicChange(sessionId, lastNMessages)` — when topic detector thinks
 *   the user moved on. Runs quick-rule extraction only (no LLM cost).
 *
 * - `onSessionEnd(sessionId, allMessages, agentId?)` — when the user
 *   closes the session or the session goes idle. Runs full extraction
 *   (quick + LLM), saves episode + scratchpad.
 *
 * ## Idempotency
 *
 * All hooks are safe to call multiple times. The extractor's dedup logic
 * (subject+predicate match in manager.add) makes re-running cheap and
 * non-destructive.
 */

import { memoryManager } from './manager';
import { memoryStorage } from './storage';
import {
  extractFromSession,
  extractQuickFacts,
  type ExtractInput,
  type ExtractResult,
} from './extractor';
import type { MemoryScope } from './types';

// ── public API ──────────────────────────────────────────────────────────────

export interface SessionHookContext {
  sessionId: string;
  agentId?: string | null;
  /** Optional session title — used as SESSION_META content. */
  title?: string;
  /**
   * KBs bound to this session. When non-empty, freshly extracted memories
   * are matched against these KBs and `reference` links are recorded —
   * this is the "memory references a KB doc" direction of kbBridge.
   */
  knowledgeBaseIds?: string[];
}

/** Bound the embedding work: one KB query is issued per candidate memory. */
const MAX_KB_LINK_CANDIDATES = 20;

export type Message = ExtractInput['messages'][number];

/** Called when a session opens. Sets scope, records SESSION_META, ensures scratchpad. */
export async function onSessionStart(ctx: SessionHookContext): Promise<void> {
  await memoryManager.init();
  memoryManager.setScopeContext({
    agentId: ctx.agentId ?? null,
    sessionId: ctx.sessionId,
  });

  // Record a SESSION_META memory so downstream tools can ground "this session"
  // queries even before the first turn.
  try {
    await memoryManager.add({
      type: 'session_meta',
      content: ctx.title
        ? `会话 ${ctx.sessionId.slice(0, 8)}: ${ctx.title}`
        : `会话 ${ctx.sessionId.slice(0, 8)} 已开始`,
      scope: 'session',
      scopeOwner: ctx.sessionId,
      subject: ctx.sessionId,
      predicate: 'started-at',
      tags: ['session-lifecycle'],
      source: 'auto_sync',
      priority: 'transient',
      confidence: 1.0,
      importanceScore: 0.4,
    });
  } catch (err) {
    console.warn('[sessionHooks] failed to record session start:', err);
  }

  // Ensure a scratchpad exists for this session — gives the LLM extractor
  // something to update without a separate "create" path.
  try {
    const existing = await memoryStorage.getScratchpad('session', ctx.sessionId);
    if (!existing) {
      await memoryManager.updateScratchpad({ content: '' }, 'session', ctx.sessionId);
    }
  } catch (err) {
    console.warn('[sessionHooks] failed to ensure session scratchpad:', err);
  }
}

/**
 * Lightweight extraction triggered when the topic shifts mid-session.
 * Only runs the regex layer — LLM cost is reserved for session end.
 */
export async function onTopicChange(
  ctx: SessionHookContext,
  lastMessages: Message[],
): Promise<number> {
  await memoryManager.init();
  if (lastMessages.length === 0) return 0;
  const scope: MemoryScope = ctx.agentId ? 'agent' : 'global';
  const scopeOwner = ctx.agentId ?? null;

  const quick = extractQuickFacts(lastMessages, { scope, scopeOwner });
  let saved = 0;
  for (const m of quick) {
    try {
      await memoryManager.add(m);
      saved++;
    } catch (err) {
      console.warn('[sessionHooks.onTopicChange] save failed:', err);
    }
  }
  return saved;
}

/**
 * Full extraction at session end. Calls the LLM extractor for the whole
 * conversation, saves the resulting episode + scratchpad, and enqueues an
 * extraction record so the daily consolidator can revisit if needed.
 *
 * Returns the ExtractResult (or null if pre-conditions failed). Never
 * throws — failures are logged so the caller can finalize the session
 * regardless.
 */
export async function onSessionEnd(
  ctx: SessionHookContext,
  messages: Message[],
  options: { useLLM?: boolean; model?: string; provider?: string; apiKey?: string; baseUrl?: string; api?: string } = {},
): Promise<ExtractResult | null> {
  await memoryManager.init();
  if (messages.length === 0) return null;

  const scope: MemoryScope = ctx.agentId ? 'agent' : 'global';
  const scopeOwner = ctx.agentId ?? null;

  let result: ExtractResult | null = null;
  try {
    result = await extractFromSession({
      sessionId: ctx.sessionId,
      messages,
      scope,
      scopeOwner,
      useLLM: options.useLLM,
      model: options.model,
      provider: options.provider,
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      api: options.api,
    });
  } catch (err) {
    console.warn('[sessionHooks.onSessionEnd] extract failed:', err);
  }

  // ── KB bridge: Memory → KB `reference` links ───────────────────────
  // A session with bound KBs has already retrieved chunks during the chat;
  // match the fresh memories against those KBs so the KB 链接 tab can
  // surface "more detail available". Dynamic import keeps the retriever /
  // embedding stack out of the hot session-start path. Failures are
  // non-fatal — extraction itself already succeeded.
  const kbIds = ctx.knowledgeBaseIds ?? [];
  if (result && kbIds.length > 0) {
    try {
      const { linkMemoryToMatchingKb } = await import('./kbBridge');
      const candidates = [...result.savedMemories]
        .sort((a, b) => (b.importanceScore ?? 0) - (a.importanceScore ?? 0))
        .slice(0, MAX_KB_LINK_CANDIDATES);
      for (const memory of candidates) {
        await linkMemoryToMatchingKb(memory, kbIds);
      }
    } catch (err) {
      console.warn('[sessionHooks.onSessionEnd] kb bridge failed:', err);
    }
  }

  // Enqueue for the daily consolidator regardless of extraction outcome —
  // failed runs become "retry later" candidates.
  try {
    await memoryStorage.enqueueExtraction(ctx.sessionId, messages.length);
  } catch (err) {
    console.warn('[sessionHooks.onSessionEnd] enqueue failed:', err);
  }

  // Clear the scope context — the next session will set its own.
  memoryManager.clearScopeContext();

  return result;
}
