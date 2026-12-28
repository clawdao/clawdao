---
title: "ADR-019 — Provider 4 能力抽象（omni / embedding / tts / asr）"
type: adr
status: accepted
date: 2026-07-02
parent: docs/plans/v1/12-digital-employee-live-platform.md
sub_phase: v1.0.23
deciders: ClawDao Labs + 主要维护者
---

# ADR-019 — Provider 4 能力抽象

## 背景与问题

v1.0.0 ~ v1.0.22 的 provider 抽象只覆盖 LLM：

- `packages/shared-utils/src/providerCatalog.ts` 7 个 LLM Provider + Pi 26 内置 = 33 个 LLM
- TTS / ASR / Embedding 走独立 service，无 provider 抽象
- 无 omni capability（Omni Realtime 在 AGENTS.md 历史是 banned 项）

**v1.0.25 B2 LiveAct 集成需要 omni capability**（实时音视频对话）。
**v1.2 RAG 需要 embedding capability**。

## 决策

**复用现有 Provider 类型，加 `capabilities` 字段；不引入新 Capability 类型。**

```typescript
// packages/shared-utils/src/providerCatalog.ts
export type ProviderCapability = 'llm' | 'omni' | 'embedding' | 'tts' | 'asr'

export interface Provider {
  id: string
  displayName: string
  apiKeyEnv: string
  baseUrl?: string
  capabilities: ProviderCapability[]   // ← 新字段
  models: { llm?; omni?; tts?; asr?; embedding?; }
}
```

### 5 capability 独立选择 + 命中顺序回退

```typescript
export interface ProviderSelection { llm; omni; embedding; tts; asr; }

export const selectProviderFor = (state, cap) => {
  const id = state.selection[cap]
  return CATALOG.find(p => p.id === id && p.capabilities.includes(cap))
      ?? CATALOG.find(p => p.capabilities.includes(cap))!
}
```

### Provider capabilities 分布

| Provider | capabilities | 关键 model |
|---|---|---|
| Qwen (DashScope) | `['llm', 'omni', 'embedding', 'tts', 'asr']` | 5 能力全有，1 个 `DASHSCOPE_API_KEY` 启用 |
| OpenAI | `['llm', 'tts', 'asr', 'embedding']` | gpt-4o / tts-1 / whisper-1 / text-embedding-3-small |
| Anthropic | `['llm']` | 仅 LLM |
| Gemini | `['llm', 'omni', 'embedding']` | 3 能力 |
| 新增 Volcengine Doubao | `['omni', 'tts', 'asr']` | **不直连 LLM** |
| DeepSeek / Ollama / OpenRouter | `['llm']` | 仅 LLM |

## 决策依据

### 为什么不引入新 Capability 类型

**§10 单一机制原则**（[coding-standards.md §10](../coding-standards.md)）：同一机制只能有 1 个真实实现位置。Capability 是 Provider 的属性，不是独立机制。引入新 Capability 类型会创建第二个「provider capability」实现位置。

### 为什么用字符串字面量而非 enum

TS 字符串字面量 union (`'llm' | 'omni' | 'embedding' | 'tts' | 'asr'`)：
- 编译期检查（拼错即报错）
- 零运行时开销
- 与 JSON over Tauri 序列化兼容（serde `rename_all = "camelCase"`）

### 为什么 Qwen 一次配齐而非 5 个独立 provider

`DASHSCOPE_API_KEY` 1 个 key 同时启用 5 个能力，**用户配置成本降低 5 倍**。ToB 客户特别敏感 —— 配置 5 次不同 key 是 onboarding 杀手。

### 为什么 Web Speech API 作为兜底

避免 capability 缺失导致整个 voice 链路崩溃。Web Speech API 在 Chrome / Edge / Safari 都可用。

## 替代方案（已拒绝）

### 拒绝方案 A：引入独立 Capability 类型 + capability catalog

```typescript
// ❌ 已拒绝
export interface Capability {
  id: string
  name: string
  providers: string[]
  configSchema: unknown
}
export const CAPABILITIES: Capability[] = [
  { id: 'llm', name: 'LLM', providers: [...] },
  { id: 'omni', name: 'Omni Realtime', providers: [...] },
  // ...
]
```

**拒绝理由**：违反 §10 单一机制（Capability 是 Provider 属性，不是独立机制）；JSON 序列化复杂；与现有 Provider 抽象重复。

### 拒绝方案 B：每 capability 一个独立 slice

```typescript
// ❌ 已拒绝
interface LlmSlice { provider: string }
interface TtsSlice { provider: string }
interface AsrSlice { provider: string }
// ... 5 个 slice
```

**拒绝理由**：违反 §10；5 个 slice 增加复杂度（5 个 reducer + 5 个 action）；UI 5 个独立设置页。

## 影响范围

### 直接影响

- `packages/shared-utils/src/providerCatalog.ts` —— 加 `ProviderCapability` 类型 + `Provider.capabilities` 字段
- `packages/web/src/store/providerSlice.ts` —— 加 `ProviderSelection` + `selectProviderFor()`
- `packages/web/src/services/voice/ttsProvider.ts` —— 按 capability 路由
- `packages/web/src/services/voice/asrProvider.ts` —— 按 capability 路由
- `packages/web/src/services/lipSync/embeddingProvider.ts` —— 新增（v1.2 RAG 准备）
- `packages/web/src/components/SettingsPanel/ProviderSettings/` —— 5 个 capability tab
- `docs/conventions/entity-naming-dictionary.md` §3.20 —— 加 `ProviderCapability` 说明

### 间接影响

- v1.0.24 A4 attemptState 引擎：用 `Provider` 抽象做 attempt 工具调用
- v1.0.25 B2 LiveAct 集成：omni capability 路由
- v1.2 RAG：embedding capability 路由（替换 `FakeEmbeddingProvider`）

## 测试

- `providerCatalog.test.ts`：每 provider `capabilities` 字段正确（10 个 provider × 5 capability = 50 个组合）
- `providerSlice.test.ts`：selection 5 维切换（10 个场景）
- `selectProviderFor.test.ts`：路由逻辑（含命中顺序回退）

## 风险

- **R1**：5 capability 路由回退逻辑可能循环依赖 —— 用单测覆盖所有 50 个组合
- **R2**：Volcengine Doubao 没有 LLM 直连增加复杂度 —— 文档明示，UI 上「LLM」tab 不列出 Doubao
- **R3**：Omni Realtime 在 AGENTS.md 历史是 banned 项，v1.0.23 起允许 —— AGENTS.md 同步加例外条款

## 引用

- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §1
- Feature 文档：[docs/features/2026-07-02-provider-4-capabilities.md](../features/2026-07-02-provider-4-capabilities.md)
- 关联规范：[docs/coding-standards.md §10 单一机制](../coding-standards.md)
- CyberVerse Provider 抽象参考：[CyberVerse infra/cyberverse_config.example.yaml](https://github.com/dsd2077/CyberVerse/blob/main/infra/cyberverse_config.example.yaml)
