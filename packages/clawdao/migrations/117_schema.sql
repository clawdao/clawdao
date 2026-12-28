-- 117_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：117 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TRIGGER IF NOT EXISTS memories_v2_ad AFTER DELETE ON memories_v2 BEGIN
            INSERT INTO memories_v2_fts(memories_v2_fts, rowid, content, subject, tags_json)
            VALUES ('delete', old.rowid, lower(old.content), lower(COALESCE(old.subject, '')), lower(old.tags_json));
        END
