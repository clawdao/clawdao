/**
 * services/memory/dreaming/scoring.ts — Deep 阶段确定性打分门（v1.0.28 U3）。
 *
 * 纯函数模块：同一输入永远同一输出，零 IO、零时钟依赖（nowMs 由调用方
 * 传入）、零 LLM 调用——可 100% 单测覆盖。
 *
 * 打分公式借鉴 openclaw 6 信号加权（见计划「Key Technical Decisions」）：
 *
 *   score = relevance * 0.30        ← REM 阶段 LLM 评分输入（0-1）
 *         + frequency * 0.24        ← min(1, ln(1+recallCount) / ln(1+20))，20 次召回 → 1.0
 *         + queryDiversity * 0.15   ← min(1, uniqueQueryCount / 5)，5 个不同 query → 1.0
 *         + recency * 0.15          ← exp(-ageDays / 7)，7 天前 → ≈0.37，30 天前 → ≈0.014
 *         + consolidation * 0.10    ← min(1, reinforcementCount / 3)，3 次强化 → 1.0
 *         + conceptualRichness * 0.06 ← REM 阶段 LLM 评分输入（0-1）
 *
 * 阈值门（三个条件同时满足才 passed）：
 *   score >= minScore（含边界——「恰好等于」过门，行为确定）
 *   recallCount >= minRecallCount
 *   uniqueQueryCount >= minUniqueQueries
 *
 * 注意：relevance + conceptualRichness 合计 36% 权重来自 REM 阶段 LLM
 * 评分——「确定性」只对打分函数本身成立，不声称整条管线无 LLM 依赖。
 * 缺字段（旧数据 / REM 未产出评分）一律按 0 处理，不抛错、不 NaN。
 *
 * 校准程序（计划 U3 要求）：默认值取 openclaw 参考值，上线后按 dream_runs
 * 统计回归调整——观察过门率（passed/候选数）与晋升后 30 天存活率
 * （non-superseded 且被 recall ≥1），过松调高 minScore，过严反之。
 * 阈值参数化留给 settings 可调口（U6 梦境 Tab）。
 */

// ── 权重（对齐 openclaw，合计 1.00）────────────────────────────────────────

export const DREAM_SCORE_WEIGHTS = {
  relevance: 0.3,
  frequency: 0.24,
  queryDiversity: 0.15,
  recency: 0.15,
  consolidation: 0.1,
  conceptualRichness: 0.06,
} as const;

// ── 阈值（参数化，默认值为 openclaw 参考值）────────────────────────────────

export interface DreamScoreThresholds {
  /** 加权总分下限（含边界）。默认 0.6。 */
  minScore: number;
  /** 窗口内 recall 次数下限。默认 3。 */
  minRecallCount: number;
  /** 窗口内 distinct query 数下限（防单一 query 重复刷）。默认 2。 */
  minUniqueQueries: number;
}

export const DEFAULT_DREAM_THRESHOLDS: DreamScoreThresholds = {
  minScore: 0.6,
  minRecallCount: 3,
  minUniqueQueries: 2,
};

// ── 输入 / 输出 ─────────────────────────────────────────────────────────────

export interface DreamScoreSignals {
  /** 窗口内 recall 次数 */
  recallCount: number;
  /** 窗口内 distinct query 数 */
  uniqueQueryCount: number;
  /** 窗口内最近一次召回（ISO）；null = 无召回 → recency 0 */
  lastRecalledAt: string | null;
  /** 累计访问计数（memories_v2.access_count）。当前不直接参与打分，
   *  保留在输入里供校准分析与未来权重调整。 */
  accessCount: number;
  /** Light/REM 强化计数（同一主题被反复巩固的次数）；缺省 0 */
  reinforcementCount?: number;
  /** REM 阶段 LLM 产出的相关性评分（0-1）；缺省 0 */
  relevance?: number;
  /** REM 阶段 LLM 产出的概念丰富度评分（0-1）；缺省 0 */
  conceptualRichness?: number;
}

export interface DreamScoreBreakdown {
  relevance: number;
  frequency: number;
  queryDiversity: number;
  recency: number;
  consolidation: number;
  conceptualRichness: number;
}

export interface DreamScoreResult {
  /** 加权总分，[0,1] */
  score: number;
  /** 是否过阈值门 */
  passed: boolean;
  /** 各信号归一化后的分项（已乘权重前的 [0,1] 值），供审计与校准 */
  breakdown: DreamScoreBreakdown;
}

// ── 归一化常数（公式里的魔数集中在此，校准时只改这里）─────────────────────

/** frequency：log 缩放饱和点——20 次召回 → 1.0 */
const FREQUENCY_SATURATION = 20;
/** queryDiversity：5 个不同 query → 1.0 */
const DIVERSITY_SATURATION = 5;
/** recency：指数衰减时间常数（天）。exp(-age/τ)，τ=7 → 一周前 ≈0.37 */
const RECENCY_TAU_DAYS = 7;
/** consolidation：3 次强化 → 1.0 */
const REINFORCEMENT_SATURATION = 3;

// ── 打分函数 ────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;

/**
 * 计算候选记忆的晋升得分。纯函数——`nowMs` 显式传入保证可复现。
 */
export function scoreCandidate(
  signals: DreamScoreSignals,
  nowMs: number,
  thresholds: DreamScoreThresholds = DEFAULT_DREAM_THRESHOLDS,
): DreamScoreResult {
  const breakdown: DreamScoreBreakdown = {
    relevance: clamp01(signals.relevance ?? 0),
    frequency: clamp01(Math.log1p(Math.max(0, signals.recallCount)) / Math.log1p(FREQUENCY_SATURATION)),
    queryDiversity: clamp01(Math.max(0, signals.uniqueQueryCount) / DIVERSITY_SATURATION),
    recency: recencyScore(signals.lastRecalledAt, nowMs),
    consolidation: clamp01(Math.max(0, signals.reinforcementCount ?? 0) / REINFORCEMENT_SATURATION),
    conceptualRichness: clamp01(signals.conceptualRichness ?? 0),
  };

  const score =
    breakdown.relevance * DREAM_SCORE_WEIGHTS.relevance +
    breakdown.frequency * DREAM_SCORE_WEIGHTS.frequency +
    breakdown.queryDiversity * DREAM_SCORE_WEIGHTS.queryDiversity +
    breakdown.recency * DREAM_SCORE_WEIGHTS.recency +
    breakdown.consolidation * DREAM_SCORE_WEIGHTS.consolidation +
    breakdown.conceptualRichness * DREAM_SCORE_WEIGHTS.conceptualRichness;

  const passed =
    score >= thresholds.minScore &&
    signals.recallCount >= thresholds.minRecallCount &&
    signals.uniqueQueryCount >= thresholds.minUniqueQueries;

  return { score, passed, breakdown };
}

/** 指数衰减：exp(-ageDays / τ)。无召回时间（null/非法值）→ 0。 */
function recencyScore(lastRecalledAt: string | null, nowMs: number): number {
  if (!lastRecalledAt) return 0;
  const ts = Date.parse(lastRecalledAt);
  if (!Number.isFinite(ts)) return 0;
  const ageDays = Math.max(0, (nowMs - ts) / DAY_MS);
  return Math.exp(-ageDays / RECENCY_TAU_DAYS);
}

function clamp01(v: number): number {
  if (Number.isNaN(v)) return 0;
  return Math.max(0, Math.min(1, v));
}
