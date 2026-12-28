-- 156_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：156 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE IF NOT EXISTS session_goals (
    session_id          TEXT PRIMARY KEY NOT NULL,
    goal_id             TEXT NOT NULL,
    objective           TEXT NOT NULL CHECK(length(objective) <= 4000),
    status              TEXT NOT NULL CHECK(status IN (
        'active','paused','blocked','usage_limited','budget_limited','complete'
    )),
    token_budget        INTEGER,
    tokens_used         INTEGER NOT NULL DEFAULT 0,
    time_used_seconds   INTEGER NOT NULL DEFAULT 0,
    created_at_ms       INTEGER NOT NULL,
    updated_at_ms       INTEGER NOT NULL
)
