-- 136_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：136 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE IF NOT EXISTS promotion_records (
            id TEXT PRIMARY KEY,
            attempt_id TEXT NOT NULL,
            promotion_state TEXT NOT NULL,
            reviewer_id TEXT,
            reviewed_at INTEGER,
            review_note TEXT NOT NULL DEFAULT '',
            FOREIGN KEY (attempt_id) REFERENCES attempt_states(id) ON DELETE CASCADE
        )
