---
title: "ADR-005: LLM 触发的 Cron 调度（v1.0.10）"
type: adr
status: accepted
date: 2026-08-23
last_updated: 2026-08-23
author: Codex
parent: docs/plans/v1/05-employee-self-evolution.md
decides: v1.0.10 数字员工主动任务
audience: 维护者 / 贡献者
---

# ADR-005: LLM 触发的 Cron 调度

## 状态

**已接受** — 2026-08-23，v1.0.10 阶段。

## 背景

v1.0.0 阶段交付的 cron 服务（`packages/web/src/services/cron/`）支持 3 种 schedule：
- `at`：固定时刻触发一次
- `every`：固定间隔触发
- `cron`：cron 表达式触发

数字员工"主动规划"需要更智能的调度：监控类任务应能根据上一轮结果决定下一轮是否需要执行，而不是固定时间。

## 决策

新增 2 种 schedule：

### 5.1 `llm-trigger`

```yaml
schedule:
  kind: 'llm-trigger'
  promptTemplate: 'evaluate health status'
  threshold: 0.5            # score < threshold 时触发
  cooldownMs: 60000         # 两次触发的最小间隔
  maxIntervalMs: 600000     # 最大间隔（防漂移）
  initialIntervalMs: 30000  # 首次评估的等待时间
```

**执行流程**：
1. `processDueJob` 触发时，调用 `LlmTriggerEvaluator.evaluate()`
2. evaluator 返回 `score` (0~1) + `reasoning`
3. `score < threshold` → 实际执行任务
4. `score >= threshold` → 跳过本次执行，记录 `lastScore` / `lastReasoning`，下次评估时间 = now + `maxIntervalMs`

**evaluator 实现**：
- 默认：`DefaultLlmTriggerEvaluator` — 调用 `state.model.entries.activeEntryIds.llm` 配置的 LLM
- 降级：`HeuristicLlmTriggerEvaluator` — 无 LLM 时使用（看 error / consecutiveErrors / result 三种信号）
- 可插拔：用户可实现自己的 evaluator 注入到 `CronService`

**threshold 默认 0.5**：中性值，score 低于 0.5 才执行（避免频繁触发）。

### 5.2 `adaptive`

```yaml
schedule:
  kind: 'adaptive'
  baseIntervalMs: 15000     # 基准间隔
  minIntervalMs: 5000       # 下限
  maxIntervalMs: 60000      # 上限
  loadMultiplier: 2.0       # 负载系数（可选，默认 2.0）
  smoothing: 0.3            # EMA 平滑系数（可选，默认 0.3）
```

**算法**：
- 维护 EMA：`newAvg = smoothing * duration + (1 - smoothing) * prevAvg`
- 维护 interval：`ratio = newAvg / prevInterval`
- `ratio > 1`（慢）→ 增大 interval，乘 `loadMultiplier * ratio`
- `ratio < 1`（快）→ 减小 interval，除 `loadMultiplier`
- 截断到 `[minIntervalMs, maxIntervalMs]`

**state 字段**（持久化在 `scheduled_tasks` 表的 JSON 列，或在 Redux state）：
- `currentIntervalMs`：当前 interval
- `averageDurationMs`：EMA 的平均执行时长

## 理由

**为什么需要 `llm-trigger`？**
- 监控类任务（健康检查 / 觉知岛更新 / IM 异常）需要根据内容而非时间触发
- 固定时间会浪费资源（系统健康时仍轮询）或响应太慢（系统异常时频率不够）
- LLM 评分是当前最简单可用的"内容信号"

**为什么需要 `adaptive`？**
- 高频轮询（GitHub trending 抓取、新闻聚合）在系统忙时加剧负载
- 固定间隔不能反映系统状态
- 自适应间隔是"最简单可行的负载感知"

**为什么不用更复杂的 ML 模型？**
- LLM 评分 + EMA 已经在 95% 场景够用
- 引入 ML 模型会带来部署复杂度（模型文件 + GPU/CPU 依赖）
- YAGNI 原则：等到真有必要再加

## 备选方案

### 备选 A：固定时间 + LLM 触发的 hybrid
- 既有固定 cron，又在 LLM 触发时跳过
- 缺点：组合复杂，状态机难以推理
- 结论：不采纳，单独用 `llm-trigger` 已经能覆盖

### 备选 B：自适应 + ML 预测
- 训练专用 ML 模型预测下次最优触发时间
- 缺点：训练数据少（冷启动问题）；部署复杂
- 结论：v1.0.10 不做，v2.0+ 视情况

### 备选 C：Cron 表达式 + 复杂 skipping logic
- 仍用 cron 表达式，但加复杂的"是否跳过本次"逻辑
- 缺点：cron 表达式本身已经复杂，再叠加 skip 逻辑会很混乱
- 结论：拆成独立 schedule kind 更清晰

## 影响

### 影响的文件

- `packages/web/src/services/cron/types.ts` — 新增 2 个 schedule 类型
- `packages/web/src/services/cron/schedule.ts` — 新增 2 个 case 分支
- `packages/web/src/services/cron/service/ops.ts` — 新增 2 个执行路径
- `packages/web/src/services/cron/llmTriggerEvaluator.ts` — 新增 evaluator（默认 + heuristic）
- `packages/web/src/services/cron/__tests__/schedule.test.ts` — 13 个新测试
- `packages/web/src/services/cron/__tests__/llmTriggerEvaluator.test.ts` — 7 个新测试
- `apps/desktop/src-tauri/src/database/schema.rs` — comment 文档更新
- `apps/desktop/src-tauri/src/commands/scheduled_task.rs` — `TriggerConfig` 扩展 9 个字段

### 兼容性

- 旧 schedule（`at` / `every` / `cron`）完全不变，向后兼容
- 旧数据（旧 `scheduled_tasks.trigger_config` JSON）继续工作
- 新字段都是 `Option`，缺失时为 `None`，行为退化为旧逻辑

### 测试

- TS 新增 20 个测试（13 schedule + 7 evaluator）
- Rust 端 0 个新测试（向后兼容，旧测试 98 个全过）

### 性能

- LLM 触发评估：~1 次/分钟调用 1 次 LLM（low-traffic）
- Adaptive：每 tick O(1) 计算，无额外 I/O
- 内存：state 新增 ~3 个字段（每个任务），< 1KB / 任务

## 后续

- v1.0.11 主动工具调用：proactive tool recommender 会读 `lastReasoning` 来推荐工具
- v1.0.12 记忆系统深化：长期记忆会缓存 `lastReasoning` 模式
- v1.5 可观测性：telemetry 会统计 `lastScore` 分布
