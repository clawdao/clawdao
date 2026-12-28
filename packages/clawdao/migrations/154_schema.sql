-- 154_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：154 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

INSERT INTO memories_v2 (id, mem_type, priority, scope, subject, predicate, content, source, access_count, created_at, updated_at, superseded_by) VALUES (?1, 'fact', 'long_term', 'global', ?7, ?8, ?2, ?3, ?4, ?5, ?5, ?6)
