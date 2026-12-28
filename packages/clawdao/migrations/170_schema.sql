-- 170_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：170 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ v1.0.38 / plan 166 W0-8 —— **空间根的唯一真值**（D13）。
--
-- ## 为什么需要这张表（2026-12-05 取证，不是推测）
--
-- 空间根的真值今天**只在渲染进程**：Tauri `settings.json` 的 `workspaceRoot`
-- （写点 `RootFolderSelector.tsx` / `LegacyDataMigrationDialog.tsx`，
--  读点 `store/slices/file.slice.ts` / `services/memory/workspace.ts`）。
-- sidecar 只有默认 `getClawdaoHome()`（`CLAWDAO_HOME` / `~/ClawDao`）⇒
-- **用户一旦自定义过空间根**：
--   ① W1-2 的索引下沉（cron 在渲染进程没运行时也要跑）会指向**错的根**；
--   ② W1-8 的「空间」系统提示词段会注入**错的路径**（模型按错的根去读写）。
--
-- ⇒ 真值下沉 sidecar；FE 的 `workspaceRoot` 降级为**一次性迁移来源**（搬完不再写）。
--
-- ## 为什么是单行表而不是通用 kv
--
-- 不为「看起来该配」的量造旋钮：这张表只承载**一个事实**，`CHECK (id = 1)` 钉死单行，
-- 写操作只有 `space_set_root` 一处（守卫 `space-root-single-source.test.ts` 盯着）。

CREATE TABLE IF NOT EXISTS space_settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  root_path  TEXT NOT NULL,
  updated_at TEXT
);
