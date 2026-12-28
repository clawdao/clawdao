-- 021_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：21 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE IF NOT EXISTS agent_presets (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT,
            category TEXT NOT NULL,
            icon TEXT NOT NULL,
            color TEXT NOT NULL,
            role_title TEXT,
            role_goal TEXT,
            role_backstory TEXT,
            skills TEXT,
            tools TEXT,
            mcp_servers TEXT,
            system_prompt TEXT,
            personality TEXT,
            identity_mode TEXT,
            memory_mode TEXT,
            temperature REAL,
            max_tokens INTEGER,
            is_built_in INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
