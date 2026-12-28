-- 180_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：180 / 180（**非容错**：失败必须炸）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ v1.0.38 / plan 166 W2-3 —— **L2 轻量分类层**（默认关）的两张表。
--
-- ## 为什么需要它
--
-- D12 四层闸门里，L2 与 L4 的分工是：
--   - **L2** 只对「还没分类、或内容已经变了」的**非成稿**文件做一次性分类 + 一句话摘要，
--     结果**缓存**下来（按内容哈希判新鲜）；
--   - **L4** 读索引元数据时**优先用 L2 的缓存摘要**，没有才回落「首段截断」
--     ⇒ L2 开起来之后，L4 的输入更准、也更省。
--
-- L3（深度整理）**不加表**：它复用 L4 的 `kb_ai_runs` / `kb_ai_proposals`，
-- 只是 `trigger = 'deep'`、输入预算更宽、用另一份 skill。
--
-- ## 两张表各管什么
--
-- | 表 | 真值 |
-- |---|---|
-- | `kb_ai_summaries` | 每个文件**当前内容**的分类 + 一句话摘要（按 `content_hash` 判新鲜） |
-- | `kb_ai_classify_runs` | 每次 L2 运行一条记录：触发方式 / 状态 / 消耗 / 候选集 / 落库与丢弃数 |
--
-- ## ⚠️ 五条约定
--
-- 1. **`l2_enabled` 默认 0（关）**（见 179）—— L2 要调模型，用户没开就不许自己跑。
-- 2. **缓存按 `content_hash` 判新鲜**：`kb_ai_summaries.content_hash` 与
--    `kb_file_index.content_hash` 不一致（或摘要为空）⇒ **当作没分类**，
--    绝不把旧摘要喂给 L4。
-- 3. **成稿不分类**（成稿只读，L1/L2/L3 的候选集都不含成稿）。
-- 4. **`candidates_json` 是 begin 时的候选快照**（`[{path, contentHash}]`）——
--    finish 只认快照里的路径，且**复核当前索引哈希**，不一致就丢（`stale-hash`），
--    关掉「分类期间文件被改」的竞态；模型回显的路径一律不采信。
-- 5. **`tokens_used` 可为 NULL**：上游不回报 usage 是常态，**不许写 0 冒充**（同 178）。

CREATE TABLE IF NOT EXISTS kb_ai_summaries (
  root_path    TEXT NOT NULL,
  file_path    TEXT NOT NULL,              -- 相对空间根、`/` 分隔
  content_hash TEXT,                       -- 分类时索引里的 content_hash（判新鲜用）
  category     TEXT NOT NULL,              -- 'note' | 'reference' | 'draft' | 'meeting' | 'project' | 'other'
  summary      TEXT NOT NULL,              -- 一句话摘要（≤ 240 字符）
  model        TEXT,                       -- 实际用的模型（如实记录，不声称「最便宜档」）
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (root_path, file_path)
);

CREATE INDEX IF NOT EXISTS idx_kb_ai_summaries_root ON kb_ai_summaries(root_path);

CREATE TABLE IF NOT EXISTS kb_ai_classify_runs (
  id              TEXT PRIMARY KEY,
  root_path       TEXT NOT NULL,
  trigger         TEXT NOT NULL,           -- 'manual' | 'auto'
  status          TEXT NOT NULL,           -- 'running' | 'done' | 'failed' | 'skipped'
  model           TEXT,
  tokens_used     INTEGER,                 -- NULL = 上游没回报（见文件头约定 5）
  file_count      INTEGER NOT NULL DEFAULT 0,  -- 送进模型的候选数
  skipped_count   INTEGER NOT NULL DEFAULT 0,  -- 超候选上限被排队到下次 的文件数
  saved_count     INTEGER NOT NULL DEFAULT 0,  -- 落库的分类条数
  dropped_count   INTEGER NOT NULL DEFAULT 0,  -- 被校验丢掉的条数
  candidates_json TEXT NOT NULL DEFAULT '[]', -- begin 时的候选快照 [{path, contentHash}]
  error           TEXT,
  started_at      TEXT NOT NULL,
  finished_at     TEXT
);

CREATE INDEX IF NOT EXISTS idx_kb_ai_classify_runs_started ON kb_ai_classify_runs(started_at);
