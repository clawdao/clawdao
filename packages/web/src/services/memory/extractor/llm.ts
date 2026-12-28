/**
 * services/memory/extractor/llm.ts — LLM orchestrator for memory extraction.
 *
 * Combines:
 *   - **Quick rule extraction** (regex-based, no LLM, always runs)
 *   - **LLM extraction** (via scripts/memory-extract.mjs through ScriptRunner)
 *
 * The bulk of intelligence lives in:
 *   - `src-tauri/resources/embedded/agent-server/scripts/memory-extract.skill.md` (system prompt)
 *   - `src-tauri/resources/embedded/agent-server/scripts/memory-extract.mjs` (transport)
 *
 * This file is intentionally short — it routes inputs, deduplicates outputs,
 * and writes results via memoryManager. No LLM prompts in TypeScript.
 *
 * Split out of extractor.ts (review fix #23).
 */

import { scriptRunner } from '../../scriptRunner';
import { memoryManager, type NewMemoryInput } from '../manager';
import { memoryStorage } from '../storage';
import { cryptoId } from '../utils/id';
import type {
  MemoryType,
  MemoryPriority,
  MemoryScope,
  Episode,
  Scratchpad,
} from '../types';
import { extractQuickFacts, type ExtractMessages } from './quick';

// ── public API ──────────────────────────────────────────────────────────────

export interface ExtractInput {
  sessionId: string;
  /** Conversation messages, in chronological order. */
  messages: ExtractMessages;
  /** Where to scope extracted memories. Defaults to GLOBAL. */
  scope?: MemoryScope;
  /** When scope is agent/session, the owner id. */
  scopeOwner?: string | null;
  /**
   * If true, run the LLM step. If false, only quick-rule extraction runs.
   * Defaults to true — callers (consolidator, low-importance hooks) can opt out.
   */
  useLLM?: boolean;
  /** Override the default model. */
  model?: string;
  provider?: string;
  apiKey?: string;
  /** 自定义/本地 provider 端点（ollama 等），透传给 memory-extract 脚本。 */
  baseUrl?: string;
  api?: string;
}

export interface ExtractResult {
  /** Memories that were saved (post-dedup). */
  savedMemories: Awaited<ReturnType<typeof memoryManager.add>>[];
  /** Episode created (if LLM ran and produced one). */
  episode: Episode | null;
  /** Scratchpad after update (if LLM ran and produced one). */
  scratchpad: Scratchpad | null;
  /** Number of memories extracted by the quick-rule layer. */
  quickCount: number;
  /** Number of memories extracted by the LLM layer (pre-dedup). */
  llmCount: number;
  /** Set when the LLM step failed; quick memories were still saved. */
  llmError?: string;
}

/**
 * Run the full extraction pipeline. Always tries quick rules first, then LLM
 * (when enabled). Saves everything via the manager (with dedup).
 *
 * Returns the saved memories + episode + scratchpad. Errors in the LLM stage
 * are recorded but never throw — quick rules are still useful on their own.
 */
export async function extractFromSession(input: ExtractInput): Promise<ExtractResult> {
  const scope: MemoryScope = input.scope ?? 'global';
  const scopeOwner = input.scopeOwner ?? null;

  // Review-feedback fast-path: empty input has nothing for either quick rules
  // or the LLM to act on. Return early so the caller doesn't pay a wasted
  // LLM round-trip on freshly-created sessions with no messages yet.
  if (input.messages.length === 0) {
    return {
      savedMemories: [],
      episode: null,
      scratchpad: null,
      quickCount: 0,
      llmCount: 0,
    };
  }

  // ── 1. Quick rules (synchronous, no LLM) ──────────────────────────────
  const quick = extractQuickFacts(input.messages, { scope, scopeOwner });

  // ── 2. LLM extraction (optional) ──────────────────────────────────────
  let llmExtracted: NewMemoryInput[] = [];
  let llmError: string | undefined;
  let episodeData: { goal: string; outcome: Episode['outcome']; summary: string } | null = null;
  let scratchpadData: Partial<Scratchpad> | null = null;

  if (input.useLLM !== false) {
    const result = await scriptRunner.run<Record<string, unknown>, RawLLMResult>(
      'memory-extract',
      {
        sessionId: input.sessionId,
        scope,
        scopeOwner,
        messages: input.messages,
        quickMemories: quick.map((q) => ({
          type: q.type,
          subject: q.subject,
          predicate: q.predicate,
          content: q.content,
        })),
        model: input.model,
        provider: input.provider,
        apiKey: input.apiKey,
        baseUrl: input.baseUrl,
        api: input.api,
      },
    );

    if (!result.success || !result.data) {
      llmError = result.error ?? 'unknown extraction failure';
      console.warn('[memoryExtractor] LLM step failed:', llmError);
    } else {
      llmExtracted = (result.data.extracted ?? []).map((m) =>
        normalizeLLMMemory(m, scope, scopeOwner),
      );
      episodeData = result.data.episode ?? null;
      scratchpadData = result.data.scratchpad ?? null;
    }
  }

  // ── 3. Save memories (manager handles dedup) ──────────────────────────
  const all = [...quick, ...llmExtracted];
  const saved: Awaited<ReturnType<typeof memoryManager.add>>[] = [];
  for (const m of all) {
    try {
      const memory = await memoryManager.add(m);
      saved.push(memory);
    } catch (err) {
      console.warn('[memoryExtractor] failed to save:', m, err);
    }
  }

  // ── 4. Save episode (if any) ──────────────────────────────────────────
  let episode: Episode | null = null;
  if (episodeData) {
    const now = new Date().toISOString();
    episode = {
      id: `ep-${cryptoId()}`,
      sessionId: input.sessionId,
      summary: episodeData.summary ?? '',
      goal: episodeData.goal ?? '',
      outcome: episodeData.outcome ?? 'unknown',
      startedAt: now,
      endedAt: now,
      actionNodes: [],
      toolsUsed: [],
      entities: [],
      linkedMemoryIds: saved.map((m) => m.id),
      linkedKbIds: [],
      tags: [],
      importanceScore: 0.5,
      accessCount: 0,
    };
    try {
      await memoryStorage.upsertEpisode(episode);
    } catch (err) {
      console.warn('[memoryExtractor] failed to save episode:', err);
    }
  }

  // ── 5. Update scratchpad (if any) ─────────────────────────────────────
  let scratchpad: Scratchpad | null = null;
  if (scratchpadData) {
    try {
      scratchpad = await memoryManager.updateScratchpad(
        {
          content: scratchpadData.content,
          currentFocus: scratchpadData.currentFocus,
          activeProjects: scratchpadData.activeProjects,
          openQuestions: scratchpadData.openQuestions,
          nextSteps: scratchpadData.nextSteps,
        },
        scope,
        scopeOwner,
      );
    } catch (err) {
      console.warn('[memoryExtractor] failed to update scratchpad:', err);
    }
  }

  return {
    savedMemories: saved,
    episode,
    scratchpad,
    quickCount: quick.length,
    llmCount: llmExtracted.length,
    llmError,
  };
}

// ── LLM response shaping ───────────────────────────────────────────────────

interface RawLLMMemory {
  type?: string;
  priority?: string;
  subject?: string;
  predicate?: string;
  content?: string;
  tags?: string[];
  confidence?: number;
  importanceScore?: number;
}

interface RawLLMResult {
  extracted?: RawLLMMemory[];
  episode?: { goal: string; outcome: Episode['outcome']; summary: string } | null;
  scratchpad?: Partial<Scratchpad> | null;
}

function normalizeLLMMemory(
  raw: RawLLMMemory,
  scope: MemoryScope,
  scopeOwner: string | null,
): NewMemoryInput {
  return {
    type: (raw.type as MemoryType) ?? 'fact',
    priority: (raw.priority as MemoryPriority) ?? 'short_term',
    scope,
    scopeOwner,
    content: typeof raw.content === 'string' ? raw.content : '',
    subject: typeof raw.subject === 'string' ? raw.subject : undefined,
    predicate: typeof raw.predicate === 'string' ? raw.predicate : undefined,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    source: 'extraction',
    confidence: typeof raw.confidence === 'number' ? raw.confidence : 0.7,
    importanceScore: typeof raw.importanceScore === 'number' ? raw.importanceScore : 0.5,
  };
}
