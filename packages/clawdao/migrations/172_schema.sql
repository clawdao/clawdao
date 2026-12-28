-- 172_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：172 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ v1.0.38 / plan 166 W0-4 —— **垃圾箱**（新建）。
--
-- ## 背景（plan 166 §1.7：文档已经在骗人）
--
-- `docs/helps/11-backup-migration.md:129` 写「误删 →『设置 → 数据 → 回收站』→ 30 天内可恢复」，
-- 而实现里删除是 `rmSync` **永久删除**（`commands/fs.ts`）⇒ 回收站**根本不存在**。
--
-- ## 为什么不用 OS 回收站
--
-- 三平台行为不一致（Windows 回收站是 shell 语义、Linux 多数桌面没有统一入口），
-- 且**记不住元数据**（原路径 / 删除时间 / 大小 / 内容哈希）⇒ 无法做「还原到原位置」与「占用统计」。
-- ⇒ 空间根内 `.trash/<timestamp>-<name>` + 这张元数据表；保留期 30 天（用户裁决 Q7）。
--
-- ## 字段约定
--
-- · `original_path` —— **相对空间根**的路径（还原时原样写回）；
-- · `trash_path`    —— 相对空间根的 `.trash/...` 路径；
-- · `size` / `content_hash` —— 用于「当前占用」统计与还原后的一致性校验；
-- · `deleted_at`    —— RFC3339；30 天保留期与一键清空都按它算。

CREATE TABLE IF NOT EXISTS trash_entries (
  id            TEXT PRIMARY KEY,
  original_path TEXT NOT NULL,
  trash_path    TEXT NOT NULL,
  size          INTEGER,
  content_hash  TEXT,
  deleted_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_trash_entries_deleted_at ON trash_entries(deleted_at);
