-- 173_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：173 / 180（**非容错**：失败必须炸）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ v1.0.38 / plan 166 W0-1 —— `knowledge_chunks` 的两个新索引。
--
-- ## 为什么单独一份文件（而不是留在 171 里）
--
-- 171 挂条件判据 `needs_chunk_doc_columns`（建表 SQL 里还没有 `document_id`），
-- 判据不成立时**整份文件被跳过**。如果索引也住在 171 里，那么
-- 「列已经加上、索引没建出来」这个状态（例：171 执行到一半失败过一次）
-- 会让两个索引**永远建不出来，而且不报错** —— 判据转假后再也不会跑。
--
-- ⇒ 索引单独成一份**无条件**文件：`CREATE INDEX IF NOT EXISTS` 本身幂等，
--   每次开库都跑一遍，缺什么补什么；本文件不挂判据、不标容错，
--   真出错（表不存在等）必须当场炸，而不是静默留着缺索引的库。

CREATE INDEX IF NOT EXISTS idx_kb_chunks_doc  ON knowledge_chunks(document_id);
CREATE INDEX IF NOT EXISTS idx_kb_chunks_path ON knowledge_chunks(file_path);
