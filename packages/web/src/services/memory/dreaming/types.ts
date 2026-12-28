/**
 * services/memory/dreaming/types.ts — 梦境（Dreaming）域类型（v1.0.28 U1/U2）。
 *
 * 类型边界：
 *   - wire record（snake_case）在 storage/wire.ts（DreamRunRecord / RecallStatRecord）
 *   - 本文件是编排层领域类型：频率设置 / 候选 / 信号载荷 / 阶段标记
 *
 * 背景：docs/plans/v1/v1.0.28/2026-08-27-001-feat-dreaming-memory-consolidation-plan.md
 */

// ── 频率设置 ────────────────────────────────────────────────────────────────

/**
 * 5 档预设频率（计划：v1 只支持预设，不支持自定义 cron 表达式）。
 * 语义均为「过点补跑」——应用未打开错过时点，下次打开补跑。
 */
export const DREAM_FREQUENCIES = [
  'nightly-3am',   // 每晚 03:00（默认，与 daily-consolidate 同时段）
  'midnight',      // 每天 00:00
  'twice-daily',   // 每天 03:00 + 15:00
  'every-6h',      // 距上次运行 ≥ 6 小时
  'weekly-sunday', // 每周日 03:00
] as const;
export type DreamFrequency = typeof DREAM_FREQUENCIES[number];

export interface DreamingSettings {
  enabled: boolean;
  frequency: DreamFrequency;
}

export const DEFAULT_DREAMING_SETTINGS: DreamingSettings = {
  enabled: true,
  frequency: 'nightly-3am',
};

// ── 运行记录 ────────────────────────────────────────────────────────────────

/** dream_runs.phase：gate = shouldRun 未过（skipped 行）；light/rem/deep = 检查点。 */
export type DreamPhase = 'gate' | 'light' | 'rem' | 'deep';

/** dream_runs.status */
export type DreamRunStatus = 'running' | 'success' | 'skipped' | 'failed';

// ── Light 阶段候选与信号 ────────────────────────────────────────────────────

/** Light 阶段聚合出的候选记忆 + 信号摘要。 */
export interface DreamCandidate {
  memoryId: string;
  subject: string | null;
  /** content 截断（≤200 字符）——REM 阶段 LLM 输入的长度预算。 */
  snippet: string;
  /** 窗口内 recall 次数（memory_recall_events 行数） */
  recallCount: number;
  /** 窗口内 distinct query 数（query_hash 去重） */
  uniqueQueryCount: number;
  /** 窗口内最近一次召回时间（ISO）；null = 窗口内无召回 */
  lastRecalledAt: string | null;
  /** 累计访问计数（memories_v2.access_count，全历史） */
  accessCount: number;
  importanceScore: number;
  /**
   * 窗口内 source='im' 的 recall 事件数（v1.0.28 U5）。>0 的候选命中
   * IM provenance 确认门——过打分门也不自动写回，转入待确认队列。
   */
  imRecallCount: number;
}

/** 阶段检查点标记。 */
export interface DreamPhaseMarker {
  status: 'done' | 'skipped' | 'failed';
  /** skipped/failed 的原因（'no_llm_credentials' / 'no_candidates' / 错误消息） */
  reason?: string;
  finishedAt: string;
}

/** REM 阶段 LLM 对单条候选的评分（Deep 打分门的 36% 权重输入）。 */
export interface DreamRemScore {
  relevance: number;           // 0-1
  richness: number;            // 0-1 → conceptualRichness
  reason?: string;
}

/** REM 阶段检查点：done 时带主题聚类 + 评分 + 日记落盘标记。 */
export interface DreamRemMarker extends DreamPhaseMarker {
  themes?: string[];
  scores?: Record<string, DreamRemScore>;
  /** DREAMS.md 追加是否成功（日记失败不阻断阶段完成） */
  diaryAppended?: boolean;
}

/** IM provenance 确认门拦下的候选（U6 梦境 Tab 待确认队列数据源）。 */
export interface DreamNeedsConfirmItem {
  memoryId: string;
  snippet: string;
  score: number;
}

/** 用户对 needsUserConfirm 候选的裁决留痕（v1.0.28 U6 梦境 Tab 确认/拒绝）。 */
export interface DreamDecisionRecord {
  memoryId: string;
  action: 'confirmed' | 'rejected';
  /** confirmed 时的晋升执行子状态（done / skipped / failed） */
  result?: string;
  at: string;
}

/** Deep 阶段检查点：打分门结果 + 晋升执行明细。 */
export interface DreamDeepMarker extends DreamPhaseMarker {
  scoredCount?: number;
  passedCount?: number;
  /** 过门且自动晋升成功的 winner 记忆 id */
  promoted?: string[];
  needsUserConfirm?: DreamNeedsConfirmItem[];
  /** 已裁决的确认门条目（确认/拒绝都留痕，裁决后从 needsUserConfirm 移除） */
  decisions?: DreamDecisionRecord[];
  /** 晋升执行子状态（preimage / 校验 / 写回的结果收敛处） */
  promotion?: {
    status: 'done' | 'skipped' | 'failed';
    reason?: string;
    error?: string;
  };
}

/** dream_runs.signals_json 的载荷结构。 */
export interface DreamRunSignals {
  /** gate-skip 行专用：shouldRun 未过的原因 */
  gate?: { reason: 'disabled' | 'not_due'; frequency: DreamFrequency };
  /** Light 统计窗口：since = 上次执行运行的 started_at（null = 首次全量） */
  window?: { since: string | null; until: string };
  light?: {
    status: 'done';
    candidateCount: number;
    candidates: DreamCandidate[];
    finishedAt: string;
  };
  rem?: DreamRemMarker;
  deep?: DreamDeepMarker;
}
