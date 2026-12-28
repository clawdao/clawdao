-- 165_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：165 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ v1.0.32 / plan 071 W3 —— **派工闸门需要的三个列**：
--
--   ① `max_concurrent_tasks` —— 053 §3.4 的并发闸门（`ConcurrencyLimiter`）读它，
--      但 employees 表**从来没有这一列** ⇒ 闸门在真机上**无真值可读**。
--   ② `can_request_scaling` —— 满了能不能排队（满了 ⇒ 报 CONCURRENCY_LIMIT_REACHED）。
--   ③ `app_links` —— 员工的「已安装应用关联」（plan 052 D-4）：
--      UI（`InstalledAppsTab`）与传参（`characterEmployee.ts`）**早就写好了 appLinks**，
--      但侧写 employee 命令**完全没有它的读写** ⇒ **勾了不落库**。
--      ⇒ 派工要带 cwd，就必须先让「员工常驻哪个应用」存得住。
--
-- ⚠️ 这三列都属于「**机器必须判定**」那一层（权限 / 路由）——
--    语义层（擅长什么）仍然只由 `system_prompt` 承载（plan 052 §0.2.2）。

ALTER TABLE employees ADD COLUMN max_concurrent_tasks INTEGER;

ALTER TABLE employees ADD COLUMN can_request_scaling INTEGER;

ALTER TABLE employees ADD COLUMN app_links TEXT;
