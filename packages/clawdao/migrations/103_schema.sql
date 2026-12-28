-- 103_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：103 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE IF NOT EXISTS tts_history (
            id TEXT PRIMARY KEY,
            text TEXT NOT NULL,
            mode TEXT NOT NULL DEFAULT 'synthesize',
            model_name TEXT NOT NULL,
            speaker TEXT,
            speed REAL NOT NULL DEFAULT 1.0,
            seed INTEGER,
            cross_lingual INTEGER NOT NULL DEFAULT 0,
            file_path TEXT,
            file_size INTEGER NOT NULL DEFAULT 0,
            duration REAL NOT NULL DEFAULT 0,
            sample_rate INTEGER NOT NULL DEFAULT 0,
            format TEXT NOT NULL DEFAULT 'wav',
            status TEXT NOT NULL DEFAULT 'success',
            error TEXT,
            tags TEXT,
            notes TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
