-- 140_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：140 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE IF NOT EXISTS memory_recall_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            memory_id TEXT NOT NULL,
            query_hash TEXT NOT NULL,
            query_text TEXT NOT NULL DEFAULT '',
            score REAL NOT NULL DEFAULT 0,
            source TEXT NOT NULL DEFAULT 'unknown',
            created_at TEXT NOT NULL
        )
