/**
 * services/memory/kbBridge.ts — Phase 1 M1.7
 *
 * Bridge between SemanticMemory and the existing KB stack. Two directions:
 *
 *   1. **Memory → KB (reference)** — `linkMemoryToMatchingKb(memory)`
 *      After extracting a memory, check if any KB doc covers the same
 *      content. If so, create a MemoryKBLink with relationship='reference'
 *      so retrieval can surface the KB as "more detail available".
 *
 *   2. **KB → Memory (source)** — `onKbDocumentCreated(doc)`
 *      When a KB doc is created/updated, ask an LLM to extract its key
 *      entities + 1-2 sentence summary, then write lightweight FACT/CONTEXT
 *      memories that index those entities. Each gets relationship='source'.
 *
 * The KB→Memory direction is driven by a SKILL.md + script — see
 * `src-tauri/resources/embedded/agent-server/scripts/kb-meta-extract.skill.md` (to be added in
 * Phase 5 / on-demand). For Phase 1 we ship a stub that records the link
 * deterministically without LLM call, leaving the metadata-extraction step
 * as a future enhancement.
 */

import { memoryStorage } from './storage';
import { memoryManager } from './manager';
import { retrieveDefault } from '../knowledgeBase/retriever';
import type { SemanticMemory, MemoryKBLink, MemoryScope } from './types';

// ── Memory → KB direction ──────────────────────────────────────────────────

/**
 * For a freshly-extracted memory, check whether any KB content overlaps.
 * Adds a MemoryKBLink (`reference`) for each matching doc and mirrors the
 * KB IDs onto the memory's `kbSourceIds`.
 *
 * `kbIds` is the list of KB IDs visible to the current session. Pass an
 * empty array to skip (e.g. when the session has no KB binding).
 */
export async function linkMemoryToMatchingKb(
  memory: SemanticMemory,
  kbIds: string[],
  options: { scoreThreshold?: number; maxLinks?: number } = {},
): Promise<MemoryKBLink[]> {
  if (kbIds.length === 0 || !memory.content.trim()) return [];

  const threshold = options.scoreThreshold ?? 0.6;
  const maxLinks = options.maxLinks ?? 3;

  let chunks;
  try {
    chunks = await retrieveDefault(memory.content, kbIds);
  } catch (err) {
    console.warn('[kbBridge] kb search failed:', err);
    return [];
  }

  const matches = chunks.filter((c) => c.score >= threshold).slice(0, maxLinks);
  if (matches.length === 0) return [];

  const now = new Date().toISOString();
  const links: MemoryKBLink[] = [];
  for (const m of matches) {
    // ⭐ plan 166 W0-3 —— kb 与文档都如实取自检索结果。
    //   以前这里写死 `kbIds[0]`（多 KB 场景下链接会挂到错的库），
    //   docId 用 `metadata.sourceDoc`（那是文件名，不是文档 id）。
    const kbId = m.kbId;
    // 老数据（171 之前写入）没有 document_id ⇒ 回落 sourceDoc，保持既有链接可校验。
    const docId = m.documentId ?? m.chunk.metadata.sourceDoc;
    const link: MemoryKBLink = {
      memoryId: memory.id,
      kbId,
      docId,
      chunkIds: [m.chunk.id],
      relationship: 'reference',
      summary: m.chunk.content.slice(0, 200),
      lastVerifiedAt: now,
    };
    try {
      await memoryStorage.upsertKbLink(link);
      links.push(link);
    } catch (err) {
      console.warn('[kbBridge] upsert link failed:', err);
    }
  }

  // Mirror onto the memory itself so retrieval can show "see KB" hints
  // without a join.
  if (links.length > 0) {
    const mergedKbIds = Array.from(new Set([...memory.kbSourceIds, ...links.map((l) => l.kbId)]));
    const mergedSummaries = Array.from(
      new Set([...memory.kbSourceSummaries, ...links.map((l) => l.summary)]),
    );
    try {
      await memoryManager.update(memory.id, {
        kbSourceIds: mergedKbIds,
        kbSourceSummaries: mergedSummaries,
      });
    } catch (err) {
      console.warn('[kbBridge] mirror kbSourceIds failed:', err);
    }
  }

  return links;
}

// ── KB → Memory direction ──────────────────────────────────────────────────

export interface KbDocumentSnapshot {
  kbId: string;
  docId: string;
  /** Display title — sourceDoc field in current KB. */
  title: string;
  /** First N characters or LLM-extracted summary. */
  summary: string;
  /** Optional key entities the doc covers. */
  entities?: string[];
}

/**
 * Called when a KB doc is created or updated. Writes:
 *   - one lightweight CONTEXT memory ("the doc 'X' covers Y") at the
 *     provided scope, so retrieval can surface KB existence even when the
 *     embedding step doesn't fire
 *   - a MemoryKBLink (`source`) for each entity covered
 *
 * Returns the memory created. Returns null if the doc has no usable summary.
 */
export async function onKbDocumentCreated(
  doc: KbDocumentSnapshot,
  options: { scope?: MemoryScope; scopeOwner?: string | null } = {},
): Promise<SemanticMemory | null> {
  const summary = doc.summary?.trim();
  if (!summary) return null;

  const memory = await memoryManager.add({
    type: 'context',
    content: `知识库「${doc.title}」: ${summary.slice(0, 240)}${summary.length > 240 ? '…' : ''}`,
    scope: options.scope ?? 'global',
    scopeOwner: options.scopeOwner ?? null,
    subject: doc.title,
    predicate: 'kb-doc-summary',
    tags: ['kb-bridge', ...(doc.entities ?? [])],
    source: 'kb_bridge',
    priority: 'short_term', // promote on first useful retrieval
    confidence: 0.6,
    importanceScore: 0.55,
    kbSourceIds: [doc.kbId],
    kbSourceSummaries: [summary.slice(0, 200)],
  });

  // One link per entity (or one fallback link for the whole doc).
  const entities = doc.entities && doc.entities.length > 0 ? doc.entities : ['(doc)'];
  const now = new Date().toISOString();
  for (const _entity of entities) {
    try {
      await memoryStorage.upsertKbLink({
        memoryId: memory.id,
        kbId: doc.kbId,
        docId: doc.docId,
        chunkIds: [],
        relationship: 'source',
        summary: summary.slice(0, 200),
        lastVerifiedAt: now,
      });
    } catch (err) {
      console.warn('[kbBridge] onKbDocumentCreated link failed:', err);
    }
  }

  return memory;
}

/**
 * ## 链接校验在哪（plan 166 W2-5）
 *
 * 以前这里有一个 `verifyKbLinks(kbId, existingDocIds)`：零生产调用（死代码），而且
 * **一接就误删活链** —— 它对每条失效链接调 `deleteKbLinksForMemory(memoryId)`，
 * 那是「按 `memory_id` 删**全部**链接」；真值还要调用方自己传（渲染进程拿不到权威清单）。
 *
 * ⇒ 已**删除**，改由 sidecar 的 `mklink_verify` / `mklink_verify_all` 承担
 * （`packages/clawdao/src/server/commands/kb-link-verify.ts`）：
 * 逐条删、fail-closed（判不出来就一个链接都不动）、顺带刷新 `last_verified_at`
 * 并精确摘掉镜像字段里死掉的部分。cron `kb-link-verify` 每 6 小时跑一次。
 */
