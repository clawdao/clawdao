-- 181_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：181 / 181（**非容错**：失败必须炸）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ 2026-12-11 —— **托管承接单的执行历史**（用户批注：「参考定时任务来处理会话、执行历史」）。
--
-- ## 为什么需要它
--
-- `managed_issues` 是**一行一单、覆盖写**的执行态表（只回答「这台机器执行到哪一步了」），
-- ⇒ 同一条单重跑 N 次也只留最后一次 ⇒ **执行历史无从谈起**。
-- 定时任务那边早就是「每次执行一条 `task_executions` + 带 `session_key`」
-- ⇒ 任务中心的「执行历史」能点开每一次的会话。
-- 本表把承接单**对齐到同一套模型**：
--   · 每次执行一条记录（`exec_id` 唯一）；
--   · 带 `session_key` ⇒ 前端「查看会话」与定时任务同一条链路；
--   · `employee_id` / `workdir` 如实记录**当次**是谁、在哪个仓库跑的（换人不改历史）。
--
-- ## 约定
--
-- 1. **不替代 `managed_issues`**：本表只追加、不覆盖；行的「最新状态」仍看 `managed_issues`。
-- 2. `status` 用执行侧口径：`running` / `done` / `failed` / `cancelled`（与本地 6 态同族，
--    但**只写终态与开始态**，不写 `queued` —— 排队不算一次执行）。
-- 3. `duration_seconds` 由 sidecar 自己算（`started_at` → `finished_at`）；算不出就留 NULL，
--    **不许写 0 冒充**（同 178 / 180 的约定 5）。
-- 4. 迁移每次开库都会重跑 ⇒ 全部 `IF NOT EXISTS`。

CREATE TABLE IF NOT EXISTS managed_issue_executions (
  exec_id          TEXT PRIMARY KEY,
  public_no        TEXT NOT NULL,
  status           TEXT NOT NULL,            -- 'running' | 'done' | 'failed' | 'cancelled'
  employee_id      TEXT,                     -- 当次实际执行人（如实记录）
  session_id       TEXT,                     -- 当次会话 id（`managed-<publicNo>-<execId>`）
  session_key      TEXT,                     -- `clawdao:employee:<emp>:<sessionId>`（前端「查看会话」用）
  workdir          TEXT,                     -- 当次工作目录
  started_at       TEXT NOT NULL,
  finished_at      TEXT,
  duration_seconds REAL,
  error            TEXT,
  created_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_managed_issue_executions_public_no
  ON managed_issue_executions(public_no, started_at DESC);
