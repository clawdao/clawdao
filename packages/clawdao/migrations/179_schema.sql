-- 179_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：179 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ v1.0.38 / plan 166 W2-3 —— **L2 轻量分类层的开关**（默认关）。
--
-- ## 为什么这一份必须「容错」
--
-- 迁移**每次开库都会重跑**（`schema.ts#applySchema` 无版本表）⇒
-- `ALTER TABLE ... ADD COLUMN` 在列已存在时会报错，而重复跑是**常态**。
-- 不标容错 ⇒ 第二次启动直接抛错、sidecar 起不来。
--
-- ⚠️ 容错是**整文件**粒度（`db.exec(m.sql)` 一把梭）⇒ 所以本文件**只有这一条语句**：
-- 把它和建表写在同一份里，第二次开库时这条 ALTER 失败会连带**跳过后面的建表**。
-- 建表在 180（非容错、全部 `IF NOT EXISTS`）。

ALTER TABLE space_ai_settings ADD COLUMN l2_enabled INTEGER NOT NULL DEFAULT 0;
