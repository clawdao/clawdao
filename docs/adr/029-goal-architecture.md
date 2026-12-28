# ADR-029：持续目标系统架构（Goal System）

> **状态**：已接受（2026-08-14，v1.0.26 B1 工作线落地）
> **计划**：docs/plans/v1/v1.0.26/29-digital-employee-goal-system.md
> **注意**：plan 29 原拟编号 ADR-023，落地时 023 已被 VRM/Live2D 清理占用，改用 029。

## 背景

数字员工需要一个「跨多轮对话持续工作」的机制。单次 chat turn 结束后，
未完成的长期目标会随对话中断而丢失。Codex 的 goal/continuation 机制
（create_goal / get_goal / update_goal + continuation 提示词）提供了可参考的范式。

## 决策

1. **持久化走 SQLite（`session_goals` + `goal_continuation_deferrals`）**，
   DDL 唯一来源 `goal_store::migrate()`，由 `database::migrations` 调用（§10 单一机制）。
   一个 session 同一时刻至多一个未完成 goal；`complete` 可被新 goal 整体替换。
2. **状态机 6 态**：active / paused / blocked / usage_limited / budget_limited / complete；
   `complete` 是终态。权限三分：Agent 只能置 complete/blocked（带 `expected_goal_id`
   乐观锁）；系统置 budget_limited/usage_limited；用户控制 paused。
3. **延续循环在 TS 侧实现（GoalContinuation）**，不在 Rust 起后台线程。
   plan 29 §6.1 的 Rust GoalEngine 设计依赖 moduleBus 的 `session:idle` 事件，
   但当前代码库已收敛到 session-engine（无 moduleBus）。事件源改为
   SessionEngine `engine:status-change → idle`，通过构造函数注入订阅函数保持可测。
4. **token 计费由调用方驱动**：LLM turn 完成后 SessionPanel 调
   `accountGoalTurnUsage`（非 bus 事件）；`tokens_used >= token_budget` 即超限
   转 budget_limited（恰好达到预算也算）。time_used_seconds 纯累计不触发转态。
5. **MCP 工具（create_goal / get_goal / update_goal）以「定义 + handler」
   形式导出**，由 Agent 工具执行层注入 GoalService 挂载 —— 当前 MCP 层面向
   外部 server 配置，无进程内工具注册表，不做过度设计。
6. **steering 提示词将 objective 视为用户数据**（`<objective>` XML 包裹 + 转义），
   防止目标内容注入高优先级指令。

## 备选方案

- **Rust 后台 GoalEngine 线程**（plan §6.1 原案）：与现有 session-engine 事件流
  双轨并行，违反 §10 单一机制，否决。
- **goal 存 Redux persist / localStorage**：不符合 durable writeback 护栏
  （kill -9 丢状态），否决。

## 影响

- 新增 Rust 模块：`goal_store.rs` / `goal_accounting.rs` / `commands/goal.rs`
  （12 个 IPC 命令）。
- 新增 TS：`services/goal/*`、`store/slices/goalSlice.ts`、`components/GoalPanel/*`、
  `components/SessionPanel/GoalProgress.tsx`、BossPage「目标」tab。
- 测试：Rust 17 个（store 12 + accounting 5）、TS 35 个（steering / continuation /
  mcp-tools / accounting / format）。
