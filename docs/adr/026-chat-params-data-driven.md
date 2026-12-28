---
title: "ADR-026: LLM 推理参数数据驱动 — Record<string, unknown> 而不是 typed interface"
type: adr
status: accepted
date: 2026-08-09
last_updated: 2026-08-09
author: Mavis (MiniMax Code)
parent: docs/plans/v1/v1.0.25/fix-llm-chat-params.md
decides: v1.0.25 chatParams 数据模型
audience: 维护者 / 贡献者 / AI 编码助手
related: ADR-027（auto-retry 默认 ON）/ pi-ai samplingParams / OpenAI codex ModelInfo
---

# ADR-026: LLM 推理参数数据驱动

## 0. 状态

**已接受** — 2026-08-09，作为 v1.0.25 fix-llm-chat-params 的一部分。

**触发事件**：2026-08-06 老板页（CEO chat）将默认 provider 切到 Kimi Coding (k3-256k) 后，memory-intent classifier（写死 `temperature: 0`）和 CEO chat 路径（Pi session 默认 0）连续 400，整个 LLM 链路挂掉。根因：Kimi Coding k3-256k **硬要求** `temperature = 1`，任何其他值返回 400。

**关联决策**：
- ADR-027（auto-retry 默认 ON）— 与本 ADR 一同落地
- ADR-021（多平台 VM 方案）— 无关，但同为 v1.0.24+ 阶段的开发规约

## 1. 背景

### 1.1 现状（v1.0.22）

LLM 推理参数（temperature / top_p / max_tokens / reasoning.* / thinking.*）的处理方式：

1. **代码里写死** — `ceo-chat-service.ts:1396` `temperature: 0`，`llmTriggerEvaluator.ts:181` `temperature: 0.1`，等等
2. **自由 map** — 顶层 `ChatOptions.temperature` / `maxTokens` 字段直传
3. **不感知 vendor 限制** — Kimi Coding 这种硬限制的 vendor 一改范围就全链路 400
4. **8 处 `temperature: 数字` 字面量** 散落在 backend 调用方

### 1.2 业界参考

| 项目 | 设计 | 优势 | 劣势 |
|------|------|------|------|
| **pi-ai**（我们 sidecar 用的） | `samplingParams: Record<string, unknown>` + 3 层合并 | 自由通道，加 vendor 字段不需改 schema | 类型不严，UI 渲染要查表 |
| **OpenAI codex** | `ModelInfo { support_verbosity, default_verbosity, ... }` 显式字段 | 类型严，IDE 提示好 | 每加 vendor 字段要改 schema + Rust 序列化 |
| **本计划选型** | **Record<string, unknown> + CHAT_PARAM_META 查表** | 抄 pi-ai 的灵活性 + codex 的 capability 声明 | UI 渲染依赖 META 表（不过这就是数据驱动该有的代价） |

## 2. 决策

采用 **`Record<string, unknown>` + `CHAT_PARAM_META` 元数据表** 的数据驱动方案：

```typescript
// services/chatParams.ts
export const CHAT_PARAM_KEYS = {
  TEMPERATURE: 'temperature',
  TOP_P: 'top_p',
  REASONING_EFFORT: 'reasoning.effort',
  THINKING_BUDGET_TOKENS: 'thinking.budget_tokens',
  // ... vendor-neutral canonical keys
} as const;

export type ChatParamsMap = Record<string, unknown>;

// ModelEntry 加 chatParams 字段
interface ModelEntry {
  // ... existing fields
  chatParams?: Record<string, unknown>;  // per-model safety defaults
}

// services/chatParamsMeta.ts
export const CHAT_PARAM_META: Record<string, ChatParamMeta> = {
  temperature: { key: 'temperature', kind: 'slider', min: 0, max: 2, ... },
  'reasoning.effort': { kind: 'select', options: [...] },
  // ...
};

// services/resolveChatParams.ts
export function resolveChatParams(
  entry, userOverrides, perCallOptions
): ChatParamsMap {
  // 3-layer merge: perCall > user > entry
  // undefined defers; explicit false/0/'' overrides
}
```

## 3. 选项对比

### 选项 A：typed interface `interface ChatParams { temperature?: number; ... }`

- **优点**：TypeScript 强类型；IDE 自动补全
- **缺点**：每加 vendor 字段要改 schema；新 vendor 上线 = 改 TS 编译；OpenAI o-series / Anthropic extended thinking / DeepSeek-R1 各自参数差异大，统一 interface 难维护
- **结论**：❌ vendor 频繁变化场景脆

### 选项 B：**Record<string, unknown>**（已选）

- **优点**：
  - pi-ai 已经验证（`samplingParams: Record<string, unknown>`）
  - 新 vendor 参数不需 schema 变更
  - UI 渲染由独立 META 表驱动，类型层和 UI 层解耦
- **缺点**：
  - 失去部分类型安全（chatParams.temperature 可能是 string）
  - UI 渲染依赖 META 完整性
- **缓解**：
  - `CHAT_PARAM_KEYS` 提供的 `as const` 字面量让 IDE 补全可用
  - `CHAT_PARAM_META` 是单一可审计的事实源，新增字段时强制加 META entry
- **结论**：✅ 选了

### 选项 C：OpenAI codex 风格 — 显式 ModelInfo 字段

- **优点**：Rust 序列化严格；能力声明清晰
- **缺点**：每加 model 都要改 Rust struct；与本计划的「让 catalog 数据驱动」目标冲突
- **结论**：❌ 工作量太大，与 v1.0.23+ provider catalog 改造不兼容

## 4. 落地结果

### 4.1 数据流（3 段合并）

```
调用方 ChatOptions.chatParams  (业务意图，最高优先)
       ↓  resolveChatParams()
User Settings Override           (用户在 ModelTab 覆盖)
       ↓
ModelEntry.chatParams            (per-model 安全值，catalog 数据驱动)
       ↓
最终 ChatParams  →  llmGateway.buildRequest()
       ↓
侧车 pi-ai (samplingParams 透明接收)
       ↓
vendor API (Kimi / OpenAI / ...)
```

### 4.2 自适应兜底（响应式 fallback，可选 opt-in）

错误模式库 `CHAT_PARAM_ERROR_PATTERNS`（6 个 pattern）：
- temperature invalid → 强制 1
- reasoning_effort not supported → 移除字段
- thinking.budget too large → 减半
- max_tokens too large → clamp 4096
- tool_calls not supported → 移除 tools
- context length exceeded → 减半 max_tokens

`callWithAdaptiveRetry` 包装 `callGatewayOnce`，最多 3 次重试。

### 4.3 数据驱动 — builtin templates

5 个代表 provider 已在 `BUILTIN_MODEL_TEMPLATES` 中填 `chatParams` 默认：
- OpenAI: `{ temperature: 0.7, top_p: 0.95, max_tokens: 4096 }`
- Anthropic: `{ temperature: 1.0, top_p: 0.95, max_tokens: 4096 }`
- DeepSeek: `{ temperature: 1.0, top_p: 0.95, max_tokens: 4096 }` (R1 ignores temperature)
- Qwen: `{ temperature: 0.7, top_p: 0.9, max_tokens: 4096 }`
- 月之暗面 (Kimi Coding): `{ temperature: 1, top_p: 0.95, max_tokens: 8192 }` ⭐

## 5. 不在范围内（out of scope）

- 修改侧车 pi-ai（已经是数据驱动，透明）
- 修改 agent-sdk 协议
- 引入新 Provider / Model / Capability 类型
- 替换 v1.0.22 之前的 chat 调用方（保留旧 `temperature` / `maxTokens` 顶层字段做 backwards compat）

## 6. 借鉴声明

- **pi-ai**（`/Users/devuser/projects/AI/apps/apps/pi/packages/ai/src/types.ts:82-189`）：
  - `SamplingParams` 自由通道
  - `simple-options.ts:27-30` 3 层合并算法
- **OpenAI codex**（`/Users/devuser/projects/AI/apps/apps/codex/codex-rs/protocol/src/openai_models.rs:42`）：
  - `ReasoningEffort` 枚举
  - `core/src/client.rs:908-916` `user.or(model_default)` + 静默 ignore

**不直接 fork 或 copy 代码**——ClawDao 保持自己的架构。

## 7. 验收

- [x] `ModelEntry.chatParams` 字段 + builtin templates 5 个代表 provider 默认值
- [x] `resolveChatParams()` 3 段合并 + 9 个单元测试
- [x] `CHAT_PARAM_META` 9 个字段
- [x] `llmGateway.buildRequest` 改用 `resolveChatParams`
- [x] `callWithAdaptiveRetry` + 6 个错误模式 + 7 个单元测试
- [x] 8 处写死 temperature 全部迁移到 chatParams 容器（grep 验收 0 命中）
- [x] ChatParamsEditor 组件 + 7 个 helper 单元测试
- [x] 现有测试 0 新增失败

## 8. 后续工作

- 把 `ChatParamsEditor` 嵌入 ModelTab / ApiProviderConfigForm（plan §7.1 UI 工作，3 天工期）— 留 v1.0.26 后续
- 错误模式库扩展：6 个月目标覆盖 10+ 模式
- 关闭 `ChatOptions.temperature` / `maxTokens` 顶层字段的 backwards compat（v1.1+ 计划）
