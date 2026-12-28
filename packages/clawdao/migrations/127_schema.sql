-- 127_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：127 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE IF NOT EXISTS memory_kb_links (
            memory_id TEXT NOT NULL,
            kb_id TEXT NOT NULL,
            doc_id TEXT NOT NULL,
            chunk_ids_json TEXT NOT NULL DEFAULT '[]',
            relationship TEXT NOT NULL,
            summary TEXT NOT NULL DEFAULT '',
            last_verified_at TEXT NOT NULL,
            PRIMARY KEY (memory_id, kb_id, doc_id)
        )
