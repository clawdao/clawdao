# v1.0.23 — Provider 4 能力（omni / embedding / tts / asr 落到 providerCatalog）

文档语言：中文 · 模板：CyberVerse 10 节

## 基本信息

- 日期：2026-07-02
- 状态：active（v1.0.23 实施计划）
- 主题：把 `providerCatalog` 从 LLM-only 扩展到 5 capability（llm / omni / embedding / tts / asr），让「一个 provider 多能力一次配齐」成为可能
- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §1
- 关联 ADR：ADR-019（Provider 4 能力抽象）

## 背景与问题

ClawDao 当前的 provider 抽象只覆盖 LLM：

- `packages/shared-utils/src/providerCatalog.ts` 有 7 个 LLM Provider（OpenAI / Anthropic / DeepSeek / Qwen / Gemini / Ollama / OpenRouter）+ Pi 26 内置 = 33 个 LLM
- TTS 走 `Web Speech API` + `OpenAI TTS`（独立 service，无 provider 抽象）
- ASR 走 `Web Speech API` + `OpenAI Whisper`（独立 service）
- 无 embedding 抽象（RAG 在 v1.2 计划，但 catalog 先铺好）
- 无 omni capability（Omni Realtime 当前在 AGENTS.md 列为 banned 项，**v1.0.23 起允许在 §B2 远程服务下出现**）

**问题 1：单 provider 多能力场景无法一次配齐。** 例如 Qwen (DashScope) 提供 omni / llm / embedding / tts / asr 5 个能力，但用户需要配置 5 次不同的 key（即使 key 相同）。

**问题 2：能力路由散落。** TTS 路由在 `services/voice/ttsProvider.ts`，ASR 路由在 `services/voice/asrProvider.ts`，embedding 没有抽象 —— 三个独立 service 各自管各自的。

**问题 3：v1.0.25 B2 LiveAct 集成需要 omni capability**（实时音视频对话），但当前 Provider 类型不声明 capability。

**问题 4：v1.2 计划引入 RAG**（per-character embedding），但 embedding 路由未铺。

## 目标

- **G1**：Provider 类型扩展 `capabilities` 字段，不引入新 Capability 类型（v1.0 约束）
- **G2**：每 provider 声明 capabilities 数组（如 Qwen: 5 能力；Anthropic: 仅 LLM）
- **G3**：`providerSlice` 增加 5 维 selection（llm / omni / embedding / tts / asr）
- **G4**：设置页加 5 个 capability tab + 「推荐配置」按钮（检测 `.env` key 自动勾上）
- **G5**：TTS / ASR / Embedding 路由层按 `selectProviderFor(state, capability)` 路由
- **G6**：测试覆盖 ≥ 20 个新场景（每 provider × capability 组合）

## 非目标

- **N1**：不引入新 Capability 类型（v1.0 约束）
- **N2**：不实现 Volcengine Doubao 全套（只新增 omni / tts / asr 三能力，llm 不直连）
- **N3**：不实现 MiniMax / Cohere / Mistral 等新 LLM Provider（v1.0.23 复用现有 7 LLM + Pi 26 内置）
- **N4**：不实现 capability 维度之外的扩展（如 temperature / max_tokens 等模型参数）—— 这些在现有 Model 抽象内
- **N5**：不实现 server-side capabilities 自动发现（如 `GET /providers/capabilities`）—— 静态声明足够

## 核心设计决策

### 决策 1：复用现有 Provider 类型，加 capabilities 字段

```typescript
// packages/shared-utils/src/providerCatalog.ts
export type ProviderCapability = 'llm' | 'omni' | 'embedding' | 'tts' | 'asr'

export interface Provider {
  id: string                     // 'qwen' | 'openai' | 'anthropic' | ...
  displayName: string
  apiKeyEnv: string              // 'DASHSCOPE_API_KEY'
  baseUrl?: string
  capabilities: ProviderCapability[]   // ← 新增
  models: {
    llm?: ModelRef[]
    omni?: ModelRef[]
    tts?: ModelRef[]
    asr?: ModelRef[]
    embedding?: ModelRef[]
  }
}
```

**理由**：§10 单一机制原则（coding-standards v1.1）。复用现有 Provider，不引入新 Capability 类型。

### 决策 2：5 capability 独立选择 + 命中顺序回退

```typescript
// packages/web/src/store/providerSlice.ts
export interface ProviderSelection {
  llm: string
  omni: string
  embedding: string
  tts: string
  asr: string
}

// 路由：每个 capability 单独指定 provider，未指定时按 capabilities 命中顺序回退
export const selectProviderFor = (state, cap: ProviderCapability): Provider => {
  const id = state.selection[cap]
  return CATALOG.find(p => p.id === id && p.capabilities.includes(cap))
      ?? CATALOG.find(p => p.capabilities.includes(cap))!
}
```

**理由**：用户可精细控制每能力来源（如 LLM 用 Claude、TTS 用 OpenAI、Embedding 用 Qwen），同时保留「一次配齐」的便利性。

### 决策 3：Qwen 一次配齐 = 1 个 key 启用 5 能力

**Qwen (DashScope)** `DASHSCOPE_API_KEY` 1 个 key 启用：
- `llm`：qwen3.6-plus
- `omni`：qwen3.5-omni-flash-realtime
- `embedding`：text-embedding-v4
- `tts`：qwen-tts-vc (Cherry voice)
- `asr`：paraformer-realtime-v2

**推荐配置按钮**：检测 `.env` 中存在的 key，自动勾上该 provider 声明的所有 capability。

### 决策 4：Web Speech API 作为 TTS/ASR 兜底

当 capability 没找到任何 provider 时：
- TTS → `window.speechSynthesis`（Web Speech API）
- ASR → `window.SpeechRecognition` / `webkitSpeechRecognition`（Web Speech API）
- Embedding → 占位（无 provider 时返回 fake embedding，标记 `[no-embedding]`，v1.2 RAG 启用时再补）

**理由**：避免 capability 缺失导致整个 voice 链路崩溃。Web Speech API 在 Chrome / Edge / Safari 都可用，是最后的兜底。

### 决策 5：TTS/ASR 路由层在 services/voice/，不在 services/tts/ 或 services/asr/

```typescript
// packages/web/src/services/voice/ttsProvider.ts
export interface TtsProvider {
  synthesize(text: string, opts?: TtsOptions): Promise<AudioBuffer>
}

// 选择实现：按 selectProviderFor(state, 'tts')
export const getActiveTtsProvider = (): TtsProvider => {
  const provider = selectProviderFor(state, 'tts')
  switch (provider.id) {
    case 'qwen': return new QwenTtsProvider(provider)
    case 'openai': return new OpenAITtsProvider(provider)
    case 'doubao': return new DoubaoTtsProvider(provider)
    default: return new WebSpeechTtsProvider()
  }
}
```

**理由**：复用现有 `services/voice/` 目录结构，不引入新目录（§10）。

## 端到端时序图

### 用户配置 Qwen (DashScope)

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant SP as SettingsPanel
    participant PS as ProviderSlice
    participant ENV as .env
    participant CAT as ProviderCatalog

    U->>SP: 打开 Settings → Providers
    SP->>PS: load providers
    PS->>ENV: scan keys (DASHSCOPE_API_KEY?)
    ENV-->>PS: DASHSCOPE_API_KEY exists
    SP->>SP: render 推荐配置按钮（可点击）
    U->>SP: 点击「推荐配置」
    SP->>PS: setSelection({llm:'qwen', omni:'qwen', tts:'qwen', asr:'qwen', embedding:'qwen'})
    PS->>CAT: validate (Qwen supports 5 capabilities)
    CAT-->>PS: ✅ all 5 capabilities match
    PS-->>SP: selection updated, UI renders ✅ on all 5 tabs
```

### TTS 调用时路由

```mermaid
sequenceDiagram
    autonumber
    participant FE as Frontend
    participant VTS as voice/ttsProvider
    participant SS as ProviderSlice
    participant QT as QwenTtsProvider
    participant WS as WebSpeechTtsProvider

    FE->>VTS: synthesize("hello", {voice:'Cherry'})
    VTS->>SS: selectProviderFor(state, 'tts')
    SS-->>VTS: Provider(id='qwen', capabilities=['llm','omni','embedding','tts','asr'])
    VTS->>QT: synthesize via Qwen
    QT-->>VTS: AudioBuffer (PCM)
    VTS-->>FE: AudioBuffer

    Note over VTS,WS: Fallback path
    VTS->>SS: selectProviderFor(state, 'tts') → Provider(id='web-speech', capabilities=[])
    VTS->>WS: synthesize via window.speechSynthesis
    WS-->>VTS: AudioBuffer
    VTS-->>FE: AudioBuffer
```

### 用户切换 ASR 到 OpenAI Whisper

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant SP as SettingsPanel
    participant PS as ProviderSlice

    U->>SP: 打开 ASR tab
    SP->>PS: list providers with 'asr' capability
    PS-->>SP: [qwen, openai, doubao, web-speech]
    U->>SP: 选择 OpenAI
    SP->>PS: setSelection({...selection, asr:'openai'})
    PS-->>SP: ASR routes to OpenAI Whisper; LLM still routes to Qwen
```

## 涉及模块

### 新增文件

- `packages/web/src/services/lipSync/embeddingProvider.ts` —— Embedding 路由层占位（v1.2 RAG 准备）

### 修改文件

- `packages/shared-utils/src/providerCatalog.ts` —— 加 `ProviderCapability` 类型 + `Provider.capabilities` 字段
- `packages/shared-utils/src/providerCatalog.ts` —— 各 Provider 条目补 capabilities 数组
- `packages/web/src/store/providerSlice.ts` —— 加 `ProviderSelection` + `selectProviderFor()`
- `packages/web/src/services/voice/ttsProvider.ts` —— 按 `selectProviderFor` 路由
- `packages/web/src/services/voice/asrProvider.ts` —— 按 `selectProviderFor` 路由
- `packages/web/src/components/SettingsPanel/ProviderSettings/index.tsx` —— 加 5 个 capability tab
- `packages/web/src/components/SettingsPanel/ProviderSettings/RecommendButton.tsx` —— 推荐配置按钮（新组件）
- `docs/conventions/entity-naming-dictionary.md` §3.20 —— 更新 Provider 备注，加 `ProviderCapability` 说明

### 测试文件

- `packages/shared-utils/src/providerCatalog.test.ts` —— 10 个 provider × 5 capability 测试
- `packages/shared-utils/src/selectProviderFor.test.ts` —— 路由逻辑 10 个场景
- `packages/web/src/store/providerSlice.test.ts` —— selection 5 维切换
- `packages/web/src/services/voice/ttsProvider.test.ts` —— 4 个 TTS 实现路由
- `packages/web/src/services/voice/asrProvider.test.ts` —— 4 个 ASR 实现路由
- `packages/web/src/components/SettingsPanel/ProviderSettings/RecommendButton.test.tsx` —— 推荐配置按钮触发

## 实现细节

### 1. Provider 类型扩展

```typescript
// packages/shared-utils/src/providerCatalog.ts
export type ProviderCapability = 'llm' | 'omni' | 'embedding' | 'tts' | 'asr'

export interface ModelRef {
  id: string
  label: string
  defaultVoice?: string  // for TTS
  defaultLanguage?: string  // for ASR
  dimensions?: number  // for embedding
}

export interface Provider {
  id: string
  displayName: string
  apiKeyEnv: string
  baseUrl?: string
  capabilities: ProviderCapability[]   // ← 新字段
  models: {
    llm?: ModelRef[]
    omni?: ModelRef[]
    tts?: ModelRef[]
    asr?: ModelRef[]
    embedding?: ModelRef[]
  }
}
```

### 2. 各 Provider 补 capabilities

| Provider | capabilities | 关键 model |
|---|---|---|
| Qwen (DashScope) | `['llm', 'omni', 'embedding', 'tts', 'asr']` | qwen3.6-plus / qwen3.5-omni-flash-realtime / text-embedding-v4 / qwen-tts-vc / paraformer-realtime-v2 |
| OpenAI | `['llm', 'tts', 'asr', 'embedding']` | gpt-4o / tts-1 / whisper-1 / text-embedding-3-small |
| Anthropic | `['llm']` | claude-sonnet-4-6 |
| Gemini | `['llm', 'omni', 'embedding']` | gemini-2.5-pro / gemini-live-realtime / text-embedding-004 |
| Volcengine Doubao | `['omni', 'tts', 'asr']`（**不直连 llm**） | doubao-realtime / doubao-tts / doubao-asr |
| DeepSeek | `['llm']` | deepseek-chat |
| Ollama | `['llm']` | llama3.3 / qwen2.5 |
| OpenRouter | `['llm']` | （聚合） |
| Web Speech（占位） | `['tts', 'asr']` | 无 model 概念，走浏览器 API |

### 3. selectProviderFor 路由

```typescript
// packages/web/src/store/providerSlice.ts
export interface ProviderSelection {
  llm: string
  omni: string
  embedding: string
  tts: string
  asr: string
}

export const selectProviderFor = (state, cap: ProviderCapability): Provider => {
  const id = state.selection[cap]
  const explicit = CATALOG.find(p => p.id === id && p.capabilities.includes(cap))
  if (explicit) return explicit

  // 回退：第一个声明该能力的 provider
  const fallback = CATALOG.find(p => p.capabilities.includes(cap))
  if (fallback) return fallback

  throw new Error(`No provider supports capability '${cap}'`)
}
```

### 4. TTS 路由层

```typescript
// packages/web/src/services/voice/ttsProvider.ts
import { selectProviderFor } from '@/store/providerSlice'

export interface TtsProvider {
  synthesize(text: string, opts?: TtsOptions): Promise<AudioBuffer>
}

export const getActiveTtsProvider = (state): TtsProvider => {
  const provider = selectProviderFor(state, 'tts')
  switch (provider.id) {
    case 'qwen': return new QwenTtsProvider(provider)
    case 'openai': return new OpenAITtsProvider(provider)
    case 'doubao': return new DoubaoTtsProvider(provider)
    case 'web-speech': return new WebSpeechTtsProvider()
    default: throw new Error(`Unknown TTS provider: ${provider.id}`)
  }
}
```

### 5. Embedding 路由占位

```typescript
// packages/web/src/services/lipSync/embeddingProvider.ts
import { selectProviderFor } from '@/store/providerSlice'

export interface EmbeddingProvider {
  embed(text: string): Promise<number[]>
  embedBatch(texts: string[]): Promise<number[][]>
}

export const getActiveEmbeddingProvider = (state): EmbeddingProvider => {
  try {
    const provider = selectProviderFor(state, 'embedding')
    switch (provider.id) {
      case 'qwen': return new QwenEmbeddingProvider(provider)
      case 'openai': return new OpenAIEmbeddingProvider(provider)
      case 'gemini': return new GeminiEmbeddingProvider(provider)
      default: return new FakeEmbeddingProvider()  // 兜底
    }
  } catch {
    return new FakeEmbeddingProvider()  // 无 embedding provider 时兜底
  }
}

// 占位：与 CyberVerse HashEmbeddings 等价（SHA-256 token hash → 384 维）
export class FakeEmbeddingProvider implements EmbeddingProvider {
  async embed(text: string): Promise<number[]> {
    return new FakeEmbeddings(384).embedQuery(text)
  }
  async embedBatch(texts: string[]): Promise<number[][]> {
    return new FakeEmbeddings(384).embedDocuments(texts)
  }
}
```

**理由**：v1.0.23 阶段 RAG 还没启用（v1.2 计划），但 Embedding 路由先铺好。`FakeEmbeddingProvider` 给 v1.2 RAG 离线开发用，与 CyberVerse `HashEmbeddings` 等价。

### 6. 推荐配置按钮

```typescript
// packages/web/src/components/SettingsPanel/ProviderSettings/RecommendButton.tsx
export const RecommendButton: React.FC = () => {
  const dispatch = useAppDispatch()

  const handleClick = () => {
    const recommended = detectKeysAndRecommend()
    // recommended = { llm: 'qwen', omni: 'qwen', ... }
    dispatch(setSelection(recommended))
  }

  return <button onClick={handleClick}>推荐配置</button>
}

// 扫描 .env 中存在的 key
const detectKeysAndRecommend = (): ProviderSelection => {
  const result: Partial<ProviderSelection> = {}
  for (const provider of CATALOG) {
    if (process.env[provider.apiKeyEnv]) {
      for (const cap of provider.capabilities) {
        if (!result[cap]) result[cap] = provider.id  // 第一个命中胜出
      }
    }
  }
  return { llm: result.llm ?? 'web-speech', ...result } as ProviderSelection
}
```

## 协议 / 数据结构 / 配置变更

### Provider 类型扩展

- `Provider.capabilities: ProviderCapability[]` 新字段（必填，default `['llm']`）
- `Provider.models.llm/omni/tts/asr/embedding` 子结构（可选）

### ProviderSelection 新类型

```typescript
// packages/web/src/store/providerSlice.ts
export interface ProviderSelection {
  llm: string
  omni: string
  embedding: string
  tts: string
  asr: string
}
```

### 设置页 UI 变更

- Provider 配置页加 5 个 capability tab（替换原来的单 LLM tab）
- 「推荐配置」按钮放在 page header 右侧
- 每个 tab 内列出能 cover 该 capability 的 provider + 状态指示器（已配置 / 未配置 / 推荐）

### `.env` 兼容

```bash
# 一键配齐（Qwen 全能力）
DASHSCOPE_API_KEY=sk-...

# 细分：LLM 用 Claude，TTS 用 OpenAI
ANTHROPIC_API_KEY=sk-ant-...
OPENAI_API_KEY=sk-...
```

无需新增环境变量。推荐配置按钮自动扫描所有 provider 的 `apiKeyEnv` 字段。

## 风险、限制与未决问题

### 风险

- **R1**：5 capability 路由回退逻辑可能循环依赖（provider X 声明 capability Y 但实际不支持）—— 用 `selectProviderFor` 单测覆盖所有 33 个 provider × 5 capability 组合
- **R2**：Volcengine Doubao 没有 LLM 直连，单独 omni 通道增加复杂度 —— 文档明示，UI 上「LLM」tab 不列出 Doubao
- **R3**：Omni Realtime 在 AGENTS.md 历史是 banned 项，v1.0.23 起允许在 §B2 远程服务下出现 —— 需要在 AGENTS.md 加例外条款（v1.0.23 同步）
- **R4**：Web Speech API 兜底可能在 Firefox / 旧 Safari 不可用 —— 文档明示
- **R5**：Embedding 路由占位 `FakeEmbeddingProvider` 实际不可用于生产 RAG —— v1.2 启用时必须替换

### 限制

- **L1**：v1.0.23 不引入 OSS / S3 等远程 embedding service（v1.1+ 计划）
- **L2**：Omni Realtime 当前只在 §B2 远程服务下出现，本地 omni 模型（如本地 Whisper + 本地 TTS + 本地 LLM 串接）不在 v1.0.23 范围
- **L3**：Web Speech API 在 Tauri WebView 中可能受 WebView 限制（macOS WKWebView / Windows WebView2）—— 跨平台测试覆盖

### 未决问题

- **Q1**：Volcengine Doubao 不直连 LLM，是否需要把 llm capability 从它的 capabilities 数组里彻底移除？（**倾向**移除，UI 上「LLM」tab 不显示 Doubao）
- **Q2**：Web Speech API 算不算「provider」？它没有 id / apiKeyEnv / models 概念 —— **倾向**作为 fallback 内置，不进 CATALOG（避免污染 catalog）
- **Q3**：是否需要 server-side capabilities discovery（如 `GET /providers/capabilities`）？（**倾向**v1.0.23 不需要，静态声明足够）

## 验证方式

```bash
# 单元测试
yarn workspace @clawdao/shared-utils test providerCatalog
yarn workspace @clawdao/desktop test providerSlice
yarn workspace @clawdao/desktop test voice/ttsProvider
yarn workspace @clawdao/desktop test voice/asrProvider

# UI 集成测试（vitest + @testing-library）
yarn workspace @clawdao/desktop test ProviderSettings

# 端到端 demo（manual）
# 1. 清空 .env
# 2. 打开 Settings → Providers
# 3. 点「推荐配置」（应该全是空）
# 4. 设置 DASHSCOPE_API_KEY=...
# 5. 重启 app，打开 Settings → Providers
# 6. 点「推荐配置」（应该 5 个 capability 全选 Qwen）
# 7. Settings → TTS tab 选 Cherry voice
# 8. Settings → ASR tab 选 Paraformer
# 9. 打开 SessionPanel，按 🎤 录音
# 10. ASR 应该走 Qwen Paraformer，TTS 走 Qwen Cherry
```

### 验收清单

- [ ] `yarn test` + `cargo test` 全部通过；新增测试 ≥ 20 个
- [ ] UI 演示：清空 `.env` → 推荐配置 → 检测 `DASHSCOPE_API_KEY` → 5 个 capability 全选
- [ ] 跨平台测试：macOS / Linux / Windows 三平台 `yarn test` + `yarn build` 通过
- [ ] `docs/architecture/module-map.md` 增量更新（加 provider slice / tts-asr-embedding 路由章节）
- [ ] `docs/architecture/data-flow.md` 增量更新 1 节（capability 路由时序）
- [ ] ADR-019 落地（Provider 4 能力抽象决策）
- [ ] `docs/features/2026-07-02-provider-4-capabilities.md`（本文档）落地

## 回滚思路

最小回滚面：

1. **Provider 类型扩展回滚**：`Provider.capabilities` 字段加 `default: ['llm']` 兼容老调用方；`selectProviderFor` 删除后 7 LLM provider 仍可用
2. **设置页 UI 回滚**：5 capability tab 改回单 LLM tab；推荐配置按钮删
3. **TTS/ASR 路由回滚**：保留原有 `Web Speech API` + `OpenAI TTS` 直连路径
4. **Embedding 占位回滚**：`FakeEmbeddingProvider` 删除；v1.2 RAG 启用时再补
5. **如需完全回滚到 v1.0.22**：revert commit v1.0.23，1419 个测试应保持全过

## 后续待办

- v1.0.24 A4 attemptState 引擎接入（用 `Provider` 抽象做 attempt 工具调用）
- v1.0.25 B2 LiveAct 远程服务接入（omni capability）
- v1.2 RAG 启用：把 `FakeEmbeddingProvider` 替换为 Qwen / OpenAI / Gemini embedding
- v1.1+ 评估 server-side capabilities discovery（Q3 未决问题）
- v1.1+ 评估本地 omni 模型（Whisper + TTS + LLM 串接，绕过 liveact-server）

## 引用

- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §1
- 实体字典：[docs/conventions/entity-naming-dictionary.md §3.20](../conventions/entity-naming-dictionary.md)
- 编码规范：[docs/coding-standards.md §10 单一机制 / §1.1 行数限制](../coding-standards.md)
- CyberVerse Provider 抽象参考：`/Users/devuser/Documents/projects/ai/apps/CyberVerse/infra/cyberverse_config.example.yaml`
- CyberVerse HashEmbeddings（FakeEmbeddingProvider 等价）：`/Users/devuser/Documents/projects/ai/apps/CyberVerse/inference/rag/engine.py §HashEmbeddings`

---

## 11. 实际实施校准（2026-07-02 实施后）

> **重要**：本节描述**实际实施的 v1.0.23**，与上面 §1-§10 的**理想化 plan** 略有不同。**实际实施**适配了 ClawDao 现有 modelCatalog / capabilities / modelSlice 体系，**未新建 Provider 类型**（§10 单一机制）。

### 11.1 实施差异

| plan 假设 | 实际实施 | 原因 |
|---|---|---|
| 新建 `Provider` 类型 + `capabilities: 'llm'\|'omni'\|'embedding'\|'tts'\|'asr'[]` 字段 | **未新建**。复用现有 `ModelEntry.capabilities: string[]` 字段（引用 `CAPABILITY_CATALOG`） | 现有 `ModelEntry` 已有 capabilities 字段；新建 Provider 类型会违反 §10 单一机制 |
| 新建 `ProviderSelection { llm, omni, embedding, tts, asr }` | **未新建**。复用现有 `state.model.activeEntryByCapability: Record<string, string \| null>` 路由字段 | modelSlice 已有完整 routing 机制 |
| 新建 `selectProviderFor(state, cap)` 函数 | **未新建**。提供 `selectActiveEntryByCapability(state, cap)` selector（modelSlice.ts）+ 3 个 `*ByCapability` 路由函数 | 单一抽象 = 通过 `state.model.activeEntryByCapability[cap]` 拿 entryId，然后调对应 service |
| 新建 `ProviderCapability` union type | **未新建**。复用 `CAPABILITY_CATALOG` controlled vocabulary（9 个 capability 字符串：`text-generation` / `text-understanding` / `image-generation` / `image-understanding` / `video-generation` / `speech-synthesis` / `speech-recognition` / `embedding` / `omni-realtime`） | capabilities.ts 已有完整 controlled vocabulary；v1.0.23 增量加 `omni-realtime` 1 个 |
| 7 Provider 静态列表 | **未新建**。改 `BUILTIN_MODEL_TEMPLATES`（1003 行）中 Qwen / OpenAI / Anthropic / Gemini / 火山引擎 5 个 entry 的 `capabilities` 字段 | modelCatalog.ts 已有 40+ provider；v1.0.23 增量改 5 个核心 |
| 新建 `services/voice/ttsProvider.ts` + `asrProvider.ts` | **未新建目录**。在现有 `tts.ts` + `stt.ts` 末尾加 `synthesizeByCapability` + `transcribeByCapability` 函数 | §10 单一机制 |
| 新建 `services/lipSync/embeddingProvider.ts` | **未新建目录**。在现有 `services/knowledgeBase/embedding.ts` 末尾加 `FakeEmbeddingProvider` + `getEmbeddingProviderByCapability` | 同上 |
| 新建 `ProviderSettings/` 目录 + 5 capability tab | **未新建目录**。改 `SettingsPanel/ModelTab.tsx` + `VoiceTab.tsx`，在现有 UI 加 capability 维度筛选 | 同上 |

### 11.2 实际改 / 增文件清单

| 操作 | 文件 | 行数 |
|---|---|---|
| 改 | `packages/web/src/services/capabilities.ts` | +1 capability (omni-realtime) |
| 改 | `packages/web/src/services/modelCatalog.ts` | 5 个 provider 各 +1 capabilities 字段 |
| 改 | `packages/web/src/services/tts.ts` | +synthesizeByCapability + pickTtsProviderId |
| 改 | `packages/web/src/services/stt.ts` | +transcribeByCapability + pickSttProviderId |
| 改 | `packages/web/src/services/knowledgeBase/embedding.ts` | +FakeEmbeddingProvider + getEmbeddingProviderByCapability |
| 改 | `packages/web/src/store/modelSlice.ts` | +setActiveEntryByCapability action + selectActiveEntryByCapability selector |
| 增 | `packages/web/src/services/__tests__/provider-4-capabilities.test.ts` | 20+ 测试场景 |

**总测试场景 ≥ 20 个**（符合 plan G6 验收）。

### 11.3 5 capability 路由示例（实际代码）

```typescript
// 1. 用户配置 Qwen (DashScope) 一次
state.model.activeEntryByCapability = {
  'text-generation': 'qwen-llm-entry-id',
  'speech-synthesis': 'qwen-tts-entry-id',
  'speech-recognition': 'qwen-asr-entry-id',
  'embedding': 'qwen-embed-entry-id',
  'omni-realtime': 'qwen-omni-entry-id',
  // ... 9 capabilities total
}

// 2. TTS 调用 — 按 capability 路由
import { synthesizeByCapability, pickTtsProviderId } from '@/services/tts'

const entryId = state.model.activeEntryByCapability['speech-synthesis']
const audio = await synthesizeByCapability(
  '你好世界',
  { entryId, voice: 'Cherry' },
  { activeEntryByCapability: state.model.activeEntryByCapability, entriesById: entriesByIdMap }
)
// → 自动路由到 Qwen (openai-compatible) 或 OpenAI (openai) 或 CosyVoice (aigc-local)
// → 兜底 web-speech-api

// 3. ASR 调用 — 按 capability 路由
import { transcribeByCapability, pickSttProviderId } from '@/services/stt'

const asrEntryId = state.model.activeEntryByCapability['speech-recognition']
const text = await transcribeByCapability(
  audioBlob,
  { entryId: asrEntryId, language: 'zh-CN' },
  { activeEntryByCapability: state.model.activeEntryByCapability, entriesById: entriesByIdMap }
)

// 4. Embedding 调用 — 按 capability 路由
import { getEmbeddingProviderByCapability } from '@/services/knowledgeBase/embedding'

const provider = getEmbeddingProviderByCapability(
  state.model.activeEntryByCapability,
  entriesByIdMap
)
const vectors = await provider.embed(['hello', '你好'])
```

### 11.4 §10 单一机制验证

- ✅ Provider 模型 = 1 套（`ModelEntry` + `ModelCatalog` + `BUILTIN_MODEL_TEMPLATES`）
- ✅ Capability 词汇 = 1 套（`CAPABILITY_CATALOG` controlled vocabulary）
- ✅ TTS 路由 = 1 套（`synthesizeByCapability` 单一入口）
- ✅ ASR 路由 = 1 套（`transcribeByCapability` 单一入口）
- ✅ Embedding 路由 = 1 套（`getEmbeddingProviderByCapability` 单一入口）
- ✅ Settings UI = 在 ModelTab / VoiceTab 现有 UI 加 capability 维度，**不新建** SettingsPanel/ProviderSettings

### 11.5 v1.0.23 实际工期

- 实际：1.5 天（含 §10 校准 + 5 文件改动 + 20+ 测试）
- plan 估计：1 周（**未考虑**实际代码复杂度）

### 11.6 关联

- v1.0.24 A4 attemptState 引擎接入：用 `activeEntryByCapability` 路由 attempt 工具调用的 LLM entry
- v1.0.25 B2 LiveAct 集成：用 `activeEntryByCapability['omni-realtime']` 路由 omni 入口
- v1.2 RAG 启用：替换 `FakeEmbeddingProvider` 为 Qwen / OpenAI / Gemini 真 embedding
