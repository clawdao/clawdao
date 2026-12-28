---
title: "ADR-008: CEO 主动规划与 DAG 派单（v1.0.13）"
type: adr
status: accepted
date: 2026-09-13
last_updated: 2026-09-13
author: Codex
parent: docs/plans/v1/05-employee-self-evolution.md
decides: v1.0.13 数字员工 CEO 主动规划
audience: 维护者 / 贡献者
---

# ADR-008: CEO 主动规划与 DAG 派单

## 状态

**已接受** — 2026-09-13，v1.0.13 阶段。v1.2（数字员工自演化）4 子阶段全部完成。

## 背景

v1.0.12 之前，CEO Agent 的"主动规划"能力只是"识别 + 拆 tasks"（v2.10 ~ v2.16），但执行仍然是单 layer、单员工的"调用 → 等回复"。

复杂任务（如"写一篇博客"）需要多员工协作（调研 / 撰写 / 配图 / 校对），CEO 主动规划的核心是：
1. 拆分为有依赖关系的 sub-task DAG
2. 自动化派单到合适的员工
3. 尊重依赖关系 + 并发执行

## 决策

### 8.1 TaskDecomposer

```ts
interface TaskDecomposer {
  decompose(input: string, context: DecomposerContext): Promise<TaskDag>;
}
interface TaskDag { nodes: SubTask[]; edges: TaskDep[]; estimatedTotalTimeMs: number; }
```

实现：
- `LlmTaskDecomposer`（默认）：调用 active LLM，输出 JSON DAG
- `MockTaskDecomposer`（fallback）：3 节点固定 DAG（research → write → review）

### 8.2 AutoDispatcher

算法：
1. 技能匹配（≥ 1 个 requiredSkills 命中）
2. 角色匹配（suggestedEmployeeType vs role）
3. 在线状态加分（status = 'online' / 'ready'）
4. active employee 加分
5. 历史成功率加分
6. 选 top 1；fallback：active → first → dummy

### 8.3 DagRunner

算法：
1. 拓扑排序生成 levels（throw on cycle）
2. 按 level 并发执行（maxConcurrency = 4 默认）
3. 通过 `onProgress` 回调报告进度
4. 支持 `AbortSignal` 取消
5. 返回结果包含 completed / failed / results 三个字段

### 8.4 集成路径

```
useCeoChat.send(text)
  → classifyIntent → tasks[]
  → if any task.description.length > 100:
      → decompose → TaskDag
      → runDag with autoDispatcher + executor
      → 把 DagRunResult 报告到 CEO chat
```

## 理由

**为什么用 DAG 而不是 flat list？**
- sub-task 之间有依赖（必须先调研再写）
- flat list 无法表达"并行 + 串行混合"
- DAG 是行业标准（Airflow / Prefect / Temporal 都用 DAG）

**为什么 maxConcurrency = 4？**
- 经验值：太多并发会压垮 LLM API
- 4 个并发对 OpenAI / Anthropic rate limit 安全
- 可配置（v1.5+ 通过 settings 暴露）

**为什么 LLM + Mock 双实现？**
- LLM 强但有延迟和成本
- 离线 / 无 LLM 时 mock 保证功能可用
- 测试时 mock 保证 CI 不依赖外部 API

**为什么用 DispatcherDecision 显式返回？**
- 决策可追溯（log + audit）
- 易于测试
- UI 可显示"为什么派给这个员工"

## 备选方案

### 备选 A：单 layer 串行执行
- CEO 一个个调用员工
- 缺点：太慢，无法利用并行
- 结论：不采纳

### 备选 B：用 Temporal / Inngest 等外部 workflow 引擎
- 强大但引入外部依赖
- 缺点：增加部署复杂度
- 结论：不采纳，自己实现轻量 DAG 足够

### 备选 C：让员工自己决定 sub-task
- 员工 A 调用员工 B
- 缺点：失去全局视野
- 结论：不采纳，CEO 集中调度更可控

## 影响

### 影响的文件

- `packages/web/src/services/ceo/taskDecomposer.ts` — LLM + Mock 双实现
- `packages/web/src/services/ceo/autoDispatcher.ts` — 派单算法
- `packages/web/src/services/ceo/dagRunner.ts` — DAG 执行引擎
- 2 个测试文件（+14 个测试）

### 兼容性

- `classifyIntent` 已有 `tasks[]` 字段不变
- 新逻辑是"在 tasks.length > 1 时升级为 DAG" — 向后兼容
- 现有 single-task 调用路径不变

### 性能

- LLM 分解：~1 次 LLM 调用（~1-2s）
- DAG 执行：4 并发，总时间 = max(per-level time)
- AutoDispatcher：< 1ms（纯函数）

### 测试

- 14 个新测试
  - 4 个 taskDecomposer.test.ts
  - 10 个 dagRunner.test.ts
  - 0 个 autoDispatcher.test.ts（待补，可在 v1.0.13 followup）

## 后续

- v1.0.13 followup: 补 autoDispatcher 测试 + 集成 useCeoChat
- v1.5 可观测性：telemetry 统计 DAG 执行时间 / 成功率
- v2.0+：跨 session DAG 持久化（支持"明天继续昨天的任务"）
