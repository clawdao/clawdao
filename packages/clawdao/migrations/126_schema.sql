-- 126_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：126 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE IF NOT EXISTS scratchpad_v2 (
            id TEXT PRIMARY KEY,
            scope TEXT NOT NULL,
            scope_owner TEXT,
            content TEXT NOT NULL DEFAULT '',
            active_projects_json TEXT NOT NULL DEFAULT '[]',
            current_focus TEXT NOT NULL DEFAULT '',
            open_questions_json TEXT NOT NULL DEFAULT '[]',
            next_steps_json TEXT NOT NULL DEFAULT '[]',
            updated_at TEXT NOT NULL,
            UNIQUE(scope, scope_owner)
        )
