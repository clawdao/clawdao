/**
 * proactiveRecall — automatic memory recall before sending user input.
 *
 * v1.0.12 — 数字员工记忆系统深化。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.12。
 *
 * Given a user input, find the top-K most relevant facts and inject them
 * into the system prompt.  Two scoring strategies:
 *  - `vector`: cosine similarity using the embedding
 *  - `keyword`: token overlap (offline fallback)
 */
import { getFacts, markAccessed, type MemoryFact } from './longTerm';
import { llmEmbed } from '../llm';
import { buildLlmDispatchContext } from '../llm/dispatchContext';

export type RecallStrategy = 'vector' | 'keyword' | 'auto';

export interface RecallResult {
  facts: MemoryFact[];
  strategy: 'vector' | 'keyword';
  /** Total tokens consumed by the returned facts (rough estimate). */
  tokenCount: number;
}

const MAX_FACTS = 3;
const MAX_TOKEN_BUDGET = 500;
const APPROX_TOKENS_PER_CHAR = 0.25;

export interface RecallOptions {
  topK?: number;
  maxTokenBudget?: number;
  strategy?: RecallStrategy;
  userId?: string;
}

/**
 * Recall top-K facts relevant to the input.
 *
 * Strategy:
 *  - 'vector': cosine similarity between input embedding and fact embeddings
 *  - 'keyword': token overlap fallback (always available)
 *  - 'auto': try vector first; fall back to keyword if no embeddings exist
 *
 * Plan 037-A: the model context comes from the store snapshot via
 * `buildLlmDispatchContext()`（原 modelState 参数已随 dispatch 收敛移除）。
 */
export async function recall(
  input: string,
  options: RecallOptions = {},
): Promise<RecallResult> {
  const topK = options.topK ?? MAX_FACTS;
  const tokenBudget = options.maxTokenBudget ?? MAX_TOKEN_BUDGET;
  const strategy = options.strategy ?? 'auto';
  const userId = options.userId ?? 'default';

  const facts = getFacts(userId);
  if (facts.length === 0) return { facts: [], strategy: 'keyword', tokenCount: 0 };

  let effectiveStrategy: 'vector' | 'keyword' = 'keyword';
  let scored: Array<{ fact: MemoryFact; score: number }> = [];

  const hasEmbeddings = facts.some((f) => Array.isArray(f.embedding) && f.embedding.length > 0);
  if ((strategy === 'vector' || (strategy === 'auto' && hasEmbeddings)) && hasEmbeddings) {
    try {
      const inputEmbedding = await embed(input);
      scored = facts
        .map((f) => ({
          fact: f,
          score: f.embedding ? cosineSimilarity(inputEmbedding, f.embedding) : 0,
        }))
        .filter((s) => s.score > 0.1)
        .sort((a, b) => b.score - a.score);
      effectiveStrategy = 'vector';
    } catch (err) {
      console.warn('[proactiveRecall] vector scoring failed, falling back to keyword:', err);
    }
  }

  if (scored.length === 0) {
    // Keyword fallback
    const tokens = tokenize(input);
    if (tokens.size === 0) return { facts: [], strategy: 'keyword', tokenCount: 0 };
    scored = facts
      .map((f) => {
        const factTokens = tokenize(`${f.content} ${f.tags.join(' ')}`);
        let overlap = 0;
        for (const t of tokens) if (factTokens.has(t)) overlap += 1;
        const score = overlap / Math.max(1, factTokens.size);
        return { fact: f, score };
      })
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score);
    effectiveStrategy = 'keyword';
  }

  // Apply token budget + topK
  const selected: MemoryFact[] = [];
  let tokenCount = 0;
  for (const { fact } of scored) {
    if (selected.length >= topK) break;
    const tokens = Math.ceil(fact.content.length * APPROX_TOKENS_PER_CHAR);
    if (tokenCount + tokens > tokenBudget) break;
    selected.push(fact);
    tokenCount += tokens;
    markAccessed(fact.id, userId);
  }

  return { facts: selected, strategy: effectiveStrategy, tokenCount };
}

/** Format a recall result as a system-prompt snippet. */
export function formatAsPromptSnippet(result: RecallResult): string {
  if (result.facts.length === 0) return '';
  const lines = result.facts.map((f, i) => `${i + 1}. ${f.content}`);
  return [
    '[记忆回溯] 以下是关于用户的历史记忆片段（按相关度排序）：',
    ...lines,
    '',
  ].join('\n');
}

// ── Helpers ────────────────────────────────────────────────────────────────

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2),
  );
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Embed an input via the resolved LLM entry (Plan 037-A unified
 * `llmEmbed({ useCase: 'memory-embed' })` — model id comes from the
 * resolved entry, no hardcoded `text-embedding-3-small`). Falls back to
 * a hash-based pseudo-embedding (deterministic but not semantic) when
 * no entry resolves or the call fails.
 */
async function embed(input: string): Promise<number[]> {
  try {
    const { vectors } = await llmEmbed(
      { useCase: 'memory-embed', input: [input.slice(0, 8000)] },
      buildLlmDispatchContext(),
    );
    if (!vectors[0] || vectors[0].length === 0) throw new Error('no embedding in reply');
    return vectors[0];
  } catch (err) {
    console.warn('[proactiveRecall] embed() failed, using hash fallback:', err);
    return hashEmbedding(input);
  }
}

function hashEmbedding(input: string): number[] {
  const dim = 1536;
  const vec = new Array<number>(dim).fill(0);
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    const idx = (code * 31 + i) % dim;
    vec[idx] += 1;
  }
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  return vec.map((v) => v / norm);
}
