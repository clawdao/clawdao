-- 004_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：4 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE IF NOT EXISTS voice_clone_history (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            ref_audio_path TEXT NOT NULL,
            output_path TEXT NOT NULL,
            language TEXT NOT NULL,
            similarity REAL NOT NULL,
            mos REAL NOT NULL,
            snr REAL NOT NULL,
            recommendation TEXT NOT NULL,
            created_at INTEGER NOT NULL
        )
