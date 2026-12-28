-- 108_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：108 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE IF NOT EXISTS memories_v2 (
            id TEXT PRIMARY KEY,
            mem_type TEXT NOT NULL,
            priority TEXT NOT NULL,
            scope TEXT NOT NULL,
            scope_owner TEXT,
            content TEXT NOT NULL,
            subject TEXT,
            predicate TEXT,
            tags_json TEXT NOT NULL DEFAULT '[]',
            source TEXT NOT NULL DEFAULT 'extraction',
            kb_source_ids_json TEXT NOT NULL DEFAULT '[]',
            kb_source_summaries_json TEXT NOT NULL DEFAULT '[]',
            importance_score REAL NOT NULL DEFAULT 0.5,
            confidence REAL NOT NULL DEFAULT 0.7,
            access_count INTEGER NOT NULL DEFAULT 0,
            last_accessed_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            expires_at TEXT,
            superseded_by TEXT
        )
