/**
 * **条件判据** —— plan 076 W6 起**手工维护**（Rust 的 DDL 源已退役 ⇒ 没有生成器了）。
 *
 * ⭐ 它回答的是：「哪些 DDL 语句**只在条件成立时**才跑？」
 *
 * - `columnsNotNull` —— 表里某些列在旧 schema 中带 NOT NULL ⇒ 需要重建表
 *   （重建会把它们改成可空 ⇒ **无条件执行会丢数据**）。
 * - `tableSqlLacks` —— 某张表的建表 SQL 不含某个标记 ⇒ 索引/表是旧版的。
 *
 * ⭐ **必须**与 `packages/clawdao/migrations/*.sql` 表头里用到的判据**完全一致**
 *   ⇒ 守卫 `scripts/audit/check-schema-ownership.mjs` 的检查 ② 盯着这件事
 *     （多用一个、少用一个、名字对不上 ⇒ 判负）。
 * ⭐ 下面的对象字面量是**合法 JSON**（键值全用双引号、无尾逗号）⇒ 保持这个性质。
 */

export interface SchemaCondition {
  kind: 'columnsNotNull' | 'tableSqlLacks';
  table: string;
  columns?: readonly string[];
  marker?: string;
}

export const SCHEMA_CONDITIONS = {
  "needs_rebuild": {
    "kind": "columnsNotNull",
    "table": "employees",
    "columns": ["title", "department", "agent_id", "avatar_model_url", "avatar_model_file_path", "avatar_params", "voice_provider", "voice_id", "tts_speed", "tts_pitch", "stt_provider", "model_provider", "model_name", "system_prompt", "personality", "capabilities", "knowledge_base_ids", "stage_id", "channels", "bio", "greeting", "description", "tags", "example_dialogs", "first_message", "creator_notes", "temperature", "max_tokens", "extensions"]
  },
  "needs_fts_rebuild": {
    "kind": "tableSqlLacks",
    "table": "memories_v2_fts",
    "marker": "tokenize="
  },
  "needs_chunk_doc_columns": {
    "kind": "tableSqlLacks",
    "table": "knowledge_chunks",
    "marker": "document_id"
  },
  "needs_kb_file_status_column": {
    "kind": "tableSqlLacks",
    "table": "kb_file_index",
    "marker": "frontmatter_status"
  }
} as const satisfies Record<string, SchemaCondition>;
