-- 178_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：178 / 180（**非容错**：失败必须炸）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ v1.0.38 / plan 166 W2-6 —— **L4 AI 整理**（周期 / 手动、只出提案、逐条确认才落盘）。
--
-- ## 为什么需要它
--
-- plan §2.2 D12：L4 是「让知识库更智能有价值」的那一步，但**必须可控** ——
-- 输入只有索引元数据与短摘要（**不灌全文**），产出是**提案**不是动作，
-- 逐条可接受 / 忽略，接受后才落盘；每次运行留记录可回看。
--
-- ## ⚠️ 与 plan §4 草案 ⑤ 的偏离（`kb_ai_runs` 单表 + `proposals_json`）
--
-- 草案把提案塞进 `kb_ai_runs.proposals_json`。**本轮拆成两张表**：
-- 提案要**逐条**接受 / 忽略 / 已阅，而且这个决定必须**跨会话、跨重启**持久
-- ⇒ 塞在 JSON 里就得每次整列重写，且「哪些已处理」与「提案内容」耦合在一个字段里。
-- 拆表后：提案状态是行级真值，运行记录只存统计（提案数 / 消耗 / 状态）。
--
-- ## 三张表各管什么
--
-- | 表 | 真值 |
-- |---|---|
-- | `space_ai_settings` | 周期（weekly / monthly / off）—— 单行表，不做通用 kv |
-- | `kb_ai_runs` | 每次运行一条记录：触发方式 / 状态 / 消耗 / 候选与跳过数 |
-- | `kb_ai_proposals` | 逐条提案 + 它的决定（pending / applied / ignored / acknowledged / failed） |
--
-- ## ⚠️ 两条不能省的约定
--
-- 1. **`tokens_used` 可为 NULL**：上游 provider 不一定回报 usage（`pi-runtime.chat` 的
--    `usage` 来自 pi-ai 终帧，缺失是常态）。**不许写 0 冒充「没消耗」** —— 那会让
--    「本次消耗 0 token」与「没拿到消耗数据」变成同一个数。
-- 2. **`actionable` 落库**：哪些 kind 能一键应用是**服务端**的真值（`add-tags` /
--    `create-topic-page`），其余 kind 只能「已阅 / 忽略」。渲染侧**不许**自己判断
--    （否则面板与工具层会出现两套「能不能应用」的口径）。

CREATE TABLE IF NOT EXISTS space_ai_settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  frequency  TEXT NOT NULL DEFAULT 'monthly',  -- 'weekly' | 'monthly' | 'off'
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kb_ai_runs (
  id              TEXT PRIMARY KEY,
  trigger         TEXT NOT NULL,               -- 'manual' | 'weekly' | 'monthly'
  status          TEXT NOT NULL,               -- 'running' | 'done' | 'failed' | 'skipped'
  model           TEXT,                        -- 实际用的模型（如实记录，不声称「中档」）
  tokens_used     INTEGER,                     -- NULL = 上游没回报（见文件头约定 1）
  file_count      INTEGER NOT NULL DEFAULT 0,  -- 本次送进模型的候选文件数
  skipped_count   INTEGER NOT NULL DEFAULT 0,  -- 超候选上限被排队到下次 的文件数
  final_count     INTEGER NOT NULL DEFAULT 0,  -- 成稿数（只读锚点，永不被改）
  proposal_count  INTEGER NOT NULL DEFAULT 0,
  dropped_count   INTEGER NOT NULL DEFAULT 0,  -- 被服务端校验丢掉的提案数
  error           TEXT,
  note            TEXT,
  started_at      TEXT NOT NULL,
  finished_at     TEXT
);

CREATE TABLE IF NOT EXISTS kb_ai_proposals (
  id           TEXT PRIMARY KEY,
  run_id       TEXT NOT NULL,
  kind         TEXT NOT NULL,                  -- 'add-tags' | 'create-topic-page' | 'fix-broken-link' | 'merge-files' | 'flag-duplicate' | 'flag-orphan-topic'
  actionable   INTEGER NOT NULL DEFAULT 0,     -- 1 = 可一键应用；0 = 仅提示（见文件头约定 2）
  status       TEXT NOT NULL DEFAULT 'pending',-- 'pending' | 'applied' | 'ignored' | 'acknowledged' | 'failed'
  title        TEXT NOT NULL,
  reason       TEXT NOT NULL DEFAULT '',
  files_json   TEXT NOT NULL DEFAULT '[]',     -- 影响文件（相对空间根）
  payload_json TEXT NOT NULL DEFAULT '{}',
  result       TEXT,                           -- 应用结果 / 失败原因
  created_at   TEXT NOT NULL,
  decided_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_kb_ai_runs_started     ON kb_ai_runs(started_at);
CREATE INDEX IF NOT EXISTS idx_kb_ai_proposals_run    ON kb_ai_proposals(run_id);
CREATE INDEX IF NOT EXISTS idx_kb_ai_proposals_status ON kb_ai_proposals(status);
