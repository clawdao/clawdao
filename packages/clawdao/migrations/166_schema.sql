-- 166_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：166 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ v1.0.35 / plan 122 W7 —— **托管编排器 sidecar 化**。
--
--   ① `managed_issues` —— ⭐ **执行侧状态表**（方案 §10.7）。
--      ⚠️ 它**不再**存「是否托管 / 托管给谁 / 排期策略」——那些是**服务端事实**
--      （`feedback_issues.auto_manage`，11 键冻结契约）⇒ 这里**只**存
--      「**本机执行到哪一步**」+ 展示必需的快照。
--      ⇒ 本地表丢了最坏是「重新纳管一次」，**不会**丢用户的托管设置。
--
--   ② `task_executions` 加两列 —— 方案 §10.7 末段：
--      `queued_at`（入队时刻）+ `wait_seconds`（等了多久）
--      ⇒ 没有这两列，「等了多久」无法度量，编排器没有历史数据可学。
--      ⚠️ **不改已发布的 `030`**（它已发布 ⇒ 只能新建 migration 加列）。
--
-- ⚠️ 本迁移**可能已在开发库上被旧版本跑过一次**（166 是未发布的预置版）⇒
--    新增列**一律再补一条容错 `ALTER TABLE`**：`CREATE TABLE IF NOT EXISTS` 不会给
--    已存在的表补列，而 `ALTER TABLE ... ADD COLUMN` 在列已存在时报错、被本文件的
--    「原实现容错」标记吞掉 ⇒ 两种库状态都能收敛到同一份 schema。

CREATE TABLE IF NOT EXISTS managed_issues (
            public_no     TEXT PRIMARY KEY,
            issue_type    TEXT NOT NULL DEFAULT '',
            title         TEXT NOT NULL DEFAULT '',
            priority      INTEGER NOT NULL DEFAULT 2,
            assignee_id   TEXT NOT NULL DEFAULT '',
            local_task_id TEXT,
            managed_at    TEXT NOT NULL,
            not_before    TEXT,
            queued_at     TEXT,
            started_at    TEXT,
            finished_at   TEXT,
            state         TEXT NOT NULL DEFAULT 'managed',
            sync_state    TEXT NOT NULL DEFAULT 'synced',
            sync_error    TEXT,
            updated_at    TEXT NOT NULL,
            -- ⭐ D2（§10.14.5）：承接单必须补「工作目录」语义 ——
            --   一条 issue 可能指向别的产品/仓库，不能都改 ClawDao 自己的代码。
            workdir       TEXT,
            -- ⭐ 排队原因（编排面板「为什么在等」的唯一数据来源）。
            queue_reason  TEXT,
            -- ⭐ 本机执行进度（**只在本机**；不上报服务端，G14）。
            percent       INTEGER NOT NULL DEFAULT 0,
            -- ⭐ 失败原因（**人话**，永不写原始异常/token/端点，G16）。
            error         TEXT,
            -- ⭐ 远端 12 态 + auto_manage 的**展示快照**（缓存，**不作判据**，§10.7）。
            remote_status    TEXT NOT NULL DEFAULT '',
            auto_manage_json TEXT,
            -- ⭐ 已下发给本机（编排器接管的时刻）。
            dispatched_at TEXT,
            -- ⭐ 服务端最近一次把这条**下发给本机**的轮询时刻（对账用：
            --   只有「曾经被下发过」的行，才可能因为「这次没下发」而被判定撤销）。
            polled_at     TEXT
        );

CREATE INDEX IF NOT EXISTS idx_managed_issues_state ON managed_issues(state);

ALTER TABLE task_executions ADD COLUMN queued_at TEXT;

ALTER TABLE task_executions ADD COLUMN wait_seconds REAL;
