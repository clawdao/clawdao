-- 122_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：122 / 180（原实现容错：失败也继续）（⛔ 条件执行：判据 needs_fts_rebuild）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

INSERT INTO memories_v2_fts(rowid, content, subject, tags_json)
             SELECT rowid,
                    lower(content),
                    lower(COALESCE(subject, '')),
                    lower(tags_json)
             FROM memories_v2
