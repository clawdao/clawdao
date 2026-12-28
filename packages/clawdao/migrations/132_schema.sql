-- 132_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：132 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE IF NOT EXISTS attempt_states (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            employee_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            status TEXT NOT NULL,
            promotion_tier TEXT NOT NULL,
            required_approval_mode TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            finished_at INTEGER,
            rolled_back_at INTEGER
        )
