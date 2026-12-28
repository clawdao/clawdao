/**
 * services/memory/consolidator/consolidate.ts — Phase 5 M5.1.
 *
 * Thin orchestrator around the daily-consolidate skill+script. Fetches the
 * full memory list, ships it to the LLM via ScriptRunner, applies deletions +
 * merges, stages promotion candidates on the shared queue.
 *
 * Split out of consolidator.ts (review fix #23).
 */

import { memoryManager } from '../manager';
import { memoryStorage } from '../storage';
import { evictExpired } from '../retention';
import { scriptRunner } from '../../scriptRunner';
import type { SemanticMemory } from '../types';
import { replacePendingPromotions } from './queue';
import type { ConsolidationReport, PromotionProposal } from './types';

interface RawLLMResult {
  deletions?: string[];
  merges?: Array<{
    winnerId?: string;
    loserIds?: string[];
    mergedContent?: string;
    mergedTags?: string[];
    mergedConfidence?: number;
    mergedImportanceScore?: number;
  }>;
  promotions?: PromotionProposal[];
  notes?: string;
}

/**
 * Run the full daily consolidation pass. Safe to call multiple times — the
 * LLM is asked to be conservative and the storage upsert/delete operations
 * are idempotent on the same input.
 */
export async function runDailyConsolidation(options: {
  model?: string;
  provider?: string;
  apiKey?: string;
  /** 自定义 / 本地 provider（ollama 等）的端点，透传给 /api/llm/chat。 */
  baseUrl?: string;
  /** API 协议覆盖，透传给 /api/llm/chat。 */
  api?: string;
  /** When true, only fetch the proposal — don't write back. */
  dryRun?: boolean;
} = {}): Promise<ConsolidationReport> {
  await memoryManager.init();
  const report: ConsolidationReport = {
    ranAt: new Date().toISOString(),
    totalMemories: 0,
    deletions: 0,
    merges: 0,
    promotionsFound: 0,
    expiredEvicted: 0,
    errors: [],
  };

  // ── 1. Evict expired (this is cheap and deterministic — always run) ──
  try {
    const eviction = await evictExpired();
    report.expiredEvicted = eviction.deletedTotal;
    if (eviction.errors.length > 0) {
      report.errors.push(...eviction.errors);
    }
  } catch (err) {
    report.errors.push(`eviction: ${err instanceof Error ? err.message : String(err)}`);
  }

  // ── 2. Fetch the live memory list ───────────────────────────────────
  let memories: SemanticMemory[];
  try {
    memories = await memoryStorage.listAll();
    report.totalMemories = memories.length;
  } catch (err) {
    report.errors.push(`listAll: ${err instanceof Error ? err.message : String(err)}`);
    return report;
  }
  if (memories.length === 0) {
    report.notes = 'no memories to consolidate';
    return report;
  }

  // ── 3. Ask the LLM (via skill+script) for a proposal ────────────────
  const result = await scriptRunner.run<Record<string, unknown>, RawLLMResult>(
    'daily-consolidate',
    {
      memories: memories.map((m) => ({
        id: m.id,
        type: m.type,
        priority: m.priority,
        subject: m.subject ?? null,
        predicate: m.predicate ?? null,
        content: m.content,
        scope: m.scope,
        scopeOwner: m.scopeOwner,
        tags: m.tags,
        confidence: m.confidence,
        importanceScore: m.importanceScore,
        accessCount: m.accessCount,
        kbSourceIds: m.kbSourceIds,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
      })),
      model: options.model,
      provider: options.provider,
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      api: options.api,
    },
  );

  if (!result.success || !result.data) {
    report.errors.push(`consolidate skill failed: ${result.error ?? 'unknown'}`);
    return report;
  }
  const proposal = result.data;
  report.notes = proposal.notes;

  if (options.dryRun) {
    report.deletions = proposal.deletions?.length ?? 0;
    report.merges = proposal.merges?.length ?? 0;
    report.promotionsFound = proposal.promotions?.length ?? 0;
    return report;
  }

  // ── 4. Apply deletions ──────────────────────────────────────────────
  for (const id of proposal.deletions ?? []) {
    try {
      await memoryManager.delete(id);
      report.deletions++;
    } catch (err) {
      report.errors.push(`delete ${id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ── 5. Apply merges ─────────────────────────────────────────────────
  const memoryById = new Map(memories.map((m) => [m.id, m]));
  for (const merge of proposal.merges ?? []) {
    if (!merge.winnerId) continue;
    const winner = memoryById.get(merge.winnerId);
    if (!winner) continue;
    try {
      await memoryManager.update(merge.winnerId, {
        content: merge.mergedContent ?? winner.content,
        tags: Array.isArray(merge.mergedTags) ? merge.mergedTags : winner.tags,
        confidence: typeof merge.mergedConfidence === 'number' ? merge.mergedConfidence : winner.confidence,
        importanceScore:
          typeof merge.mergedImportanceScore === 'number'
            ? merge.mergedImportanceScore
            : winner.importanceScore,
      });
      for (const loserId of merge.loserIds ?? []) {
        if (loserId === merge.winnerId) continue;
        await memoryManager.update(loserId, { supersededBy: merge.winnerId });
      }
      report.merges++;
    } catch (err) {
      report.errors.push(`merge ${merge.winnerId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ── 6. Stash promotion candidates ───────────────────────────────────
  // Don't auto-promote — store the proposals on the queue; UI can show
  // them with a manual "promote" button. Phase 5 M5.2 (promotion.ts) has
  // the apply path when the user opts in.
  report.promotionsFound = proposal.promotions?.length ?? 0;
  if (report.promotionsFound > 0) {
    replacePendingPromotions(proposal.promotions ?? []);
  }

  return report;
}
