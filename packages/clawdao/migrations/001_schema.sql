-- 001_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：1 / 180
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE IF NOT EXISTS agents (
            id TEXT PRIMARY KEY,
            agent_type TEXT NOT NULL,
            name TEXT NOT NULL,
            display_name TEXT NOT NULL,
            description TEXT,
            version TEXT,
            author TEXT,
            tags TEXT,
            installed_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS instances (
            id TEXT PRIMARY KEY,
            agent_id TEXT NOT NULL,
            status TEXT NOT NULL,
            pid INTEGER,
            port INTEGER,
            started_at TEXT,
            stopped_at TEXT,
            config_json TEXT,
            FOREIGN KEY (agent_id) REFERENCES agents(id)
        );

        CREATE TABLE IF NOT EXISTS logs (
            id TEXT PRIMARY KEY,
            instance_id TEXT NOT NULL,
            log_type TEXT NOT NULL,
            content TEXT NOT NULL,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (instance_id) REFERENCES instances(id)
        );

        CREATE TABLE IF NOT EXISTS telemetry (
            id TEXT PRIMARY KEY,
            event_type TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            success INTEGER NOT NULL DEFAULT 1,
            duration_ms INTEGER,
            error TEXT,
            metadata_json TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_telemetry_event ON telemetry(event_type);
        CREATE INDEX IF NOT EXISTS idx_telemetry_entity ON telemetry(entity_id);
        CREATE INDEX IF NOT EXISTS idx_telemetry_created ON telemetry(created_at);

        CREATE INDEX IF NOT EXISTS idx_instances_agent ON instances(agent_id);
        CREATE INDEX IF NOT EXISTS idx_logs_instance ON logs(instance_id);
        CREATE INDEX IF NOT EXISTS idx_logs_created ON logs(created_at);

        CREATE TABLE IF NOT EXISTS local_ai_tasks (
            id TEXT PRIMARY KEY,
            biz_type TEXT NOT NULL,
            model_key TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            param_json TEXT NOT NULL DEFAULT '{}',
            result_json TEXT,
            progress INTEGER NOT NULL DEFAULT 0,
            status_msg TEXT,
            start_time TEXT,
            end_time TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_tasks_model ON local_ai_tasks(model_key);
        CREATE INDEX IF NOT EXISTS idx_tasks_status ON local_ai_tasks(status);
        CREATE INDEX IF NOT EXISTS idx_tasks_created ON local_ai_tasks(created_at);

        CREATE TABLE IF NOT EXISTS real_avatar_models (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            source_type TEXT NOT NULL,
            source_file_path TEXT NOT NULL,
            thumbnail_path TEXT NOT NULL,
            duix_model_id TEXT NOT NULL,
            voice_id TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_real_avatar_created ON real_avatar_models(created_at);

        CREATE TABLE IF NOT EXISTS knowledge_bases (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT,
            source_type TEXT,
            source_url TEXT,
            status TEXT DEFAULT 'indexing',
            document_count INTEGER DEFAULT 0,
            chunk_count INTEGER DEFAULT 0,
            embedding_model TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS knowledge_documents (
            id TEXT PRIMARY KEY,
            knowledge_base_id TEXT NOT NULL,
            file_name TEXT NOT NULL,
            file_path TEXT,
            file_type TEXT,
            content TEXT,
            metadata_json TEXT DEFAULT '{}',
            chunk_count INTEGER DEFAULT 0,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (knowledge_base_id) REFERENCES knowledge_bases(id)
        );

        CREATE TABLE IF NOT EXISTS knowledge_chunks_meta (
            id TEXT PRIMARY KEY,
            knowledge_base_id TEXT NOT NULL,
            document_id TEXT NOT NULL,
            content TEXT NOT NULL,
            chunk_index INTEGER,
            start_position INTEGER,
            end_position INTEGER,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (knowledge_base_id) REFERENCES knowledge_bases(id),
            FOREIGN KEY (document_id) REFERENCES knowledge_documents(id)
        );

        CREATE INDEX IF NOT EXISTS idx_kb_status ON knowledge_bases(status);
        CREATE INDEX IF NOT EXISTS idx_kb_created ON knowledge_bases(created_at);
        CREATE INDEX IF NOT EXISTS idx_kdoc_kb ON knowledge_documents(knowledge_base_id);
        CREATE INDEX IF NOT EXISTS idx_kchunk_kb ON knowledge_chunks_meta(knowledge_base_id);
        CREATE INDEX IF NOT EXISTS idx_kchunk_doc ON knowledge_chunks_meta(document_id);
