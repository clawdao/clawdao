/**
 * services/memory/storage/wire.ts — internal Record types + JSON helpers.
 *
 * Mirrors the snake_case Records on the Rust side (src-tauri/src/database.rs).
 * Higher layers (memory/episode/scratchpad/kblink modules) own conversion
 * between these Records and domain types — only the storage subtree uses
 * these wire types.
 *
 * Review fix #23 split: extracted out of storage.ts so each storage facet
 * can stay under the AGENTS.md ≤300 line guideline.
 */

export interface MemoryV2Record {
  id: string;
  mem_type: string;
  priority: string;
  scope: string;
  scope_owner: string | null;
  content: string;
  subject: string | null;
  predicate: string | null;
  tags_json: string;
  source: string;
  kb_source_ids_json: string;
  kb_source_summaries_json: string;
  importance_score: number;
  confidence: number;
  access_count: number;
  last_accessed_at: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
  superseded_by: string | null;
  /** v1.0.28 Dreaming：晋升时间戳（ISO），null = 从未晋升 */
  promoted_at: string | null;
}

/** dream_recall_stats 的聚合输出（每记忆一行） */
export interface RecallStatRecord {
  memory_id: string;
  recall_count: number;
  unique_query_count: number;
  last_recalled_at: string | null;
  /** 窗口内 source='im' 的 recall 事件数（v1.0.28 U5 IM provenance 确认门信号） */
  im_recall_count: number;
}

/** dream_runs 的一行：一次梦境运行的全量记录 */
export interface DreamRunRecord {
  id: string;
  started_at: string;
  finished_at: string | null;
  phase: string;   // gate / light / rem / deep
  status: string;  // running / success / skipped / failed
  signals_json: string;
  preimage_json: string | null;
  error: string | null;
}

export interface EpisodeRecord {
  id: string;
  session_id: string;
  summary: string;
  goal: string;
  outcome: string;
  action_nodes_json: string;
  entities_json: string;
  tools_used_json: string;
  linked_memory_ids_json: string;
  linked_kb_ids_json: string;
  tags_json: string;
  importance_score: number;
  access_count: number;
  started_at: string;
  ended_at: string;
}

export interface ScratchpadRecord {
  id: string;
  scope: string;
  scope_owner: string | null;
  content: string;
  active_projects_json: string;
  current_focus: string;
  open_questions_json: string;
  next_steps_json: string;
  updated_at: string;
}

export interface MemoryKbLinkRecord {
  memory_id: string;
  kb_id: string;
  doc_id: string;
  chunk_ids_json: string;
  relationship: string;
  summary: string;
  last_verified_at: string;
}

export interface ExtractionQueueRecord {
  id: number;
  session_id: string;
  turn_count: number;
  status: string;
  created_at: string;
}

// ── JSON helpers ────────────────────────────────────────────────────────────

export function parseJsonArray<T>(json: string, fallback: T[] = []): T[] {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

export function stringifyJsonArray<T>(arr: T[] | undefined | null): string {
  return JSON.stringify(arr ?? []);
}
