/**
 * services/memory/consolidator/promotion.ts — Phase 5 M5.2.
 *
 * Drains the promotion queue (`queue.ts`) and pushes each candidate through
 * the KB chunker/embedder/vectorStore pipeline, then records a `promotion`
 * MemoryKBLink so retrieval can surface "this memory was promoted".
 *
 * Split out of consolidator.ts (review fix #23).
 */

import { memoryManager } from '../manager';
import { memoryStorage } from '../storage';
import { drainPendingPromotions } from './queue';
import type { PromotionProposal, PromotionReport } from './types';

/**
 * Apply a single promotion: push the memory's content to the target KB via
 * the chunker+embedder+vectorStore pipeline, then record a `promotion`
 * MemoryKBLink so retrieval can surface "this memory was promoted; see KB
 * <id>".
 *
 * `targetKbId` defaults to `'promoted-memories'` — callers should create it
 * once in advance (see Settings UI).
 */
export async function promoteMemory(
  proposal: PromotionProposal,
  options: { targetKbId?: string } = {},
): Promise<{ success: boolean; error?: string }> {
  const targetKbId = options.targetKbId ?? 'promoted-memories';
  try {
    const memory = await memoryManager.get(proposal.memoryId);
    if (!memory) return { success: false, error: 'memory not found' };

    // Format the document body — the LLM summary is already in proposal.kbSummary
    const body = [
      `# ${proposal.kbTitle}`,
      '',
      proposal.kbSummary,
      '',
      '## Source Memory',
      `- ID: ${memory.id}`,
      `- Type: ${memory.type}`,
      `- Created: ${memory.createdAt}`,
      `- Tags: ${memory.tags.join(', ') || '—'}`,
      '',
      memory.content,
    ].join('\n');

    // Lazy-import the KB pipeline to avoid pulling it into bundles that
    // never promote (most agents).
    const { chunkText } = await import('../../knowledgeBase/chunker');
    const { embedTexts } = await import('../../knowledgeBase/embedding');
    const { insertChunks } = await import('../../knowledgeBase/vectorStore');

    const source = `promoted-memory-${memory.id}`;
    const chunks = chunkText(body, source, { chunkSize: 500, chunkOverlap: 50, splitBy: 'paragraph' });
    if (chunks.length === 0) return { success: false, error: 'chunker produced 0 chunks' };
    const embeddings = await embedTexts(chunks.map((c) => c.content));
    // ⭐ plan 166 W0-1 —— 带上 filePath ⇒ id 由 sidecar 派生；
    //   链接里必须写**落库后的 id**（sidecar 返回的），不能用手里的 chunk.id。
    const insertedIds = await insertChunks(
      targetKbId,
      chunks.map((c, i) => ({ chunk: c, embedding: embeddings[i], filePath: source })),
    );

    // Record the promotion link
    const now = new Date().toISOString();
    await memoryStorage.upsertKbLink({
      memoryId: memory.id,
      kbId: targetKbId,
      docId: source,
      chunkIds: insertedIds,
      relationship: 'promotion',
      summary: proposal.kbSummary,
      lastVerifiedAt: now,
    });

    // Bump the memory's importance + mirror kbSourceIds for retrieval surface
    await memoryManager.update(memory.id, {
      kbSourceIds: Array.from(new Set([...memory.kbSourceIds, targetKbId])),
      importanceScore: Math.min(1, memory.importanceScore + 0.1),
    });

    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Apply all pending promotions. UI hook for the "promote all" button. */
export async function promotePending(options: { targetKbId?: string } = {}): Promise<PromotionReport> {
  const queue = drainPendingPromotions();
  const report: PromotionReport = {
    total: queue.length,
    succeeded: 0,
    failed: 0,
    errors: [],
    targetKbId: options.targetKbId ?? 'promoted-memories',
  };
  for (const p of queue) {
    const result = await promoteMemory(p, options);
    if (result.success) {
      report.succeeded++;
    } else {
      report.failed++;
      report.errors.push(`${p.memoryId}: ${result.error}`);
    }
  }
  return report;
}
