/**
 * services/memory/dreaming/status.ts — 梦境 Tab 状态数据装配（v1.0.28 U6）。
 *
 * 三视图数据源：
 *   - 场景子视图：settings（enabled/frequency）+ 最近执行的 run（三阶段
 *     marker → 成功/跳过/失败状态点、上次运行时间）+ 下次排程时点 +
 *     今日已提升计数
 *   - 信号子视图：dream_runs（最近执行的 Light 候选 → 已扎根）+
 *     memory_recall_events 全量聚合 ⋈ memories_v2（等待中 / 今日已提升）+
 *     Deep 的 needsUserConfirm（IM 待确认队列）
 *   - 日记子视图不走这里（DiaryView 直接用 diary.ts 的 readDreamsMd +
 *     parseDiaryEntries）
 *
 * assembleDreamingStatus 是纯函数（nowMs 由调用方传入），可 100% 单测；
 * loadDreamingStatus 是唯一 IO 入口（settings + memories + stats + runs）。
 */

import { memoryManager } from '../manager';
import { memoryStorage } from '../storage';
import { loadSettings } from '../../settings';
import type { SemanticMemory, MemorySource } from '../types';
import type { DreamRunRecord, RecallStatRecord } from '../storage/wire';
import {
  DEFAULT_DREAMING_SETTINGS,
  type DreamFrequency,
  type DreamRunSignals,
  type DreamingSettings,
} from './types';

// ── 视图模型 ────────────────────────────────────────────────────────────────

export type DreamPhaseKey = 'light' | 'rem' | 'deep';

/** 三阶段状态点：成功 / 跳过 / 失败 / null（从未运行过该阶段）。 */
export type DreamPhaseState = 'success' | 'skipped' | 'failed' | null;

export interface DreamPhaseView {
  key: DreamPhaseKey;
  enabled: boolean;
  lastStatus: DreamPhaseState;
  /** 该阶段上次完成时间（marker.finishedAt）；null = 从未运行 */
  lastRunAt: string | null;
  /** 下次排程时点（ms）；enabled=false → null */
  nextRunAtMs: number | null;
}

/** 信号列表条目（三列表共用）。 */
export interface DreamSignalEntry {
  memoryId: string;
  subject: string | null;
  /** content 截断（≤200 字符），与 Light 候选同一长度预算 */
  snippet: string;
  /** memories_v2.source —— 条目首行 badge */
  source: MemorySource;
  recallCount: number;
  uniqueQueryCount: number;
  lastRecalledAt: string | null;
  accessCount: number;
  /**
   * 强化信号数 = 窗口内 distinct query 数。已扎根组的入选条件即
   * groundedCount > 0（被梦境引擎捕获进 Light 候选）。
   */
  groundedCount: number;
  promotedAt: string | null;
}

/** IM provenance 待确认队列条目（确认/拒绝按 runId + memoryId 定位）。 */
export interface DreamConfirmQueueItem {
  runId: string;
  memoryId: string;
  snippet: string;
  score: number;
}

export interface DreamingStatusData {
  enabled: boolean;
  frequency: DreamFrequency;
  phases: DreamPhaseView[];
  /** 上次真正执行的运行（排除 gate-skip）；null = 从未运行 → 空闲态 */
  lastRun: { at: string; status: string } | null;
  promotedToday: number;
  grounded: DreamSignalEntry[];
  waiting: DreamSignalEntry[];
  promotedTodayEntries: DreamSignalEntry[];
  confirmQueue: DreamConfirmQueueItem[];
}

// ── 排程计算（纯函数）──────────────────────────────────────────────────────

const HOUR_MS = 3_600_000;

/**
 * 下一个排程时点（本地时间，ms 时间戳）。与 orchestrator.shouldRun 的
 * 「过点补跑」语义同源的展示侧镜像：
 *   - 时点类频率：> now 的最近排程时点
 *   - every-6h：lastRunAt + 6h（从未跑过 → now，即将运行）
 */
export function nextScheduledRunMs(
  nowMs: number,
  frequency: DreamFrequency,
  lastRunAtMs: number | null,
): number {
  const now = new Date(nowMs);
  switch (frequency) {
    case 'nightly-3am':
      return nextDailySlot(now, 3, nowMs);
    case 'midnight':
      return nextDailySlot(now, 0, nowMs);
    case 'twice-daily':
      return Math.min(nextDailySlot(now, 3, nowMs), nextDailySlot(now, 15, nowMs));
    case 'every-6h':
      return lastRunAtMs === null ? nowMs : lastRunAtMs + 6 * HOUR_MS;
    case 'weekly-sunday': {
      const d = new Date(now);
      d.setHours(3, 0, 0, 0);
      while (d.getDay() !== 0 || d.getTime() <= nowMs) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
  }
}

/** > nowMs 的最近今日/明日 hour:00。 */
function nextDailySlot(now: Date, hour: number, nowMs: number): number {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  if (d.getTime() <= nowMs) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// ── 装配（纯函数）──────────────────────────────────────────────────────────

/** 信号列表结构性隐藏的来源（与 orchestrator 三重 taint 门前两条对齐）。 */
const HIDDEN_SOURCES: ReadonlySet<MemorySource> = new Set(['auto_sync', 'dev_seed']);

function isDisplayable(m: SemanticMemory): boolean {
  return !m.supersededBy && m.scope !== 'session' && !HIDDEN_SOURCES.has(m.source);
}

function toSignalEntry(m: SemanticMemory, stat?: RecallStatRecord): DreamSignalEntry {
  return {
    memoryId: m.id,
    subject: m.subject ?? null,
    snippet: m.content.slice(0, 200),
    source: m.source,
    recallCount: stat?.recall_count ?? 0,
    uniqueQueryCount: stat?.unique_query_count ?? 0,
    lastRecalledAt: stat?.last_recalled_at ?? null,
    accessCount: m.accessCount,
    groundedCount: stat?.unique_query_count ?? 0,
    promotedAt: m.promotedAt ?? null,
  };
}

/** 本地同日判定（promotedAt 是 ISO/UTC，「今日」按本地日期）。 */
function isSameLocalDay(iso: string, nowMs: number): boolean {
  const a = new Date(iso);
  const b = new Date(nowMs);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function safeParseSignals(json: string): DreamRunSignals {
  try {
    return JSON.parse(json) as DreamRunSignals;
  } catch {
    return {};
  }
}

/** marker.status → 状态点；run 在某阶段失败时该阶段记 failed。 */
function phaseView(
  key: DreamPhaseKey,
  run: DreamRunRecord | null,
  enabled: boolean,
  nextRunAtMs: number | null,
): DreamPhaseView {
  const empty = { key, enabled, lastStatus: null, lastRunAt: null, nextRunAtMs };
  if (!run) return empty;
  const signals = safeParseSignals(run.signals_json);
  const marker =
    key === 'light'
      ? signals.light
      : key === 'rem'
        ? signals.rem
        : signals.deep;
  if (marker) {
    return {
      key,
      enabled,
      lastStatus: marker.status === 'done' ? 'success' : marker.status,
      lastRunAt: marker.finishedAt ?? null,
      nextRunAtMs,
    };
  }
  if (run.status === 'failed' && run.phase === key) {
    return { key, enabled, lastStatus: 'failed', lastRunAt: run.finished_at, nextRunAtMs };
  }
  return empty;
}

export interface AssembleInput {
  settings: DreamingSettings;
  /** memories_v2 全量（含 superseded —— 本函数自行过滤） */
  memories: SemanticMemory[];
  /** memory_recall_events 全量窗口聚合 */
  stats: RecallStatRecord[];
  /** 最近一条运行（含 gate-skip），保留给未来「上次检查」展示 */
  latestRun: DreamRunRecord | null;
  /** 最近一条真正执行过的运行（排除 skipped） */
  latestExecuted: DreamRunRecord | null;
  nowMs: number;
}

export function assembleDreamingStatus(input: AssembleInput): DreamingStatusData {
  const { settings, memories, stats, latestExecuted, nowMs } = input;
  const statsById = new Map(stats.map((s) => [s.memory_id, s]));
  const executedSignals = latestExecuted ? safeParseSignals(latestExecuted.signals_json) : null;
  const lastExecutedAtMs = latestExecuted ? Date.parse(latestExecuted.started_at) : null;
  const nextRunAtMs = settings.enabled
    ? nextScheduledRunMs(nowMs, settings.frequency, Number.isFinite(lastExecutedAtMs) ? lastExecutedAtMs : null)
    : null;

  const phases: DreamPhaseView[] = (['light', 'rem', 'deep'] as const).map((key) =>
    phaseView(key, latestExecuted, settings.enabled, nextRunAtMs),
  );

  // ── 信号三分类 ──────────────────────────────────────────────────────────
  // 已扎根：被最近执行的梦境捕获进 Light 候选的记忆（强化信号已成形，
  // groundedCount = 候选窗口内 distinct query 数 > 0）。
  const memoryById = new Map(memories.map((m) => [m.id, m]));
  const grounded: DreamSignalEntry[] = [];
  for (const c of executedSignals?.light?.candidates ?? []) {
    const m = memoryById.get(c.memoryId);
    if (!m || !isDisplayable(m)) continue;
    grounded.push({
      ...toSignalEntry(m),
      recallCount: c.recallCount,
      uniqueQueryCount: c.uniqueQueryCount,
      lastRecalledAt: c.lastRecalledAt,
      groundedCount: c.uniqueQueryCount,
    });
  }

  // 等待中：有召回信号、未晋升、未被合并的活记忆（全量窗口）。
  const waiting: DreamSignalEntry[] = [];
  // 今日已提升：promotedAt 落在本地今天的 winner（superseded 的 loser 不算）。
  const promotedTodayEntries: DreamSignalEntry[] = [];
  for (const m of memories) {
    if (!isDisplayable(m)) continue;
    const stat = statsById.get(m.id);
    if (m.promotedAt) {
      if (isSameLocalDay(m.promotedAt, nowMs)) {
        promotedTodayEntries.push(toSignalEntry(m, stat));
      }
      continue;
    }
    if (stat && stat.recall_count >= 1) {
      waiting.push(toSignalEntry(m, stat));
    }
  }
  promotedTodayEntries.sort((a, b) => (b.promotedAt ?? '').localeCompare(a.promotedAt ?? ''));

  // IM 待确认队列：最近执行运行的 needsUserConfirm。裁决（确认/拒绝）会把
  // 条目从该 run 的队列移除，所以这里天然只含未裁决项；新一轮运行会用最新
  // 信号重算队列（见 confirm.ts 注释）。
  const confirmQueue: DreamConfirmQueueItem[] = latestExecuted
    ? (executedSignals?.deep?.needsUserConfirm ?? []).map((item) => ({
        runId: latestExecuted.id,
        memoryId: item.memoryId,
        snippet: item.snippet,
        score: item.score,
      }))
    : [];

  return {
    enabled: settings.enabled,
    frequency: settings.frequency,
    phases,
    lastRun: latestExecuted
      ? { at: latestExecuted.finished_at ?? latestExecuted.started_at, status: latestExecuted.status }
      : null,
    promotedToday: promotedTodayEntries.length,
    grounded,
    waiting,
    promotedTodayEntries,
    confirmQueue,
  };
}

// ── IO 入口 ─────────────────────────────────────────────────────────────────

/** 进入梦境 Tab / 手动刷新时调用。无轮询（计划 U6：实时刷新列入 Deferred）。 */
export async function loadDreamingStatus(): Promise<DreamingStatusData> {
  const [appSettings, memories, stats, latestRun, latestExecuted] = await Promise.all([
    loadSettings(),
    memoryManager.listAll(),
    memoryStorage.recallStats(null),
    memoryStorage.latestDreamRun(),
    memoryStorage.latestExecutedDreamRun(),
  ]);
  return assembleDreamingStatus({
    settings: appSettings.dreaming ?? DEFAULT_DREAMING_SETTINGS,
    memories,
    stats,
    latestRun,
    latestExecuted,
    nowMs: Date.now(),
  });
}
