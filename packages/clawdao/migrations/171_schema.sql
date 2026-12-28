-- 171_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：171 / 180（⛔ 条件执行：判据 needs_chunk_doc_columns；**非容错**：失败必须炸）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ v1.0.38 / plan 166 W0-1 —— **让向量块归属到文件**（H1/H3）。
--
-- ## 背景（plan 166 §1.3 的三个硬伤）
--
-- 既有 RAG 栈把「手动导入的文档」当索引单元，于是：
--   · H1 `knowledge_chunks` **没有 document_id** ⇒ 删文档时向量删不干净（孤儿）；
--   · H3 chunk 主键用**文件名** ⇒ 两个不同目录下的同名文件互相覆盖。
-- ⇒ 索引单元改成「空间里的文件」，身份 = `file_path + content_hash`。
--
-- ## 为什么必须挂条件判据（而不是靠「失败也继续」）
--
-- 迁移**每次开库都重跑**（`schema.ts` 没有版本表）。`ALTER TABLE ADD COLUMN` 第二次必然报错，
-- 而一个 `.sql` 文件是**一次 `db.exec`** ⇒ 第一条失败就**中断该文件剩余语句**。
-- 挂判据后：列已存在 ⇒ 整个文件被跳过 ⇒ 既幂等、也不会出现「跑一半」。
-- 判据 `needs_chunk_doc_columns` = `knowledge_chunks` 的建表 SQL 里还没有 `document_id`
-- （实测 `ALTER TABLE ADD COLUMN` **会**把新列写进 `sqlite_master.sql` ⇒ 这个判据是准的）。
--
-- ⭐ 本文件**故意不标「原实现容错」**（表头已去掉）：
--   容错会把「判据失效 / 语句写错」这类真问题**静默吞掉**（实测：容错版下把判据删掉，
--   第二次开库照样不报错 ⇒ 幂等测试**恒绿**、判据形同虚设）。
--   判据成立时本文件的每条语句都必然成功；判据不成立时整份被跳过 ⇒ 非容错是安全的。

ALTER TABLE knowledge_chunks ADD COLUMN document_id     TEXT;
ALTER TABLE knowledge_chunks ADD COLUMN file_path       TEXT;
ALTER TABLE knowledge_chunks ADD COLUMN content_hash    TEXT;
ALTER TABLE knowledge_chunks ADD COLUMN embedding_model TEXT;

-- ⭐ 两个索引搬到了 173_schema.sql（无条件执行）：判据转假后 171 整份被跳过，
--   索引若留在这里，「列已加、索引没建」的状态会**永远**补不上且不报错。
