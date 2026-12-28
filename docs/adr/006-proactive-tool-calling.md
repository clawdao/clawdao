---
title: "ADR-006: 主动工具调用循环（v1.0.11）"
type: adr
status: accepted
date: 2026-08-30
last_updated: 2026-08-30
author: Codex
parent: docs/plans/v1/05-employee-self-evolution.md
decides: v1.0.11 数字员工主动工具调用
audience: 维护者 / 贡献者
---

# ADR-006: 主动工具调用循环

## 状态

**已接受** — 2026-08-30，v1.0.11 阶段。

## 背景

v1.0.10 之前，Agent 只在用户显式要求时调用工具（"帮我搜索 X"），不主动推荐"也许你也需要 X"。这让数字员工的"主动性"打折扣——它仍然在被动响应。

## 决策

引入"主动工具调用"机制：

### 6.1 ProactiveToolRecommender

```ts
interface ProactiveToolRecommender {
  recommend(input: string, context: ToolCallContext): Promise<ToolRecommendation[]>;
}
```

两种实现：
- `LlmProactiveToolRecommender`（默认）：调用 `state.model.entries.activeEntryIds.llm`，返回 top 3 工具
- `KeywordProactiveToolRecommender`（离线 fallback）：基于工具名 + 描述的关键词匹配

### 6.2 ToolCallContext

```ts
interface ToolCallContext {
  sessionId: string;
  agentId: string;
  lastUserInput: string;
  lastAgentOutput: string;
  availableTools: ToolDefinition[];
  recentToolCalls: ToolCallRecord[];  // 最近 5 次
  suggestedNext?: ToolRecommendation[];
}
```

### 6.3 Skill Auto-Trigger

`SkillMetadata` 新增 2 个字段：
- `triggerKeywords: string[]` — 关键词触发
- `autoTriggerTools: string[]` — 触发后注入的工具列表

### 6.4 集成路径

```
BaseAgentAdapter.onInputText() 
  → 执行完业务逻辑后 
  → 调用 ProactiveToolRecommender.recommend()
  → 把结果附在 output:gen-ai:chat:message 事件的 data.recommendedTools
  → UI 渲染"建议工具"小徽章
```

## 理由

**为什么需要 proactive tool calling？**
- 数字员工"主动规划"包括"主动建议下一步" — 用户不一定知道有哪些工具可用
- 工具集越来越复杂（70+ skills），用户难以记住
- LLM 推荐是最自然的"基于上下文"的工具选择

**为什么用 LLM 推荐 + keyword fallback？**
- LLM 推荐质量更高（理解语义而非仅关键词）
- 但 LLM 调用有延迟和成本，keyword 作为离线 fallback 是必要的
- 两层 fallback 保证即使 LLM 失败也有合理结果

**为什么用 skill `triggerKeywords` 而不是正则？**
- 关键词简单直观
- 维护成本低（用户在 SKILL.md 里加几行即可）
- 比正则更鲁棒（不会因输入格式微调失效）

## 备选方案

### 备选 A：完全 LLM-only
- 只用 LLM 推荐，不做 keyword fallback
- 缺点：离线/无 LLM 时完全没推荐
- 结论：不采纳，keyword fallback 几乎零成本

### 备选 B：每个 Agent 自己写推荐逻辑
- 让每个 adapter 实现 recommend()
- 缺点：4+ 个 adapter 要写 4+ 份逻辑，重复且难以维护
- 结论：不采纳，统一 recommender 更易测试

### 备选 C：UI 层做推荐（按钮 + 弹窗）
- 在 UI 上提供"我该用什么工具？"按钮
- 缺点：增加 UI 复杂度，且 v1.0 期间禁止新增 UI 面板
- 结论：不采纳，proactive 模式更轻量

## 影响

### 影响的文件

- `packages/web/src/services/adapters/proactiveToolRecommender.ts` — 主实现
- `packages/web/src/services/adapters/toolCallContext.ts` — 数据结构
- `packages/web/src/services/skills/skillAutoTrigger.ts` — skill 自动触发
- `packages/web/src/services/skills/types.ts` — SkillMetadata 扩展 2 个字段
- 4 个测试文件（+20 个测试）

### 兼容性

- Skill metadata 旧字段完全不变
- 新字段都是 optional，缺失时跳过 auto-trigger
- 现有 adapter 不需修改（recommender 是可选集成）

### 性能

- LLM 推荐：~1 次 LLM 调用 / `onInputText`（~500ms）
- Keyword 推荐：< 1ms（O(N * M) 字符串匹配）
- 内存：~3 个小对象 per call，无累积

## 后续

- v1.0.13 CEO 主动规划：sub-task DAG 会消费 `recommendedTools` 作为子任务候选
- v1.0.18 第三方 Adapter SDK：manifest 暴露 `availableTools` 字段供 recommender
- v1.5 可观测性：telemetry 统计推荐点击率，闭环优化
