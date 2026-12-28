-- 167_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：167 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ v1.0.35 / plan 122 W7 —— **166 的兼容补列**。
--
--   为什么单独一个文件、而不是并进 166：
--   `node:sqlite` 的 `exec()` **遇到第一条失败语句就停**（后面的语句不再执行）；
--   166 的 `CREATE TABLE` 已经把全部列建好 ⇒ 同一文件里的「补列 ALTER」在**新库**
--   上必然第一条就重复列报错、把后面的 `task_executions` 补列一起吞掉。
--   拆出来后：
--     - 新库：166 建全列；本文件第一条 ALTER 重复列失败 ⇒ 后续被跳过（列本来就都在）；
--     - 跑过**预置版 166**（列较少）的开发库：166 的 CREATE IF NOT EXISTS 是空操作，
--       本文件逐列补齐 ⇒ 两种库状态收敛到同一份 schema。

ALTER TABLE managed_issues ADD COLUMN workdir TEXT;
ALTER TABLE managed_issues ADD COLUMN queue_reason TEXT;
ALTER TABLE managed_issues ADD COLUMN percent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE managed_issues ADD COLUMN error TEXT;
ALTER TABLE managed_issues ADD COLUMN remote_status TEXT NOT NULL DEFAULT '';
ALTER TABLE managed_issues ADD COLUMN auto_manage_json TEXT;
ALTER TABLE managed_issues ADD COLUMN dispatched_at TEXT;
ALTER TABLE managed_issues ADD COLUMN polled_at TEXT;
