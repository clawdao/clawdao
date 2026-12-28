/**
 * services/memory/dreaming/confirm.ts — IM provenance 待确认队列的用户裁决
 * （v1.0.28 U6，计划 U5 确认门的执行入口）。
 *
 * 背景：Deep 阶段把 imRecallCount > 0 的过门候选分流进
 * `dream_runs.signals_json` 的 `deep.needsUserConfirm`（prompt injection
 * 防线，不自动写回）。本模块提供梦境 Tab「确认 / 拒绝」按钮的执行路径：
 *
 *   确认：按 runId 重读 run 信号 → 重建该候选 → 走 promotion.ts 既有
 *         安全闸流程（preimage → LLM 重写 → 校验 → 写回）→ 从
 *         needsUserConfirm 移除并在 deep.decisions 留痕。
 *   拒绝：仅从队列移除 + decisions 留痕，记忆零变化。
 *
 * 终态保护：条目一旦裁决即从 needsUserConfirm 移除——重复点击 / 迟到的
 * 第二次裁决会命中 'not_found'，不会重复晋升（promotion.ts 内部还有
 * promotedAt ≥ runStartedAt 的幂等闸兜底）。
 */

import { memoryStorage } from '../storage';
import {
  runDreamPromotion,
  type DreamPromotionInput,
  type DreamPromotionOutcome,
} from './promotion';
import type { DreamRunRecord } from '../storage/wire';
import type { LlmCredentials } from '../llmCredentials';
import type {
  DreamCandidate,
  DreamDecisionRecord,
  DreamRunSignals,
} from './types';

export interface DreamConfirmDeps {
  now?: () => number;
  getRun?: (id: string) => Promise<DreamRunRecord | null>;
  updateRun?: (run: DreamRunRecord) => Promise<void>;
  /** 无启用 LLM 配置 → 确认无法执行（返回 failed，队列保持不动可重试）。 */
  resolveLlm?: () => LlmCredentials | null;
  runPromotion?: (input: DreamPromotionInput) => Promise<DreamPromotionOutcome>;
}

export type DreamDecisionResult =
  | { status: 'done'; outcome: DreamPromotionOutcome }
  | { status: 'rejected' }
  | { status: 'not_found' }
  | { status: 'failed'; error: string };

type FullDeps = Required<Omit<DreamConfirmDeps, 'resolveLlm'>> & Pick<DreamConfirmDeps, 'resolveLlm'>;

function resolveDeps(deps: DreamConfirmDeps): FullDeps {
  return {
    now: deps.now ?? (() => Date.now()),
    getRun: deps.getRun ?? ((id) => memoryStorage.getDreamRun(id)),
    updateRun: deps.updateRun ?? ((run) => memoryStorage.updateDreamRun(run)),
    resolveLlm: deps.resolveLlm,
    runPromotion: deps.runPromotion ?? ((input) => runDreamPromotion(input)),
  };
}

function safeParseSignals(json: string): DreamRunSignals {
  try {
    return JSON.parse(json) as DreamRunSignals;
  } catch {
    return {};
  }
}

/** 从队列移除 + decisions 留痕，然后落盘。 */
async function settleDecision(
  run: DreamRunRecord,
  signals: DreamRunSignals,
  decision: DreamDecisionRecord,
  updateRun: (run: DreamRunRecord) => Promise<void>,
): Promise<void> {
  if (signals.deep?.needsUserConfirm) {
    signals.deep.needsUserConfirm = signals.deep.needsUserConfirm.filter(
      (item) => item.memoryId !== decision.memoryId,
    );
  }
  if (signals.deep) {
    signals.deep.decisions = [...(signals.deep.decisions ?? []), decision];
  }
  run.signals_json = JSON.stringify(signals);
  await updateRun(run);
}

/**
 * 确认晋升单条待确认候选。永不抛出——失败收敛进返回值。
 *
 * 队列定位语义：needsUserConfirm 只在 run 行内自刷新（新一轮运行会用最新
 * 信号重算队列），所以裁决总是针对「产生该条目的那次运行」的历史信号——
 * 即使期间又跑了新一轮，晋升依据仍是用户当时看到的数据。
 */
export async function confirmDreamPromotion(
  runId: string,
  memoryId: string,
  deps: DreamConfirmDeps = {},
): Promise<DreamDecisionResult> {
  const d = resolveDeps(deps);
  try {
    const run = await d.getRun(runId);
    if (!run) return { status: 'not_found' };
    const signals = safeParseSignals(run.signals_json);
    const item = signals.deep?.needsUserConfirm?.find((i) => i.memoryId === memoryId);
    if (!item) return { status: 'not_found' };

    const llm = d.resolveLlm?.() ?? null;
    if (!llm) {
      // LLM 不可用是瞬态——不动队列，用户可在配置好后重试
      return { status: 'failed', error: 'no_llm_credentials' };
    }

    // 重建候选：promotion 只消费 memoryId（内部重读完整记忆行），其余字段
    // 从 Light 候选补齐，缺了就用队列条目自身的 snippet 兜底。
    const lightCandidate = signals.light?.candidates.find((c) => c.memoryId === memoryId);
    const candidate: DreamCandidate = lightCandidate ?? {
      memoryId,
      subject: null,
      snippet: item.snippet,
      recallCount: 0,
      uniqueQueryCount: 0,
      lastRecalledAt: null,
      accessCount: 0,
      importanceScore: 0,
      imRecallCount: 0,
    };

    const outcome = await d.runPromotion({
      runId: run.id,
      runStartedAt: run.started_at,
      candidates: [candidate],
      llm,
      // 铁律不变：preimage 先于任何写操作落盘。确认时刻的快照与自动晋升
      // 的既有 preimage 合并（按记忆 id 去重），不覆盖历史快照。
      persistPreimage: async (preimageJson) => {
        run.preimage_json = mergePreimageJson(run.preimage_json, preimageJson);
        await d.updateRun(run);
      },
    });

    // 无论晋升子状态如何（done / skipped / failed），条目都已裁决——
    // 安全闸失败不重试（重写质量问题和用户确认无关），skipped（记忆已
    // 消失 / LLM 未产出）同样没有重试意义。
    await settleDecision(run, signals, {
      memoryId,
      action: 'confirmed',
      result: outcome.status,
      at: new Date(d.now()).toISOString(),
    }, d.updateRun);

    return { status: 'done', outcome };
  } catch (err) {
    return { status: 'failed', error: err instanceof Error ? err.message : String(err) };
  }
}

/** 拒绝单条待确认候选：仅从队列移除 + 留痕，记忆零变化。 */
export async function rejectDreamPromotion(
  runId: string,
  memoryId: string,
  deps: DreamConfirmDeps = {},
): Promise<DreamDecisionResult> {
  const d = resolveDeps(deps);
  try {
    const run = await d.getRun(runId);
    if (!run) return { status: 'not_found' };
    const signals = safeParseSignals(run.signals_json);
    const item = signals.deep?.needsUserConfirm?.find((i) => i.memoryId === memoryId);
    if (!item) return { status: 'not_found' };

    await settleDecision(run, signals, {
      memoryId,
      action: 'rejected',
      at: new Date(d.now()).toISOString(),
    }, d.updateRun);
    return { status: 'rejected' };
  } catch (err) {
    return { status: 'failed', error: err instanceof Error ? err.message : String(err) };
  }
}

/** preimage 合并：既有快照（JSON 数组）+ 新快照，按记忆 id 去重。 */
function mergePreimageJson(existing: string | null, incoming: string): string {
  try {
    const a: unknown = existing ? JSON.parse(existing) : [];
    const b: unknown = JSON.parse(incoming);
    if (Array.isArray(a) && Array.isArray(b)) {
      const seen = new Set(a.map((x) => (x as { id?: string })?.id));
      const merged = [...a, ...b.filter((x) => !seen.has((x as { id?: string })?.id))];
      return JSON.stringify(merged);
    }
  } catch {
    // fall through — 任一快照损坏时用新快照兜底
  }
  return incoming;
}
