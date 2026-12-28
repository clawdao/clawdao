-- 160_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：160 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。

CREATE TABLE IF NOT EXISTS orchestration_sub_strategies (
    id              TEXT PRIMARY KEY NOT NULL,
    strategy_id     TEXT NOT NULL,
    parent_id       TEXT,
    employee_id     TEXT NOT NULL,
    employee_name   TEXT NOT NULL,
    mode            TEXT NOT NULL DEFAULT 'serial'
                    CHECK(mode IN ('serial','parallel')),
    task_description TEXT NOT NULL,
    input_context   TEXT,
    output_context  TEXT,
    output_key      TEXT,
    expected_output TEXT,
    status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK(status IN (
                        'pending','running','completed','failed',
                        'skipped','retrying','awaiting_ceo'
                    )),
    retry_policy    TEXT NOT NULL DEFAULT 'retry_once'
                    CHECK(retry_policy IN (
                        'none','retry_once','skip_on_fail','escalate_to_ceo'
                    )),
    retry_count     INTEGER NOT NULL DEFAULT 0,
    started_at_ms   INTEGER,
    completed_at_ms INTEGER,
    error_message   TEXT,
    timeout_ms      INTEGER NOT NULL DEFAULT 300000,
    sort_order      INTEGER NOT NULL DEFAULT 0,
    created_at_ms   INTEGER NOT NULL,
    updated_at_ms   INTEGER NOT NULL,
    FOREIGN KEY (strategy_id) REFERENCES orchestration_strategies(id)
)
