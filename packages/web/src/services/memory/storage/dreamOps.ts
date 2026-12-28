/**
 * services/memory/storage/dreamOps.ts — Dreaming 域 CRUD（v1.0.28 U1）。
 *
 * Thin Tauri-invoke wrappers around the `dream_*` commands:
 *   - memory_recall_events: append-only 埋点事件流（检索侧 fire-and-forget）
 *   - dream_runs: 梦境运行记录（orchestrator 写，UI 读）
 *
 * 与 extractionOps 一样直接说 wire record（snake_case），不做领域转换——
 * 梦境域没有独立的 SemanticMemory 式领域模型需要映射。
 */

import { invoke } from '../../tauri';
import type { DreamRunRecord, RecallStatRecord } from './wire';

export interface NewRecallEvent {
  memoryId: string;
  queryHash: string;
  /** 归一化前的原文 query（截断存储，便于人工审计）。 */
  queryText: string;
  /** 该记忆在本次检索中的排序分（retrieval scoreMemory 输出）。 */
  score: number;
  /** 检索集成点 label：session / ceo / im / pi / context-injection / unknown */
  source: string;
  now?: string;
}

/** query_text 存储上限——原文只用于人工审计，长 query 截断。 */
const QUERY_TEXT_MAX = 500;

export const dreamOps = {
  /** 追加一条 recall 事件。返回自增 id。 */
  async recordRecallEvent(event: NewRecallEvent): Promise<number> {
    return invoke<number>('dream_insert_recall_event', {
      memoryId: event.memoryId,
      queryHash: event.queryHash,
      queryText: event.queryText.slice(0, QUERY_TEXT_MAX),
      score: event.score,
      source: event.source,
      now: event.now ?? new Date().toISOString(),
    });
  },

  /**
   * 按记忆聚合 recall 统计。`since`（ISO，严格大于）限定窗口；
   * null/省略 = 全量（首次运行）。
   */
  async recallStats(since?: string | null): Promise<RecallStatRecord[]> {
    return invoke<RecallStatRecord[]>('dream_recall_stats', { since: since ?? null });
  },

  async insertDreamRun(run: DreamRunRecord): Promise<void> {
    await invoke('dream_run_insert', { run });
  },

  /** 按 id 全字段更新（阶段推进 / 完成 / 失败）。 */
  async updateDreamRun(run: DreamRunRecord): Promise<void> {
    await invoke('dream_run_update', { run });
  },

  /** 最近一条运行记录（含 gate-skip）。 */
  async latestDreamRun(): Promise<DreamRunRecord | null> {
    return invoke<DreamRunRecord | null>('dream_run_latest');
  },

  /** 按 id 取运行记录（v1.0.28 U6 待确认队列裁决按 runId 定位）。 */
  async getDreamRun(id: string): Promise<DreamRunRecord | null> {
    return invoke<DreamRunRecord | null>('dream_run_get', { id });
  },
  /** 最近一条真正执行过的运行（排除 skipped）——shouldRun 门的 lastRunAt。 */
  async latestExecutedDreamRun(): Promise<DreamRunRecord | null> {
    return invoke<DreamRunRecord | null>('dream_run_latest_executed');
  },
};
