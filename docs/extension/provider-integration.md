---
title: "ClawDao Provider 集成指南"
type: extension
status: drafting (v1.0.9 阶段 B)
date: 2026-06-24
last_updated: 2026-06-24
phase: v1.0.9
parent: docs/plans/v1/03-doc-baseline.md
related: docs/architecture/ground-truth.md
---

# ClawDao Provider 集成指南

> **目标读者**：希望让 ClawDao 接入新 LLM Provider 的开发者。
> **前置**：了解 LLM API（OpenAI 兼容协议优先）。

---

## 1. 概述

**Provider** 是 ClawDao 的 LLM 后端抽象。每个 Provider 对应一个 LLM API（OpenAI / Anthropic / 自托管 vLLM 等）。

**当前 Provider 体系**（v1.0）：

- **7 个自研 Provider**：OpenAI / Anthropic / DeepSeek / Qwen / Gemini / Ollama / OpenRouter
- **26 个 Pi 内置 Provider**：通过 Pi HTTP Gateway（agent-server）暴露

**与 Model 的关系**：

- Provider = LLM API 后端（OpenAI、Anthropic...）
- Model = 该 Provider 下的具体模型（gpt-4、claude-3-opus...）

**用户视角**：

1. 在 SettingsPanel → ModelTab → Provider Tab 添加 Provider
2. 填 API Key + Base URL + 默认 Model
3. 在 SessionPanel 选这个 Provider 的某个 Model 对话

---

## 2. 添加一个新 Provider

### 2.1 方式一：复用 OpenAI 兼容协议

最简单。如果你的服务兼容 OpenAI Chat Completions 协议（如 vLLM、Ollama、LM Studio），只需要：

1. 打开 SettingsPanel → ModelTab → CustomProviderTab
2. 填：
   - Provider ID: `vllm-local`
   - Display Name: `vLLM (Local)`
   - API Base URL: `http://127.0.0.1:8000/v1`
   - API Key: `EMPTY`（如不需要）
   - 默认 Model: `meta-llama/Llama-3-70b`

无需写代码。

### 2.2 方式二：自定义 Provider

如果协议不兼容 OpenAI，需要写代码。

**步骤 1**：在 `packages/web/src/services/llm/` 创建新 Provider：

```typescript
// llm/anthropicProvider.ts
import { invoke } from '@tauri-apps/api/core'
import type { ProviderDefinition } from './types'

export const anthropicProvider: ProviderDefinition = {
  id: 'anthropic',
  displayName: 'Anthropic Claude',
  apiBase: 'https://api.anthropic.com/v1',
  authHeader: 'x-api-key',
  defaultModel: 'claude-3-5-sonnet-20241022',
  models: [
    { id: 'claude-3-5-sonnet-20241022', displayName: 'Claude 3.5 Sonnet' },
    { id: 'claude-3-opus-20240229', displayName: 'Claude 3 Opus' },
  ],

  async chat(messages, options) {
    const res = await fetch(`${this.apiBase}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': await this.getApiKey(),
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: options.model || this.defaultModel,
        messages: messages.map(toAnthropicFormat),
        max_tokens: options.maxTokens || 4096,
      }),
    })
    return parseAnthropicResponse(res)
  },
}
```

**步骤 2**：注册到 `packages/web/src/services/llm/registry.ts`：

```typescript
import { anthropicProvider } from './anthropicProvider'

export const providers: ProviderDefinition[] = [
  // ... 已有 providers
  anthropicProvider,
]
```

**步骤 3**：在 SettingsPanel → ModelTab 暴露：

```tsx
// CustomProviderTab.tsx
{providers.map((p) => (
  <SelectItem key={p.id} value={p.id}>
    {p.displayName}
  </SelectItem>
))}
```

### 2.3 方式三：复用 Pi 内置 Provider

如果你的服务已经在 Pi runtime 支持，**无需写 TypeScript**。Pi runtime 通过 `agent-server` 暴露 26 个内置 Provider：

- 启动 `agent-server` → 访问 `http://127.0.0.1:18790/api/auth/list` 看可用 Provider
- 在 SettingsPanel 选 Pi Provider 即可

详见 `agent-server` 文档。

---

## 3. Provider 注入机制（v1.0.7 统一）

v1.0.7 后，所有 Adapter 共享 `modelRegistry` Redux slice，不再各自实现 Provider 注入。

**统一流程**：

```
用户在 SettingsPanel 配置 Provider (apiKey + baseUrl + defaultModel)
  ↓
modelRegistry.setApiKey({ providerId, apiKey, baseUrl, model })
  ↓ 持久化到 ~/.clawdao/auth.json (通过 agent-server)
  ↓
所有 Adapter 通过 getProviderConfig(providerId) 拿配置
  ↓
Adapter 调 LLM API 时用这套配置
```

**之前 vs 现在**：

| 之前 | 现在 |
|---|---|
| Pi：内存 set | Redux slice + agent-server 持久化 |
| OpenClaw：写文件 `~/.clawdao/.../config.json` | Redux slice + agent-server 持久化 |
| OpenCode：不写 | Redux slice + agent-server 持久化 |

**位置**：

- `packages/web/src/store/slices/modelSlice.ts`
- `packages/web/src/services/modelRegistry.ts`
- `packages/web/src/services/llm/`

---

## 4. 案例

### 4.1 加一个自托管 vLLM

```bash
# 1. 启动 vLLM
vllm serve meta-llama/Llama-3-70b --port 8000
```

在 SettingsPanel：
- Provider ID: `vllm`
- API Base: `http://127.0.0.1:8000/v1`
- API Key: `EMPTY`
- Default Model: `meta-llama/Llama-3-70b`

**2 分钟搞定。**

### 4.2 加一个 Anthropic 兼容服务（如 Minimax）

走"方式二：自定义 Provider"。需要写 ~50 行 TS。

### 4.3 加一个本地 Ollama

Ollama 兼容 OpenAI 协议。Provider 设置：

- API Base: `http://127.0.0.1:11434/v1`
- API Key: `ollama`（Ollama 忽略）
- Default Model: `llama3`

---

## 5. 调试

### 5.1 API Key 验证

```typescript
// 在 SettingsPanel 填完点"测试连接"
const ok = await provider.testConnection()
if (!ok) {
  console.error('Provider test failed:', provider.lastError)
}
```

### 5.2 列出可用 Provider

```typescript
const providers = await invoke('list_providers')
console.log('Available providers:', providers)
```

### 5.3 查看 agent-server 状态

```bash
curl http://127.0.0.1:18790/api/auth/list
```

### 5.4 常见错误

| 错误 | 原因 | 解决 |
|---|---|---|
| `401 Unauthorized` | API Key 错或缺失 | 检查 SettingsPanel 配置 |
| `404 Not Found` | baseUrl 错或模型不存在 | 检查 baseUrl + model id |
| `CORS error` | 自托管服务没开 CORS | 服务端加 `Access-Control-Allow-Origin: *` |
| `Connection refused` | 服务没启动 | 启动 vLLM / Ollama |

---

## 6. 资源

- Provider 抽象：`packages/web/src/services/llm/types.ts`
- Provider 注册表：`packages/web/src/services/llm/registry.ts`
- Model 目录：`packages/web/src/services/modelCatalog.ts`
- ModelSlice：`packages/web/src/store/slices/modelSlice.ts`
- 自定义 Provider UI：`packages/web/src/components/SettingsPanel/ModelTab/CustomProviderTab.tsx`
- Pi Gateway：`packages/clawdao/`

---

> **v1.0.9 阶段 B 产出。** 与 `docs/extension/{agent-sdk,skills,embedded-services}.md` 共同构成扩展文档。
