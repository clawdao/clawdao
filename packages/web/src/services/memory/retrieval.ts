/**
 * services/memory/retrieval.ts — Phase 1 M1.4
 *
 * Unified retrieval engine — the single entry point sessions use to fetch
 * "what should I know right now" from the memory + KB stack. Combines:
 *
 *   1. Semantic memory full-text search (memoryStorage.ftsSearch)
 *   2. Recent + important memory boost (scoped to current agent/session)
 *   3. Episode search (recent + entity-matching)
 *   4. KB vector retrieval (existing retrieveDefault)
 *   5. Dedup + rerank (deterministic scoring; LLM rerank is a future skill)
 *   6. Format within a token budget, return both raw chunks and a ready-to-
 *      inject prompt fragment.
 *
 * Designed in docs/plans/v2/2.16-self-evolution/2026-06-13-001-feat-memory-system-redesign.md
 * (Flow 2) and 002 (token budget control, format examples).
 *
 * The LLM-driven rerank step is intentionally NOT implemented here — when
 * we have data on retrieval quality we'll add a `memory-rerank.skill.md`
 * via ScriptRunner and call it from `rerankWithLLM()`. For now the
 * scoring formula is purely deterministic.
 */

import { memoryStorage } from './storage';
import { memoryManager } from './manager';
import { queryHash } from './utils/hash';
// ⭐ v1.0.35 / plan 127 —— 相对时间**只有一份实现**（原先这里另抄了一份）。
//   提示词语境要用绝对日期（模型不知道「现在」），⇒ 传 `absoluteAfterDays: 30`。
import { formatRelativeTime } from '../../utils/relativeTime';
import type { SemanticMemory, Episode, MemoryScope } from './types';
import { retrieveDefault } from '../knowledgeBase/retriever';
import type { RetrievedChunk } from '@clawdao/shared-types';
// ⭐ 2026-11-30 —— 梦境日记第五路召回。梦境产物（REM 主题/候选）只存在于
//   dream_runs.signals_json 与 DREAMS.md，此前四路召回（memories FTS / scope
//   基线 / episodes / KB）都不读它们 ⇒ 「只在日记里的知识」CEO 永远看不到。
import {
  readDreamsMd,
  parseDiaryEntries,
  type DreamDiaryCandidate,
} from './dreaming/diary';

// ── public types ───────────────────────────────────────────────────────────

export interface RetrievalContext {
  /** Current employee / agent ID, or null for CEO/global sessions. */
  agentId: string | null;
  /** Current session ID — required to scope SESSION memories. */
  sessionId: string | null;
  /** KB IDs bound to this session. Empty = skip KB step. */
  knowledgeBaseIds: string[];
  /**
   * v1.0.28 Dreaming U1: 检索集成点 label（session / ceo / im / pi /
   * context-injection），写进 memory_recall_events.source 供梦境统计
   * 召回来源分布。省略时埋点落 'unknown'。
   */
  source?: string;
}

export interface RetrievalBudget {
  /** Max characters (approx tokens / 2) for the formatted output. */
  maxChars: number;
  /** Max semantic memories to include. */
  maxMemories: number;
  /** Max episodes to include. */
  maxEpisodes: number;
  /** Max KB chunks to include. */
  maxKBChunks: number;
  /** Max dream-diary candidates to include (未扎根，标记为线索). */
  maxDreamCandidates: number;
}

export const DEFAULT_BUDGET: RetrievalBudget = {
  maxChars: 4000,
  maxMemories: 15,
  maxEpisodes: 3,
  maxKBChunks: 5,
  maxDreamCandidates: 5,
};

export interface RetrievedMemoryItem {
  memory: SemanticMemory;
  score: number;
  reason: 'fts' | 'recent' | 'important' | 'scope-baseline';
}

export interface RetrievedEpisodeItem {
  episode: Episode;
  score: number;
}

export interface UnifiedRetrievalResult {
  memories: RetrievedMemoryItem[];
  episodes: RetrievedEpisodeItem[];
  kbChunks: RetrievedChunk[];
  /** 梦境日记命中的候选（未扎根，作为线索注入）。 */
  dreamCandidates: DreamCandidateHit[];
  /** Ready-to-inject prompt fragment. Empty string when nothing was found. */
  promptFragment: string;
  /** Retrieval debug info — useful for the UI and for tuning. */
  debug: {
    ftsMs: number;
    kbMs: number;
    totalMs: number;
    rawMemoryCount: number;
    rawKbCount: number;
  };
}

/** 一条与查询相关的梦境候选（含匹配度）。 */
export interface DreamCandidateHit {
  candidate: DreamDiaryCandidate;
  /** 命中的查询 token 数（用于排序）。 */
  matchedTokens: number;
  /** 候选所在日记条目的日期（可能为 null）。 */
  diaryDate: string | null;
}

// ── public API ─────────────────────────────────────────────────────────────

/**
 * Retrieve unified context for the given query. Safe to call concurrently;
 * the underlying stores handle their own locking. Falls back gracefully when
 * the KB is empty or unconfigured (no throw).
 */
export async function unifiedRetrieve(
  query: string,
  context: RetrievalContext,
  budget: Partial<RetrievalBudget> = {},
): Promise<UnifiedRetrievalResult> {
  await memoryManager.init();
  const start = performance.now();
  // Filter out undefined values from budget so spread doesn't override defaults
  const cleanBudget: Partial<RetrievalBudget> = {};
  for (const key of Object.keys(DEFAULT_BUDGET) as Array<keyof RetrievalBudget>) {
    if (budget[key] !== undefined) cleanBudget[key] = budget[key];
  }
  const b: RetrievalBudget = { ...DEFAULT_BUDGET, ...cleanBudget };

  // ── 1. Multi-way recall (in parallel) ─────────────────────────────────
  const ftsStart = performance.now();
  const kbStart = performance.now();

  const [ftsMemories, scopeMemories, episodes, kbChunks, dreamHits] = await Promise.all([
    memoryStorage.ftsSearch(query, Math.max(b.maxMemories * 3, 15)).catch((err) => {
      console.warn('[unifiedRetrieve] fts failed:', err);
      return [] as SemanticMemory[];
    }),
    listVisibleMemories(context).catch((err) => {
      console.warn('[unifiedRetrieve] scope list failed:', err);
      return [] as SemanticMemory[];
    }),
    recentEpisodes(b.maxEpisodes * 2).catch((err) => {
      console.warn('[unifiedRetrieve] episode list failed:', err);
      return [] as Episode[];
    }),
    retrieveKBSafely(query, context.knowledgeBaseIds, b.maxKBChunks),
    retrieveDreamCandidatesSafely(query, b.maxDreamCandidates),
  ]);

  const ftsMs = performance.now() - ftsStart;
  const kbMs = performance.now() - kbStart;

  // ── 2. Merge memories + score ─────────────────────────────────────────
  const merged = mergeMemories(ftsMemories, scopeMemories, query, context);
  const topMemories = merged.slice(0, b.maxMemories);

  // ── 3. Score episodes ────────────────────────────────────────────────
  const scoredEpisodes = scoreEpisodes(episodes, query).slice(0, b.maxEpisodes);

  // ── 4. Build prompt fragment within budget ───────────────────────────
  const promptFragment = formatWithinBudget(topMemories, scoredEpisodes, kbChunks, dreamHits, b);

  // ── 5. Side-effect: bump access counts on the memories we showed ────
  bumpAccessAsync(topMemories, query, context);

  return {
    memories: topMemories,
    episodes: scoredEpisodes,
    kbChunks,
    dreamCandidates: dreamHits,
    promptFragment,
    debug: {
      ftsMs: Math.round(ftsMs),
      kbMs: Math.round(kbMs),
      totalMs: Math.round(performance.now() - start),
      rawMemoryCount: ftsMemories.length + scopeMemories.length,
      rawKbCount: kbChunks.length,
    },
  };
}

// ── retrieval helpers ──────────────────────────────────────────────────────

/**
 * Review fix #35: previously this function duplicated `memoryManager.listVisible`.
 * Now it forwards to the manager with an explicit scope override so the
 * scope-union logic lives in exactly one place.
 */
async function listVisibleMemories(ctx: RetrievalContext): Promise<SemanticMemory[]> {
  return memoryManager.listVisible({
    agentId: ctx.agentId,
    sessionId: ctx.sessionId,
  });
}

async function recentEpisodes(limit: number): Promise<Episode[]> {
  const all = await memoryStorage.listAllEpisodes();
  return all.slice(0, limit); // already DESC by ended_at
}

async function retrieveKBSafely(
  query: string,
  kbIds: string[],
  topK: number,
): Promise<RetrievedChunk[]> {
  if (!query.trim() || kbIds.length === 0) return [];
  try {
    const chunks = await retrieveDefault(query, kbIds);
    return chunks.slice(0, topK);
  } catch (err) {
    // Most common failure: embedding provider not configured. That's OK —
    // unified retrieval should still work without KB.
    console.warn('[unifiedRetrieve] KB retrieval failed:', err);
    return [];
  }
}

/**
 * 只搜最近 N 条日记的候选（太老的梦境线索价值低，且控制扫描成本）。
 */
const DREAM_SEARCH_WINDOW_ENTRIES = 10;

/**
 * ⭐ 第五路召回：梦境日记候选（2026-11-30）。
 *
 * 梦境巩固的产物（REM 主题/候选条目）只存在于 DREAMS.md 与
 * dream_runs.signals_json，不进 memories_v2 —— 没走完 Deep 晋升的知识
 * （例如「OpenScreen 竖屏录屏配置配方」）此前对四路召回完全不可见。
 * 这里按 token 重叠从**最近的日记条目**里捞相关候选，作为
 * 「未扎根的线索」注入（调用方拿到的是 leads，不是已验证事实）。
 * 文件不存在/读失败 ⇒ 静默返回 []（永不影响检索主链路）。
 */
async function retrieveDreamCandidatesSafely(
  query: string,
  maxHits: number,
): Promise<DreamCandidateHit[]> {
  if (!query.trim() || maxHits <= 0) return [];
  try {
    const content = await readDreamsMd();
    if (!content) return [];
    const entries = parseDiaryEntries(content).slice(-DREAM_SEARCH_WINDOW_ENTRIES);
    if (entries.length === 0) return [];

    const queryTokens = tokenizeForOverlap(query.toLowerCase());
    if (queryTokens.size === 0) return [];

    const hits: DreamCandidateHit[] = [];
    for (const entry of entries) {
      for (const candidate of entry.candidates) {
        if (!candidate.text.trim()) continue;
        const candTokens = tokenizeForOverlap(candidate.text.toLowerCase());
        let matched = 0;
        for (const tok of candTokens) {
          if (queryTokens.has(tok)) matched++;
        }
        if (matched > 0) {
          hits.push({ candidate, matchedTokens: matched, diaryDate: entry.date });
        }
      }
    }
    return hits
      .sort((a, b) => b.matchedTokens - a.matchedTokens)
      .slice(0, maxHits);
  } catch (err) {
    console.warn('[unifiedRetrieve] dream diary search failed:', err);
    return [];
  }
}

/**
 * ⭐ 2026-11-30 记忆/梦境审计修复 —— 梦境候选检索的**公开入口**。
 *
 * 仅供 `services/bus/memorySearchBridge.ts`（sidecar `memory_search` 工具
 * 的桌面端应答）使用：员工/CEO 主动查记忆时，除 memories_v2 命中外，
 * 还要能捞到「只在梦境日记里」的候选——否则审计发现的
 * 「CEO 检索不到只在日记里的知识」会在主动查询路径上复现。
 * 统一检索内部仍走 `retrieveDreamCandidatesSafely`（私有，不外泄）。
 */
export async function searchDreamCandidates(
  query: string,
  maxHits: number,
): Promise<DreamCandidateHit[]> {
  return retrieveDreamCandidatesSafely(query, maxHits);
}

// ── scoring ────────────────────────────────────────────────────────────────

function mergeMemories(
  fts: SemanticMemory[],
  scope: SemanticMemory[],
  query: string,
  ctx: RetrievalContext,
): RetrievedMemoryItem[] {
  const lowerQuery = query.toLowerCase();
  const queryTokens = tokenizeForOverlap(lowerQuery);
  const map = new Map<string, RetrievedMemoryItem>();

  for (const m of fts) {
    map.set(m.id, { memory: m, score: scoreMemory(m, 'fts', lowerQuery, ctx), reason: 'fts' });
  }

  // Scope memories that pass *any* of the following get added even if they
  // didn't match FTS — they're the baseline context:
  //
  //   1. **Query-overlap & not noise** — the record shares at least one
  //      token with the query AND has importance >= BASELINE_IMPORTANCE.
  //      This is the new path added for memory-routing fix #2: it lets
  //      mid-importance records with relevant content (e.g. the
  //      "今天是你ClawDao的生日" record at importance 0.5 with the query
  //      "daoclaw的生日是哪天?") into the prompt fragment when the FTS5
  //      side misses them. Previously the bar was 0.7 and the record was
  //      dropped.
  //   2. **Recently accessed** (last 24h) — any importance.
  //   3. **Very important** (importance >= 0.7) — the old path, kept as
  //      a fallback for "always-shown" baseline context (e.g. user
  //      preferences, hard rules).
  //
  // Records that match NEITHER the query nor a recent/important gate
  // stay out — they would just be noise that dilutes the LLM's
  // attention.
  const now = Date.now();
  for (const m of scope) {
    if (map.has(m.id)) continue;

    const recencyMs = m.lastAccessedAt ? now - Date.parse(m.lastAccessedAt) : Infinity;
    const isRecent = recencyMs < 24 * 3600 * 1000;
    const isVeryImportant = m.importanceScore >= 0.7;
    const hasQueryOverlap = queryTokens.size > 0 && memOverlapsQuery(m, queryTokens);

    let reason: RetrievedMemoryItem['reason'] | null = null;
    if (hasQueryOverlap && m.importanceScore >= BASELINE_IMPORTANCE) {
      reason = 'important';
    } else if (isRecent) {
      reason = 'recent';
    } else if (isVeryImportant) {
      reason = 'important';
    }
    if (reason === null) continue;

    map.set(m.id, {
      memory: m,
      score: scoreMemory(m, reason, lowerQuery, ctx),
      reason,
    });
  }

  return Array.from(map.values()).sort((a, b) => b.score - a.score);
}

/**
 * Minimum importance for a scope-baseline record to be admitted via the
 * query-overlap gate. Lower than the old hard threshold (0.7) so that
 * mid-importance records (e.g. 0.5) that *do* contain query tokens still
 * surface — that's exactly the case the memory-routing fix targets.
 */
const BASELINE_IMPORTANCE = 0.4;

/**
 * Tokenize a string the same way the Rust FTS5 side does
 * (`tokenize_for_fts` in `database.rs`): CJK runs are split into
 * overlapping 2-character bigrams, Latin/digit runs are kept whole
 * (after splitting on non-letter boundaries via Unicode word
 * segmentation). This keeps the TypeScript surface-overlap check
 * consistent with what FTS5 indexes — otherwise we'd admit a record
 * via overlap that FTS5 wouldn't, or vice versa.
 *
 * Returns a Set of lowercase tokens.
 */
function tokenizeForOverlap(input: string): Set<string> {
  const out = new Set<string>();
  if (!input) return out;
  // Intl.Segmenter gives us Unicode-standard word boundaries — CJK
  // characters are part of a "word" by default, so we then walk the
  // word's characters and partition CJK vs Latin ourselves.
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
  for (const { segment } of segmenter.segment(input)) {
    let latinRun = '';
    let cjkRun: string[] = [];
    const flushLatin = () => {
      if (latinRun.length > 1) out.add(latinRun.toLowerCase());
      latinRun = '';
    };
    const flushCjk = () => {
      if (cjkRun.length >= 2) {
        for (let i = 0; i < cjkRun.length - 1; i++) {
          out.add(cjkRun[i] + cjkRun[i + 1]);
        }
      } else if (cjkRun.length === 1) {
        out.add(cjkRun[0]);
      }
      cjkRun = [];
    };
    for (const ch of segment) {
      if (isCjk(ch)) {
        if (latinRun) flushLatin();
        cjkRun.push(ch);
      } else {
        if (cjkRun.length) flushCjk();
        latinRun += ch;
      }
    }
    if (latinRun) flushLatin();
    if (cjkRun.length) flushCjk();
  }
  return out;
}

function isCjk(ch: string): boolean {
  const code = ch.codePointAt(0);
  if (code === undefined) return false;
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||   // CJK Unified Ideographs
    (code >= 0x3400 && code <= 0x4dbf) ||   // CJK Extension A
    (code >= 0xf900 && code <= 0xfaff) ||   // CJK Compatibility Ideographs
    (code >= 0x20000 && code <= 0x2a6df) || // CJK Extension B
    (code >= 0x2a700 && code <= 0x2b73f) || // CJK Extension C
    (code >= 0x2b740 && code <= 0x2b81f) || // CJK Extension D
    (code >= 0x2b820 && code <= 0x2ceaf) || // CJK Extension E
    (code >= 0x2ceb0 && code <= 0x2ebef)    // CJK Extension F
  );
}

/**
 * Does the memory's content/subject share at least one token with the
 * query? Used by `mergeMemories` to admit baseline records into context
 * even when FTS5 missed them. Tokens are computed via `tokenizeForOverlap`
 * (CJK bigrams + Latin words) so the result agrees with what FTS5 would
 * match on the Rust side.
 */
function memOverlapsQuery(m: SemanticMemory, queryTokens: Set<string>): boolean {
  const haystack = `${m.content} ${m.subject ?? ''}`;
  for (const tok of tokenizeForOverlap(haystack)) {
    if (queryTokens.has(tok)) return true;
  }
  return false;
}

function scoreMemory(
  m: SemanticMemory,
  reason: RetrievedMemoryItem['reason'],
  lowerQuery: string,
  ctx: RetrievalContext,
): number {
  // weighted formula from 2026-06-13-002 (rerank section):
  //   relevance * 0.40 + recency * 0.20 + importance * 0.20 + access_freq * 0.20
  // Each factor is normalized to [0,1].

  const relevance = lowerQuery
    ? approximateRelevance(m, lowerQuery, reason)
    : reason === 'fts' ? 0.6 : 0.3;

  const recency = recencyScore(m);
  const importance = clamp01(m.importanceScore);
  const accessFreq = clamp01(Math.log10(1 + m.accessCount) / 2); // 100 accesses → 1.0

  let base = relevance * 0.4 + recency * 0.2 + importance * 0.2 + accessFreq * 0.2;

  // Scope boost: SESSION > AGENT > GLOBAL (you almost always want session context first)
  if (m.scope === 'session' && m.scopeOwner === ctx.sessionId) base += 0.10;
  else if (m.scope === 'agent' && m.scopeOwner === ctx.agentId) base += 0.05;

  return clamp01(base);
}

function approximateRelevance(
  m: SemanticMemory,
  lowerQuery: string,
  reason: RetrievedMemoryItem['reason'],
): number {
  if (reason === 'fts') {
    // FTS5 already matched — give a baseline and bump by surface-form overlap.
    const overlap = surfaceOverlap(m.content.toLowerCase(), lowerQuery);
    return Math.min(1, 0.55 + overlap * 0.45);
  }
  // For scope-baseline entries: only count surface overlap, lower ceiling.
  return surfaceOverlap(m.content.toLowerCase(), lowerQuery) * 0.5;
}

function surfaceOverlap(a: string, b: string): number {
  if (!a || !b) return 0;
  const aTokens = new Set(a.split(/[\s\p{P}]+/u).filter((t) => t.length > 1));
  const bTokens = b.split(/[\s\p{P}]+/u).filter((t) => t.length > 1);
  if (aTokens.size === 0 || bTokens.length === 0) return 0;
  let hits = 0;
  for (const tok of bTokens) {
    if (aTokens.has(tok)) hits++;
  }
  return hits / bTokens.length;
}

function recencyScore(m: SemanticMemory): number {
  const ts = m.lastAccessedAt ? Date.parse(m.lastAccessedAt) : Date.parse(m.updatedAt);
  if (!Number.isFinite(ts)) return 0.3;
  const ageDays = (Date.now() - ts) / 86_400_000;
  if (ageDays < 1) return 1.0;
  if (ageDays < 7) return 0.7;
  if (ageDays < 30) return 0.4;
  return 0.15;
}

function scoreEpisodes(episodes: Episode[], query: string): RetrievedEpisodeItem[] {
  const lq = query.toLowerCase();
  return episodes
    .map((ep) => {
      const overlap =
        surfaceOverlap(ep.summary.toLowerCase(), lq) +
        surfaceOverlap(ep.goal.toLowerCase(), lq) * 0.5;
      const recency = recencyScore({
        lastAccessedAt: null,
        updatedAt: ep.endedAt,
      } as SemanticMemory);
      const score = clamp01(overlap * 0.55 + recency * 0.25 + clamp01(ep.importanceScore) * 0.2);
      return { episode: ep, score };
    })
    .filter((e) => e.score > 0.15)
    .sort((a, b) => b.score - a.score);
}

// ── output formatting ──────────────────────────────────────────────────────

function formatWithinBudget(
  memories: RetrievedMemoryItem[],
  episodes: RetrievedEpisodeItem[],
  kbChunks: RetrievedChunk[],
  dreamHits: DreamCandidateHit[],
  budget: RetrievalBudget,
): string {
  if (
    memories.length === 0 &&
    episodes.length === 0 &&
    kbChunks.length === 0 &&
    dreamHits.length === 0
  ) {
    return '';
  }

  const parts: string[] = ['# 上下文信息 (自动检索)'];

  if (memories.length > 0) {
    parts.push('\n## 📝 记忆');
    for (const item of memories) {
      const conf = item.memory.confidence;
      parts.push(
        `- [${labelForType(item.memory.type)}] ${item.memory.content} (置信度: ${conf.toFixed(2)})`,
      );
    }
  }

  if (kbChunks.length > 0) {
    parts.push('\n## 📚 知识库参考');
    kbChunks.forEach((c, i) => {
      const src = c.chunk.metadata.sourceDoc;
      const preview = c.chunk.content.slice(0, 160).replace(/\n+/g, ' ');
      parts.push(`- [${i + 1}] ${src}: ${preview}${c.chunk.content.length > 160 ? '…' : ''}`);
    });
  }

  if (dreamHits.length > 0) {
    parts.push(
      '\n## 🌙 梦境候选（未扎根）',
      // 状态要说清：这些是记忆巩固的**候选线索**，不是已验证的记忆。
      '以下内容来自梦境巩固的日记，**尚未扎根为正式记忆**——作为线索使用；',
      '若要引用其细节，可让对应员工读取技能文件或文档核实。',
    );
    for (const hit of dreamHits) {
      const dur = hit.candidate.durability;
      const ref = hit.candidate.memoryId ? `（源记忆 ${hit.candidate.memoryId.slice(0, 14)}…）` : '';
      const date = hit.diaryDate ? ` [${hit.diaryDate}]` : '';
      parts.push(`- [${dur}] ${hit.candidate.text}${ref}${date}`);
    }
  }

  if (episodes.length > 0) {
    parts.push('\n## ⏪ 近期情节');
    for (const item of episodes) {
      const when = formatRelativeTime(item.episode.endedAt, Date.now(), {
        fallback: '未知',
        absoluteAfterDays: 30,
      });
      parts.push(`- [${when}] ${item.episode.summary || item.episode.goal || '(无摘要)'}`);
    }
  }

  let out = parts.join('\n');
  if (out.length > budget.maxChars) {
    out = out.slice(0, budget.maxChars - 30) + '\n…(已截断, 见知识库管理)';
  }
  return out;
}

function labelForType(t: SemanticMemory['type']): string {
  const map: Record<SemanticMemory['type'], string> = {
    fact: '事实',
    preference: '偏好',
    skill: '技能',
    context: '上下文',
    rule: '规则',
    error: '错误',
    experience: '经验',
    persona: '角色',
    org: '组织',
    session_meta: '会话',
  };
  return map[t] ?? t;
}

function clamp01(v: number): number {
  if (Number.isNaN(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

// ── side effects ───────────────────────────────────────────────────────────

function bumpAccessAsync(items: RetrievedMemoryItem[], query: string, ctx: RetrievalContext): void {
  // Fire-and-forget — bumping accessCount must never block the user's
  // message. Failures are logged once at the top.
  if (items.length === 0) return;
  const now = new Date().toISOString();
  const qHash = queryHash(query);
  const source = ctx.source ?? 'unknown';
  (async () => {
    for (const it of items) {
      try {
        await memoryStorage.incrementAccess(it.memory.id, now);
      } catch (err) {
        console.warn('[unifiedRetrieve] bump access failed:', it.memory.id, err);
      }
      // v1.0.28 Dreaming U1: recall 埋点事件流。与 access_count 双写——
      // access_count 是累计计数，recall_events 是带 query/source 的事件流，
      // 梦境 Light 阶段从后者聚合信号。失败静默，绝不影响检索主链路。
      try {
        await memoryStorage.recordRecallEvent({
          memoryId: it.memory.id,
          queryHash: qHash,
          queryText: query,
          score: it.score,
          source,
          now,
        });
      } catch (err) {
        console.warn('[unifiedRetrieve] recall event write failed:', it.memory.id, err);
      }
    }
  })();
}

// Re-export memory scope type for ergonomics
export type { MemoryScope };

/* ── 空间混合检索（plan 166 W1-4 / D5）────────────────────────────── */

/**
 * **空间**的混合检索：FTS5 关键词 + 向量语义。
 *
 * ## 为什么放在这个文件（而不是 `services/space/*`）
 *
 * plan §2 D5：「混合检索统一在 `services/memory/retrieval.ts` 加一路」，
 * 且 global-dev-rules §5.7 禁止 adapter 内自建检索。
 * ⇒ 检索的**实现**只有这一处；`services/space/*` 只负责取数与开关。
 *
 * ## ⚠️ 为什么**不**接进 `unifiedRetrieve`
 *
 * `unifiedRetrieve` 拼的是**记忆上下文**（进提示词的 `promptFragment`）。
 * 把空间向量塞进去会改变记忆召回与 token 预算分配 —— 那是**改既有功能**，
 * 与「不破坏/减少 ClawDao 其他功能」直接冲突。
 * ⇒ 这里作为**独立导出**：调用方（W1-5 的内容检索 UI / 未来的空间搜索）显式调用。
 */
export interface SpaceHybridHit {
  filePath: string;
  /** 命中的正文片段。 */
  content: string;
  /** 来自哪一路：`fts`（关键词，精确）/ `vector`（语义，模糊）。 */
  source: 'fts' | 'vector';
  /** 关键词命中的行号（向量命中没有）。 */
  line: number | null;
  score: number;
}

export interface SpaceHybridResult {
  /** 向量层开关是否开着（关着 ⇒ 向量一路**零模型调用**）。 */
  vectorEnabled: boolean;
  hits: SpaceHybridHit[];
}

/**
 * @param ftsHits 关键词一路的结果（由 `services/search/contentSearch` 提供；
 *                本函数**不**自己再扫一遍文件 —— 行匹配只有 sidecar 一份实现）
 * @param vectorHits 向量一路的结果（`services/space/spaceVector.searchSpaceVectors`）
 */
export function mergeSpaceHybrid(
  ftsHits: Array<{ filePath: string; line: number; text: string }>,
  vectorHits: Array<{ filePath: string | null; content: string; score: number }>,
  opts?: { limit?: number },
): SpaceHybridHit[] {
  const limit = opts?.limit && opts.limit > 0 ? opts.limit : 20;
  const byKey = new Map<string, SpaceHybridHit>();

  // 关键词优先：它是精确命中，行号可跳转
  for (const h of ftsHits) {
    const key = `${h.filePath}\u0000${h.text}`;
    if (byKey.has(key)) continue;
    byKey.set(key, {
      filePath: h.filePath,
      content: h.text,
      source: 'fts',
      line: h.line,
      // 关键词命中固定给 1（排序上压过语义命中），同路再按出现顺序
      score: 1,
    });
  }

  // 语义补充：同一文件同一片段不重复（用片段前缀去重，避免把整段当 key）
  for (const v of vectorHits) {
    if (!v.filePath) continue;
    const key = `${v.filePath}\u0000${v.content}`;
    if (byKey.has(key)) continue;
    byKey.set(key, {
      filePath: v.filePath,
      content: v.content,
      source: 'vector',
      line: null,
      score: v.score,
    });
  }

  return [...byKey.values()]
    .sort((a, b) => {
      if (a.source !== b.source) return a.source === 'fts' ? -1 : 1;
      return b.score - a.score;
    })
    .slice(0, limit);
}
