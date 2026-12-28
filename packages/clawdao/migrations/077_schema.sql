-- 077_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：77 / 180（原实现容错：失败也继续）（⛔ 条件执行：判据 needs_rebuild）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE employees_new (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                title TEXT,
                role TEXT NOT NULL,
                department TEXT,
                org_id TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'created',
                avatar_type TEXT NOT NULL,
                avatar_model_url TEXT,
                avatar_model_file_path TEXT,
                avatar_params TEXT,
                voice_provider TEXT,
                voice_id TEXT,
                tts_speed REAL,
                tts_pitch REAL,
                stt_provider TEXT,
                model_provider TEXT,
                model_name TEXT,
                system_prompt TEXT,
                personality TEXT,
                capabilities TEXT,
                knowledge_base_ids TEXT,
                stage_id TEXT,
                channels TEXT,
                bio TEXT,
                greeting TEXT,
                description TEXT,
                tags TEXT,
                example_dialogs TEXT,
                first_message TEXT,
                creator_notes TEXT,
                temperature REAL,
                max_tokens INTEGER,
                extensions TEXT,
                agent_id TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
