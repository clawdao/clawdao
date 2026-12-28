-- 159_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：159 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE IF NOT EXISTS orchestration_strategies (
    id              TEXT PRIMARY KEY NOT NULL,
    goal_id         TEXT NOT NULL,
    mode            TEXT NOT NULL CHECK(mode IN (
        'serial','parallel','conditional'
    )),
    description     TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK(status IN (
                        'pending','running','completed','failed',
                        'awaiting_ceo','cancelled'
                    )),
    created_at_ms   INTEGER NOT NULL,
    updated_at_ms   INTEGER NOT NULL,
    FOREIGN KEY (goal_id) REFERENCES session_goals(session_id)
)
