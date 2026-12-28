/**
 * services/memory/contextInjection.ts — Phase 2 helper
 *
 * Single entry point for ALL session/adapter integrations that want to
 * inject memory + KB context into an LLM call. Wraps `unifiedRetrieve()`
 * with the boilerplate every caller needs (init guard, never-throw
 * contract, "what's my query" heuristic, output formatting).
 *
 * Keeping this in one place means:
 *   - The 5 integration sites (SessionPanel / OpenClaw / Pi / CEO / IM)
 *     stay 3-line additions instead of 20-line copies.
 *   - The KB-binding + scope decision lives in one file so we can tune
 *     it (e.g. add LLM rerank) without touching every adapter.
 *   - Failures degrade gracefully — a missing embedding provider or
 *     uninitialized DB never breaks chat.
 *
 * Designed in docs/plans/v2/2.16-self-evolution/2026-06-13-001-feat-memory-system-redesign.md
 * (Phase 2 — Session Integration).
 */

import { memoryManager } from './manager';
import { unifiedRetrieve, type RetrievalContext } from './retrieval';

export interface MemoryContextOptions {
  /** Current employee/agent ID (used for AGENT-scope memories). Null for CEO. */
  agentId: string | null;
  /** Current session ID (used for SESSION-scope memories + scratchpad). */
  sessionId: string | null;
  /** KB IDs bound to this session. [] disables the KB step entirely. */
  knowledgeBaseIds?: string[];
  /** Override token/char budget. Defaults pulled from DEFAULT_BUDGET. */
  maxChars?: number;
  maxMemories?: number;
  maxKBChunks?: number;
  /**
   * v1.0.28 Dreaming U1: 检索集成点 label（session / ceo / im / pi），
   * 透传进 recall 埋点的 source 列。省略时落 'context-injection'——
   * 表示调用方经由本链路但未自报身份。
   */
  source?: string;
}

/**
 * Build the memory + KB context fragment for the given query. Returns an
 * empty string when nothing is worth showing. Sets memoryManager's scope
 * context as a side-effect so any concurrent writes go to the right bucket.
 *
 * Never throws — caller can safely do:
 *   const ctx = await getMemoryContext(query, options);
 *   const prompt = ctx ? `${basePrompt}\n\n${ctx}` : basePrompt;
 */
export async function getMemoryContext(
  query: string,
  options: MemoryContextOptions,
): Promise<string> {
  if (!query || typeof query !== 'string' || query.trim().length === 0) return '';

  try {
    await memoryManager.init();
    memoryManager.setScopeContext({
      agentId: options.agentId,
      sessionId: options.sessionId,
    });

    const context: RetrievalContext = {
      agentId: options.agentId,
      sessionId: options.sessionId,
      knowledgeBaseIds: options.knowledgeBaseIds ?? [],
      source: options.source ?? 'context-injection',
    };

    const result = await unifiedRetrieve(query, context, {
      maxChars: options.maxChars,
      maxMemories: options.maxMemories,
      maxKBChunks: options.maxKBChunks,
    });

    return result.promptFragment;
  } catch (err) {
    // Memory failures must NEVER block a user message. Log and return empty.
    console.warn('[getMemoryContext] retrieval failed:', err);
    return '';
  }
}

/**
 * Convenience wrapper for the common case: take a base system prompt,
 * append the memory context as a # Context section if anything was found.
 */
export async function appendMemoryContext(
  basePrompt: string,
  query: string,
  options: MemoryContextOptions,
): Promise<string> {
  const ctx = await getMemoryContext(query, options);
  if (!ctx) return basePrompt;
  return `${basePrompt}\n\n${ctx}`;
}

/**
 * Variant that returns both the augmented system prompt AND the bare
 * context fragment — useful for UIs that want to surface "what's being
 * injected" (e.g. SessionPanel's citations bar).
 */
export async function buildMemoryContext(
  query: string,
  options: MemoryContextOptions,
): Promise<{ fragment: string; isEmpty: boolean }> {
  const fragment = await getMemoryContext(query, options);
  return { fragment, isEmpty: fragment.length === 0 };
}
