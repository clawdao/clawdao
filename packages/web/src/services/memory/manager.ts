/**
 * services/memory/manager.ts — Phase 1 M1.1
 *
 * Thin coordinator for the Memory v2 system. The Manager is the public face
 * everyone else (sessions, hooks, retrieval, tools, UI) talks to. It owns:
 *
 *   - Lifecycle: init() runs migration once, then is a no-op
 *   - Scope context: the renderer-side notion of "who's asking right now"
 *     so AGENT-scope memories don't bleed across employees
 *   - Add/update/dedup: write-time dedup wrapper around storage.upsert
 *   - Delete/clear: pass-throughs to storage
 *   - Stats: aggregation for the UI dashboard
 *
 * What it does NOT do (delegated to other modules):
 *   - Retrieval ranking → retrieval.ts
 *   - LLM extraction → extractor.ts (which calls memory-extract.mjs)
 *   - Session start/end hooks → sessionHooks.ts
 *   - TTL eviction → retention.ts
 *   - KB ↔ Memory bridge → kbBridge.ts
 *
 * The Manager intentionally has NO heavy work or LLM prompts. Anything
 * complicated belongs in a skill/script + thin orchestrator (see
 * docs/plans/v2/2.16-self-evolution/2026-06-13-004-memory-pi-ai-review.md).
 */

import { memoryStorage } from './storage';
import { runMemoryMigration } from './migration';
import { cryptoId } from './utils/id';
import { mergeTags, mergeUnique } from './utils/merge';
import { computeExpiresAt } from './utils/ttl';
import {
  type SemanticMemory,
  type MemoryScope,
  type MemoryType,
  type MemoryPriority,
  type MemorySource,
  type MemoryStats,
  type Scratchpad,
  MEMORY_TYPES,
  MEMORY_PRIORITIES,
  DEFAULT_IMPORTANCE_SCORE,
  DEFAULT_CONFIDENCE,
} from './types';

/** Identifies "who is asking" — used to pick AGENT/SESSION scopes. */
export interface ScopeContext {
  /** Current employee/agent ID; null for CEO or unscoped operations. */
  agentId: string | null;
  /** Current session ID; null when not in an active session. */
  sessionId: string | null;
}

/** Input for `add()` — required fields trimmed to the essentials. */
export interface NewMemoryInput {
  type: MemoryType;
  content: string;
  scope: MemoryScope;
  /** Required when scope='agent' or 'session'. */
  scopeOwner?: string | null;
  subject?: string;
  predicate?: string;
  tags?: string[];
  source?: MemorySource;
  priority?: MemoryPriority;
  confidence?: number;
  importanceScore?: number;
  kbSourceIds?: string[];
  kbSourceSummaries?: string[];
  /** Override TTL — falls back to PRIORITY_TTL_DAYS[priority]. */
  expiresAt?: string | null;
}

class MemoryManager {
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private scopeContext: ScopeContext = { agentId: null, sessionId: null };

  // ── lifecycle ─────────────────────────────────────────────────────────────

  /** Idempotent. Safe to call from every entry point. */
  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      try {
        const report = await runMemoryMigration();
        if (!report.alreadyDone) {
          console.log(
            `[memoryManager] Migration: store=${report.storeMemories}+${report.storeEpisodes}+${report.storeScratchpad}, sqlite=${report.sqliteMemories}, skipped=${report.skipped}`,
          );
          if (report.errors.length > 0) {
            console.warn('[memoryManager] Migration warnings:', report.errors.slice(0, 5));
          }
        }
      } catch (err) {
        console.warn('[memoryManager] Migration failed (non-fatal):', err);
      }
      this.initialized = true;
    })();
    return this.initPromise;
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  // ── scope context ─────────────────────────────────────────────────────────

  setScopeContext(context: Partial<ScopeContext>): void {
    this.scopeContext = { ...this.scopeContext, ...context };
  }

  getScopeContext(): ScopeContext {
    return { ...this.scopeContext };
  }

  clearScopeContext(): void {
    this.scopeContext = { agentId: null, sessionId: null };
  }

  // ── write paths ──────────────────────────────────────────────────────────

  /**
   * Add a new memory with write-time dedup.
   *
   *  1. If subject+predicate match exists in same scope → update existing
   *     (newer content wins, old becomes superseded). Use this when the
   *     extractor wants "fact about subject X with predicate Y" to converge.
   *  2. Otherwise insert fresh.
   *
   * Returns the canonical (post-dedup) memory.
   */
  async add(input: NewMemoryInput): Promise<SemanticMemory> {
    await this.init();

    const now = new Date().toISOString();
    const priority = input.priority ?? 'short_term';
    const scope = input.scope;
    const scopeOwner = input.scopeOwner ?? this.resolveScopeOwner(scope);

    // ── Level 1 dedup: exact subject+predicate match ─────────────────────
    if (input.subject && input.predicate) {
      const existing = await memoryStorage.findBySubjectPredicate(
        input.subject,
        input.predicate,
        scope,
        scopeOwner,
      );
      const live = existing.find((m) => !m.supersededBy);
      if (live) {
        const merged: SemanticMemory = {
          ...live,
          content: input.content,
          tags: mergeTags(live.tags, input.tags),
          confidence: Math.max(live.confidence, input.confidence ?? live.confidence),
          importanceScore: Math.max(
            live.importanceScore,
            input.importanceScore ?? live.importanceScore,
          ),
          kbSourceIds: mergeUnique(live.kbSourceIds, input.kbSourceIds),
          kbSourceSummaries: mergeUnique(live.kbSourceSummaries, input.kbSourceSummaries),
          updatedAt: now,
          source: input.source ?? live.source,
          accessCount: live.accessCount + 1,
          // Re-evaluate expiresAt if priority changed
          priority,
          expiresAt: input.expiresAt ?? computeExpiresAt(priority, now),
        };
        await memoryStorage.upsert(merged);
        return merged;
      }
    }

    // ── Fresh insert ─────────────────────────────────────────────────────
    const memory: SemanticMemory = {
      id: makeMemoryId(),
      type: input.type,
      priority,
      scope,
      scopeOwner,
      content: input.content,
      subject: input.subject,
      predicate: input.predicate,
      tags: input.tags ?? [],
      source: input.source ?? 'tool_write',
      kbSourceIds: input.kbSourceIds ?? [],
      kbSourceSummaries: input.kbSourceSummaries ?? [],
      confidence: input.confidence ?? DEFAULT_CONFIDENCE,
      importanceScore: input.importanceScore ?? DEFAULT_IMPORTANCE_SCORE,
      accessCount: 0,
      lastAccessedAt: null,
      createdAt: now,
      updatedAt: now,
      expiresAt: input.expiresAt ?? computeExpiresAt(priority, now),
      supersededBy: null,
    };
    await memoryStorage.upsert(memory);
    return memory;
  }

  /**
   * Update an existing memory in place. Mostly used by retrieval to bump
   * accessCount, by consolidator to merge, and by UI for manual edits.
   */
  async update(id: string, patch: Partial<SemanticMemory>): Promise<SemanticMemory | null> {
    await this.init();
    const existing = await memoryStorage.get(id);
    if (!existing) return null;
    const updated: SemanticMemory = {
      ...existing,
      ...patch,
      id: existing.id,
      updatedAt: new Date().toISOString(),
    };
    await memoryStorage.upsert(updated);
    return updated;
  }

  async delete(id: string): Promise<void> {
    await this.init();
    await memoryStorage.delete(id);
    await memoryStorage.deleteKbLinksForMemory(id);
  }

  async clearAll(): Promise<void> {
    await this.init();
    await memoryStorage.clearAll();
  }

  // ── read paths (thin pass-throughs) ──────────────────────────────────────

  async get(id: string): Promise<SemanticMemory | null> {
    await this.init();
    return memoryStorage.get(id);
  }

  async listAll(): Promise<SemanticMemory[]> {
    await this.init();
    return memoryStorage.listAll();
  }

  async listByScope(scope: MemoryScope, scopeOwner: string | null): Promise<SemanticMemory[]> {
    await this.init();
    return memoryStorage.listByScope(scope, scopeOwner);
  }

  /**
   * List all memories visible to the given scope (or the current scope
   * context when `override` is omitted). Union of:
   *   - GLOBAL
   *   - AGENT(agentId) — if agentId is set
   *   - SESSION(sessionId) — if sessionId is set
   *
   * Review fix #35: accept an explicit context so retrieval can reuse this
   * method without mutating the singleton scopeContext.
   */
  async listVisible(override?: Partial<ScopeContext>): Promise<SemanticMemory[]> {
    await this.init();
    const agentId = override?.agentId !== undefined ? override.agentId : this.scopeContext.agentId;
    const sessionId = override?.sessionId !== undefined ? override.sessionId : this.scopeContext.sessionId;
    const buckets = await Promise.all([
      memoryStorage.listByScope('global', null),
      agentId ? memoryStorage.listByScope('agent', agentId) : Promise.resolve([]),
      sessionId ? memoryStorage.listByScope('session', sessionId) : Promise.resolve([]),
    ]);
    return buckets.flat();
  }

  // ── scratchpad ────────────────────────────────────────────────────────────

  async getScratchpad(
    scope: MemoryScope = 'global',
    scopeOwner: string | null = null,
  ): Promise<Scratchpad | null> {
    await this.init();
    return memoryStorage.getScratchpad(scope, scopeOwner);
  }

  async updateScratchpad(patch: Partial<Scratchpad>, scope: MemoryScope = 'global', scopeOwner: string | null = null): Promise<Scratchpad> {
    await this.init();
    const existing = await memoryStorage.getScratchpad(scope, scopeOwner);
    const now = new Date().toISOString();
    const scratchpad: Scratchpad = {
      id: existing?.id ?? `scratch-${cryptoId()}`,
      scope: existing?.scope ?? scope,
      scopeOwner: existing?.scopeOwner ?? scopeOwner,
      content: patch.content ?? existing?.content ?? '',
      activeProjects: patch.activeProjects ?? existing?.activeProjects ?? [],
      currentFocus: patch.currentFocus ?? existing?.currentFocus ?? '',
      openQuestions: patch.openQuestions ?? existing?.openQuestions ?? [],
      nextSteps: patch.nextSteps ?? existing?.nextSteps ?? [],
      updatedAt: now,
    };
    await memoryStorage.upsertScratchpad(scratchpad);
    return scratchpad;
  }

  // ── stats ─────────────────────────────────────────────────────────────────

  async stats(): Promise<MemoryStats> {
    await this.init();
    const [memories, episodes] = await Promise.all([
      memoryStorage.listAll(),
      memoryStorage.listAllEpisodes(),
    ]);

    // Review fix #28: seed counters from the single-source const tuples so
    // adding a new MemoryType/MemoryPriority in types.ts automatically
    // appears here at zero, instead of silently being dropped.
    const byType = Object.fromEntries(MEMORY_TYPES.map((t) => [t, 0])) as Record<MemoryType, number>;
    const byPriority = Object.fromEntries(MEMORY_PRIORITIES.map((p) => [p, 0])) as Record<MemoryPriority, number>;

    for (const m of memories) {
      byType[m.type] = (byType[m.type] ?? 0) + 1;
      byPriority[m.priority] = (byPriority[m.priority] ?? 0) + 1;
    }

    return {
      totalMemories: memories.length,
      totalEpisodes: episodes.length,
      byType,
      byPriority,
    };
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  private resolveScopeOwner(scope: MemoryScope): string | null {
    if (scope === 'global') return null;
    if (scope === 'agent') return this.scopeContext.agentId;
    if (scope === 'session') return this.scopeContext.sessionId;
    return null;
  }
}

// ── module-level singleton ──────────────────────────────────────────────────

export const memoryManager = new MemoryManager();
export type Memory = SemanticMemory;
export type { ScopeContext as MemoryScopeContext };

// ── small utilities (private) ──────────────────────────────────────────────

function makeMemoryId(): string {
  return `mem-${cryptoId()}`;
}

// computeExpiresAt / mergeTags / mergeUnique moved to utils/{ttl,merge}.ts
// (review fix #23: thinning manager.ts below the AGENTS.md ≤300 line
// guideline while keeping the MemoryManager class single-source).
