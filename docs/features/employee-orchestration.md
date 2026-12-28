# 数字员工编排（Employee Orchestration）

> **版本**：v1.0.26 · B3 工作线 · 计划文档 31-employee-orchestration-design.md

## 这是什么

数字员工编排让 CEO 可以把一个需要**多名员工协作**的目标自动拆解为
「策略树」（strategy tree），分配员工、串/并行执行、跟踪进度，
失败按重试策略处理，重要决策点通知 CEO 介入。

三体系协作：B1 Goal System（长期目标）+ B2 Todo List（步骤清单）+
B3 Orchestration（多员工分工）。

## 核心概念

| 概念 | 说明 |
|------|------|
| 编排策略（orchestrationStrategy） | 绑定在 goal 上的一组子任务集合，mode 为 serial / parallel / conditional（conditional 求值留到 v1.1，当前按 serial 执行） |
| 子策略（subStrategy） | 分配给单个员工的子任务，含任务描述、重试策略、超时、上下游（parentId / outputKey） |
| 上下文管道（pipelineContext） | 运行期的产出收集器：前序子任务的产出按 outputKey 汇聚，作为后续子任务的输入 |
| 策略状态 | `pending` / `awaiting_ceo` / `running` / `completed` / `failed` / `cancelled` |
| 子策略状态 | `pending` / `running` / `retrying` / `completed` / `failed` / `skipped` / `awaiting_ceo` |
| 重试策略（retryPolicy） | `none`（失败即终止）/ `retry_once`（退避重试一次）/ `skip_on_fail`（跳过继续）/ `escalate_to_ceo`（挂起并通知 CEO） |

## 工作流

1. CEO 收到多员工任务 → 调 `create_orchestration(goalId, objective, ceoConfirm?)`。
2. StrategyPlanner 用 LLM 拆解为策略树 → 落库（`orchestration_strategies` + `orchestration_sub_strategies`）。
3. 默认 `ceoConfirm=true`：策略进入 `awaiting_ceo`，用户在 BossPage「编排」tab 的审批对话框里 [拒绝 / 执行]。
4. 执行（`execute_orchestration` 或审批「执行」按钮）→ Orchestrator 按 mode 串/并行调度：每个子任务先建员工 mini-goal（复用 B1，session key `employee:{employeeId}:{subId}`），再经 piAdapter 派发给员工，产出写回 `outputContext` 并汇入 pipelineContext。
5. 失败按 retryPolicy 收尾；`escalate_to_ceo` 会在 CEO 会话写入一条 system 通知消息。
6. 全部走完 → 策略 `completed`（有失败子任务则 `failed`）。

## 用户入口

| 入口 | 位置 | 能力 |
|------|------|------|
| BossPage「编排」tab | 老板页 | 全量策略看板：进度条 + 子任务状态/耗时/错误 + 审批对话框 |
| CEO 工具 | CEO session | `create_orchestration` / `execute_orchestration` |
| CEO 通知 | CEO 会话消息流 | 子任务失败/升级时写入 system 消息（`[编排通知]` 前缀） |

## 种子模板（F-1）

`services/orchestration/seedOrchestrations.ts` 内置 3 个编排：
短视频生产（串行 3 步）/ 竞品分析 / 周报生成。结构与 StrategyPlanner
输出同构，可直接作为 create_orchestration 的拆解结果落库。

## 模块地图

| 层 | 位置 |
|----|------|
| 持久化（唯一来源） | Rust `orchestration_store.rs`（2 表）+ `commands/orchestration.rs`（10 IPC） |
| TS 封装 | `services/orchestration/orchestrationService.ts`（invoke + 变更事件） |
| 规划 | `services/orchestration/strategy-planner.ts`（prompt + `parseStrategies` 纯函数） |
| 执行 | `services/orchestration/orchestrator.ts` + `pipeline-context.ts` + `goal-integration.ts` |
| CEO 工具 | `services/orchestration/ceo-tools.ts`（ToolDefinition + execute，注入式） |
| 通知 | `services/orchestration/notify-ceo.ts`（system 消息 + pub-sub） |
| 生产装配 | `services/orchestration/runtime.ts`（piAdapter dispatch / LLM / 单例） |
| 种子 | `services/orchestration/seedOrchestrations.ts` |
| UI | `components/OrchestrationPanel/`（看板 / 策略卡 / 子任务卡 / 审批对话框） |

## 与 plan 的架构差异（与 ADR-029 同源）

- plan 假设 总线事件：实际事件走进程内 pub-sub（OrchestrationService.subscribe）。
- plan 把编排工具写在 `services/pi/ceoTools.ts`：实际独立成 `services/orchestration/ceo-tools.ts`，保持 ceoTools.ts 聚焦（§10）。
- LLM complete 直连 OpenAI 兼容端点（与 LlmTaskDecomposer 同模式），chatParams 走 `CHAT_PARAM_DEFAULTS.STRATEGY_PLANNER`。
