/**
 * services/memory/dreaming/promotion.ts — Deep 阶段晋升执行 + 安全闸
 * （v1.0.28 U5）。
 *
 * 流程（铁律：**preimage 先于任何写操作落盘**）：
 *
 *   1. 取过门候选的完整记忆行（worker dispatch 前重读，防终态漂移）
 *   2. 调 dreaming-promote 脚本做 LLM 重写/合并——LLM 不可用 → skipped，
 *      不产生 preimage、记忆零变化
 *   3. preimage 快照（受影响记忆行 JSON）经 `persistPreimage` 落 dream_runs
 *   4. 确定性校验闸（对齐 openclaw）：
 *        - 每条结果必须带源记忆 id 引用（winnerId ∈ sourceIds ⊆ 候选集）
 *        - 被引用源条目内容丢失率 ≤25%（token 重叠判定）
 *        - 单条内容长度预算内（≤500 字符）
 *      校验失败 → 零写回 + error 返回（编排层落 dream_runs）
 *   5. 写回（memoryManager 唯一入口 + retention.promotePriority 复用）：
 *      winner 提升 priority + 写回重写内容 + promoted_at；loser 标
 *      supersededBy + promoted_at；最后按受影响员工触发 workspace-refresh
 *
 * 幂等：同一 dream_run 重入时，winner 的 promotedAt ≥ run.started_at 的
 * 组整组跳过（不重复晋升、不产生重复 superseded）。
 *
 * IM provenance 确认门不在本模块——编排器（orchestrator Deep 阶段）在调
 * 本模块前已把 imRecallCount>0 的候选分流进 needs_user_confirm 队列。
 */

import { memoryManager } from '../manager';
import { promotePriority } from '../retention';
import { refreshWorkspaceMemoryMd } from '../consolidator/workspace-refresh';
import { scriptRunner, type ScriptOutput } from '../../scriptRunner';
import type { SemanticMemory, MemoryPriority } from '../types';
import type { LlmCredentials } from '../llmCredentials';
import type { DreamCandidate } from './types';

// ── 类型 ────────────────────────────────────────────────────────────────────

/** dreaming-promote 脚本的单条晋升重写结果。 */
export interface DreamPromotionItem {
  /** 存活的源记忆 id（∈ sourceIds） */
  winnerId: string;
  /** 被合并的全部源记忆 id（含 winnerId） */
  sourceIds: string[];
  /** 提炼后的长期记忆表述 */
  content: string;
  subject?: string;
  predicate?: string;
  tags?: string[];
  reason?: string;
}

export interface DreamPromoteScriptOutput {
  promotions: DreamPromotionItem[];
  notes?: string;
}

export interface DreamPromotionInput {
  runId: string;
  /** 所在 dream_run 的 started_at（ISO）——幂等判定基准 */
  runStartedAt: string;
  /** 过门候选（IM 确认门已在上游分流，这里只有可自动写回的） */
  candidates: DreamCandidate[];
  llm: LlmCredentials;
  /** 编排层注入：把 preimage JSON 落 dream_runs.preimage_json。 */
  persistPreimage: (preimageJson: string) => Promise<void>;
}

export interface DreamPromotionDeps {
  now?: () => number;
  getMemory?: (id: string) => Promise<SemanticMemory | null>;
  runScript?: (name: string, input: Record<string, unknown>) => Promise<ScriptOutput<DreamPromoteScriptOutput>>;
  updateMemory?: (id: string, patch: Partial<SemanticMemory>) => Promise<unknown>;
  promotePriority?: (memory: SemanticMemory, newPriority: MemoryPriority) => Promise<unknown>;
  refreshWorkspace?: (employeeId: string) => Promise<unknown>;
}

export interface DreamPromotionOutcome {
  status: 'done' | 'skipped' | 'failed';
  reason?: string;
  error?: string;
  /** 实际晋升的 winner id */
  promotedIds: string[];
  /** 本次被标 supersededBy 的 loser id */
  supersededIds: string[];
}

// ── 常量 ────────────────────────────────────────────────────────────────────

/** 晋升结果单条内容长度预算（字符）。 */
export const PROMOTED_CONTENT_MAX = 500;
/** 旧条目内容丢失率上限（> 此值校验失败，零写回）。 */
export const CONTENT_LOSS_TOLERANCE = 0.25;
/** 单条源记忆 token 重叠率低于此值视为「内容丢失」。 */
export const TOKEN_OVERLAP_MIN = 0.5;

const PRIORITY_LADDER: MemoryPriority[] = ['transient', 'short_term', 'long_term', 'permanent'];

// ── 纯函数 ──────────────────────────────────────────────────────────────────

/** 晋升后的下一档 priority（already permanent → 原地）。 */
export function nextPriority(p: MemoryPriority): MemoryPriority {
  const i = PRIORITY_LADDER.indexOf(p);
  return PRIORITY_LADDER[Math.min(i + 1, PRIORITY_LADDER.length - 1)];
}

/**
 * preimage 快照：受影响记忆行的可序列化 JSON。只存安全闸/审计需要的字段，
 * 不整行拷贝（kbSourceIds 等对回退无用）。
 */
export function buildPreimage(memories: SemanticMemory[]): string {
  return JSON.stringify(
    memories.map((m) => ({
      id: m.id,
      priority: m.priority,
      content: m.content,
      subject: m.subject ?? null,
      predicate: m.predicate ?? null,
      tags: m.tags,
      supersededBy: m.supersededBy,
      promotedAt: m.promotedAt ?? null,
      expiresAt: m.expiresAt,
      updatedAt: m.updatedAt,
    })),
  );
}

/**
 * token 化：英文/数字词 + 单 CJK 字。内容丢失判定用集合重叠率——
 * 源记忆的独特 token 有多少出现在重写结果里。
 */
function tokenize(text: string): Set<string> {
  const tokens = text.toLowerCase().match(/[a-z0-9_]+|[一-鿿]/g);
  return new Set(tokens ?? []);
}

/** 源内容在目标内容中的 token 保留率（0-1）。空源 → 1（没什么可丢的）。 */
export function contentPreservedRatio(source: string, target: string): number {
  const src = tokenize(source);
  if (src.size === 0) return 1;
  const dst = tokenize(target);
  let kept = 0;
  for (const t of src) if (dst.has(t)) kept++;
  return kept / src.size;
}

export interface RewriteValidation {
  ok: boolean;
  errors: string[];
}

/**
 * 确定性安全闸。任一校验失败 → ok=false，调用方零写回。
 *
 *   1. 结构：winnerId ∈ sourceIds；sourceIds 非空且 ⊆ 候选 id；
 *      同一源 id 不被两组同时引用
 *   2. 长度：单条 content ≤ PROMOTED_CONTENT_MAX
 *   3. 内容丢失率：被引用的源条目里，token 保留率 < TOKEN_OVERLAP_MIN 的
 *      记为「丢失」；丢失占比 > CONTENT_LOSS_TOLERANCE → 失败
 */
export function validatePromotionRewrite(
  originals: SemanticMemory[],
  promotions: DreamPromotionItem[],
): RewriteValidation {
  const errors: string[] = [];
  const candidateIds = new Set(originals.map((m) => m.id));
  const referenced = new Set<string>();

  for (const [i, p] of promotions.entries()) {
    const label = `promotions[${i}]`;
    if (!p.winnerId || !p.sourceIds.includes(p.winnerId)) {
      errors.push(`${label}: winnerId '${p.winnerId}' 不在 sourceIds 内`);
    }
    if (p.sourceIds.length === 0) {
      errors.push(`${label}: 缺源记忆 id 引用`);
    }
    for (const id of p.sourceIds) {
      if (!candidateIds.has(id)) errors.push(`${label}: 引用了候选集之外的 id '${id}'`);
      if (referenced.has(id)) errors.push(`${label}: 源 id '${id}' 被多组重复引用`);
      referenced.add(id);
    }
    if (!p.content || !p.content.trim()) {
      errors.push(`${label}: content 为空`);
    } else if (p.content.length > PROMOTED_CONTENT_MAX) {
      errors.push(`${label}: content 超长（${p.content.length} > ${PROMOTED_CONTENT_MAX}）`);
    }
  }

  // 内容丢失率：被引用的源条目逐一与所在组的重写结果比对
  const byId = new Map(originals.map((m) => [m.id, m]));
  let lost = 0;
  for (const p of promotions) {
    for (const id of p.sourceIds) {
      const src = byId.get(id);
      if (!src) continue;
      if (contentPreservedRatio(src.content, p.content) < TOKEN_OVERLAP_MIN) lost++;
    }
  }
  if (referenced.size > 0 && lost / referenced.size > CONTENT_LOSS_TOLERANCE) {
    errors.push(`内容丢失率 ${lost}/${referenced.size} 超过 ${CONTENT_LOSS_TOLERANCE * 100}%`);
  }

  return { ok: errors.length === 0, errors };
}

// ── 执行编排 ────────────────────────────────────────────────────────────────

type FullPromotionDeps = Required<DreamPromotionDeps>;

function resolveDeps(deps: DreamPromotionDeps): FullPromotionDeps {
  return {
    now: deps.now ?? (() => Date.now()),
    getMemory: deps.getMemory ?? ((id) => memoryManager.get(id)),
    runScript:
      deps.runScript ?? ((name, input) => scriptRunner.run(name, input)),
    updateMemory: deps.updateMemory ?? ((id, patch) => memoryManager.update(id, patch)),
    promotePriority: deps.promotePriority ?? ((m, p) => promotePriority(m, p)),
    refreshWorkspace: deps.refreshWorkspace ?? ((id) => refreshWorkspaceMemoryMd(id)),
  };
}

/**
 * 执行一次 Deep 晋升。永不抛出——失败收敛进返回值（编排层落
 * dream_runs.error / signals.deep.promotion）。
 */
export async function runDreamPromotion(
  input: DreamPromotionInput,
  deps: DreamPromotionDeps = {},
): Promise<DreamPromotionOutcome> {
  const d = resolveDeps(deps);
  const empty = { promotedIds: [], supersededIds: [] };
  try {
    // 1. 重读完整记忆行（候选只有 snippet；worker dispatch 前重读防漂移）
    const originals: SemanticMemory[] = [];
    for (const c of input.candidates) {
      const m = await d.getMemory(c.memoryId);
      if (m && !m.supersededBy) originals.push(m);
    }
    if (originals.length === 0) {
      return { status: 'skipped', reason: 'memories_missing', ...empty };
    }

    // 2. LLM 重写。不可用 → skipped：不产生 preimage，记忆零变化。
    const res = await d.runScript('dreaming-promote', {
      memories: originals,
      provider: input.llm.provider,
      model: input.llm.model,
      apiKey: input.llm.apiKey,
      baseUrl: input.llm.baseUrl,
      api: input.llm.api,
    });
    if (!res.success || !res.data) {
      return { status: 'skipped', reason: res.error ?? 'promote_script_failed', ...empty };
    }
    const promotions = res.data.promotions ?? [];
    if (promotions.length === 0) {
      return { status: 'skipped', reason: 'no_promotions_proposed', ...empty };
    }

    // 3. preimage 快照先于任何写操作落盘（铁律）。
    await input.persistPreimage(buildPreimage(originals));

    // 4. 确定性校验闸：失败 → 零写回 + error。
    const validation = validatePromotionRewrite(originals, promotions);
    if (!validation.ok) {
      return {
        status: 'failed',
        error: `safety gate rejected rewrite: ${validation.errors.join('; ')}`,
        ...empty,
      };
    }

    // 5. 写回。per-group 幂等：winner 已有本次运行的 promotedAt → 整组跳过。
    const nowIso = new Date(d.now()).toISOString();
    const promotedIds: string[] = [];
    const supersededIds: string[] = [];
    for (const p of promotions) {
      const winner = originals.find((m) => m.id === p.winnerId);
      if (!winner) continue;
      if (winner.promotedAt && winner.promotedAt >= input.runStartedAt) continue;

      const rewritten: SemanticMemory = {
        ...winner,
        content: p.content,
        subject: p.subject ?? winner.subject,
        predicate: p.predicate ?? winner.predicate,
        tags: Array.from(new Set([...(winner.tags ?? []), ...(p.tags ?? [])])),
        promotedAt: nowIso,
      };
      await d.promotePriority(rewritten, nextPriority(winner.priority));
      promotedIds.push(winner.id);

      for (const loserId of p.sourceIds) {
        if (loserId === winner.id) continue;
        const loser = originals.find((m) => m.id === loserId);
        if (!loser || loser.supersededBy === winner.id) continue;
        await d.updateMemory(loserId, { supersededBy: winner.id, promotedAt: nowIso });
        supersededIds.push(loserId);
      }
    }

    // 6. 按受影响员工刷新 MEMORY.md（复用 consolidator workspace-refresh）。
    //    global scope 不出现在 per-employee MEMORY.md，无需刷新。
    const owners = new Set(
      originals
        .filter((m) => promotedIds.includes(m.id) && m.scope === 'agent' && m.scopeOwner)
        .map((m) => m.scopeOwner as string),
    );
    for (const owner of owners) {
      await d.refreshWorkspace(owner).catch(() => {});
    }

    return { status: 'done', promotedIds, supersededIds };
  } catch (err) {
    return {
      status: 'failed',
      error: err instanceof Error ? err.message : String(err),
      promotedIds: [],
      supersededIds: [],
    };
  }
}
