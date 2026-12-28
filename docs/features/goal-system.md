# 持续目标系统（Goal System）

> **版本**：v1.0.26 · B1 工作线 · 计划文档 docs/plans/v1/v1.0.26/29-digital-employee-goal-system.md · 架构决策 [ADR-029](../adr/029-goal-architecture.md)

## 这是什么

持续目标（sessionGoal）让数字员工可以为一个**跨多轮对话的长期目标**持续工作：
用户给一个 session 设定目标后，每轮对话结束（session idle）系统会自动注入
「延续提示词」发起新一轮，直到 Agent 判定目标达成（complete）或受阻（blocked），
或用户主动暂停 / 取消。

## 核心概念

| 概念 | 说明 |
|------|------|
| 持续目标（sessionGoal） | 绑定在 session 上的长期目标，含 objective、状态、token 预算与累计用量 |
| 目标状态 | 6 态：`active` / `paused` / `blocked` / `usage_limited` / `budget_limited` / `complete` |
| 目标延续（goalContinuation） | session idle 时自动注入 steering 提示词发起新 turn |
| 延续延迟（goalDeferral） | 用户按 session 暂停「自动延续」的标记，goal 本身仍是 active |
| 目标预算 | 可选 token 预算；`tokens_used >= token_budget` 自动转 `budget_limited`（恰好达到也算超限） |
| 目标引导（goalSteering） | 注入 Agent 上下文的提示词模板（continuation / budget_limit / objective_updated） |

## 权限分工（硬约束）

- **Agent（模型）**：只能调用 `update_goal(status: complete | blocked)`，且必须携带 `expected_goal_id` 乐观锁。
- **系统**：自动控制 `budget_limited` / `usage_limited`（计费入口 `account_goal_usage`）。
- **用户**：控制 `paused` / 恢复 / 编辑 objective / 取消目标 / 暂停自动延续。

## 用户入口

| 入口 | 位置 | 能力 |
|------|------|------|
| BossPage「目标」tab | 老板页 | 全量 goal 列表、按 session 新建（含 3 个种子模板）、编辑 / 暂停 / 恢复 / 暂停延续 / 取消 |
| Session 内进度条 | 会话头部下方（GoalProgress） | 状态 + objective + token 进度 + 用时 |
| Sidebar 指示器 | 会话列表行内（GoalIndicator） | 有 goal 的 session 显示状态圆点 + 标签 |

## 种子模板（S4-1）

`services/goal/seedGoals.ts` 内置 3 个场景：整理工作区（建议预算 20k）、
代码审查（30k）、知识总结（10k）。新建目标对话框可一键填入。
「整理工作区」种子附带 5 步初始任务清单（plan 30 Stage D D-1）。

## 任务清单（Todo List，plan 30）

Agent 通过 `update_plan` 工具维护当前 session 的任务清单，在聊天消息流中
以勾选清单（PlanBlock）渲染：pending（灰○）/ in_progress（蓝◉粗体）/
completed（绿✓删除线）。step 文本里的文件路径（`` `src/foo.ts` ``）可点击打开。

> **v1.0.29（plan 044）**：任务清单升级为「计划先行 + 逐项执行」契约——
> 预计需要 **≥3 次工具调用**（>2 步）的任务必须先 `update_plan` 再动手，
> 步骤粒度 3-12 条，每完成一步立即更新状态（一个 in_progress）；执行步骤
> 时间线保留，另在输入框上方常驻 PlanStrip（N/M + 当前步）。

| 要点 | 说明 |
|------|------|
| 工具 | `update_plan`（sidecar extension `embedded/agent-server/src/extensions/plan.ts` 注册给所有 Pi 会话；校验：至少 1 步、至多 1 个 in_progress、>12 步仅 warning）。桌面经 `planBridge.consumeUpdatePlanToolResult` 消费 tool_result 快照 |
| 存储 | 不持久化（TDL-2）：Redux `planSlice` + 会话消息流（role=tool 消息，随日志重建） |
| 事件 | 进程内 `planBridge.emitPlanUpdated`（Redux + 消息流 + 订阅者，§10 唯一入口） |
| Goal 集成 | `create_goal` 可带 `plan_steps`（沿用 update_plan 校验）；延续提示词自动携带「Plan progress」段落 |
| Steering / 护栏 | 共享文本单一来源 `services/plan/planSteering.ts`（GoalSteering 引用，goal → plan 依赖方向）；无 plan 连跑 ≥3 次工具调用由 `planGuard` 注入一次幂等提醒 |
| UI | 消息流 PlanBlock 穿插（SessionPanel / CEO 两路径）+ 输入框上方 `PlanStrip` 常驻（共用组件，不取代执行步骤） |

## 数据与接口

- SQLite 表：`session_goals`（主键 session_id）+ `goal_continuation_deferrals`，
  DDL 唯一来源 `goal_store::migrate()`（§10 单一机制）。
- Tauri IPC：`create_goal` / `get_goal` / `list_goals` / `update_goal` /
  `pause_goal` / `resume_goal` / `update_goal_objective` / `clear_goal` /
  `account_goal_usage` / `has_goal_deferral` / `set_goal_deferral` / `clear_goal_deferral`。
- TS 服务层：`services/goal/`（GoalService / GoalSteering / GoalContinuation /
  GoalAccounting / mcp-tools / seedGoals）；Redux 镜像 `store/slices/goalSlice.ts`。
- MCP 工具：`create_goal` / `get_goal` / `update_goal`（`services/goal/mcp-tools.ts`）。

## 计费接线

SessionPanel 的 streamChat turn 完成后调用
`accountGoalTurnUsage(sessionId, usage, durationMs)`（`services/goal/GoalAccounting.ts`）：
无 active goal 时 no-op；计费失败只告警不阻塞聊天主路径。

## 已知边界

- `usage_limited` 状态由 LLM 额度错误驱动，当前版本尚无自动检测器（保留状态位）。
- 预算耗尽后如需继续：取消旧 goal，用更高预算重建（v1.0.26 不提供预算原地修改）。
- 延续循环由 TS 侧 `GoalContinuation` 驱动（当前代码库已无 moduleBus，事件源是
  SessionEngine 的 `engine:status-change → idle`）。
