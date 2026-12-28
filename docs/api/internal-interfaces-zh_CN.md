# ClawDao 内部服务接口

> **源码根目录：** [`packages/web/src/services/`](../../packages/web/src/services/) 和 [`packages/web/src/stage/services/`](../../packages/web/src/stage/services/)
> **格式：** 类型定义采用 OpenAPI 3.0.3 风格，运行时方法附路径
> **生成自：** `git grep -n "^export"` 扫描服务树

这是适配器、React 组件、Tauri 命令、定时任务桥和 Bun 侧进程共同调用的进程内 TypeScript API。每个条目都是 **某单一模块导出的可调用符号**；模块实例（如 `memoryManager`、`taskStore`）列在各自的“类实例”标题下。

约定：
- 所有 `Promise<T>` 在遇到不可恢复的 I/O / 数据库错误时 reject；可恢复错误以结果对象（`{ success, error, data? }`）编码。
- 长时间运行的操作通过 `task` 表上报进度（参见 [§ 任务](#1-任务)）。
- 持久化在渲染端背后是 [`store.ts`](../../packages/web/src/services/store.ts)，在原生端背后是 Tauri SQLite（`src-tauri/src/`）。

---

## 1. 任务

两套并行的任务抽象：轻量的 `TaskStore`（渲染端，localStorage 存储）和 `LocalAiTask`（Tauri 数据库存储，异步 AI 工作）。

### `packages/web/src/services/tasks/store.ts` —— `taskStore`

| 操作 | 签名 | 描述 |
|---|---|---|
| `taskStore.init()` | `() => Promise<void>` | 从 `localStore` 加载任务（幂等）。 |
| `taskStore.addTask(task)` | `(Omit<Task, 'id'\|'createdAt'\|'updatedAt'>) => Promise<Task>` | 创建任务。自动分配 `task-<ts>-<rand>` id。 |
| `taskStore.getAllTasks()` | `() => Task[]` | 内存中所有任务的快照。 |
| `taskStore.getTasksByStatus(status)` | `(TaskStatus) => Task[]` | 过滤辅助函数。 |
| `taskStore.updateTask(id, updates)` | `(string, Partial<Task>) => Promise<Task \| undefined>` | 更新字段并刷新 `updatedAt`。 |
| `taskStore.deleteTask(id)` | `(string) => Promise<boolean>` | 删除成功返回 true。 |
| `taskStore.completeTask(id)` | `(string) => Promise<Task \| undefined>` | 便捷方法：置 `status: 'completed'`。 |
| `taskStore.getTaskById(id)` | `(string) => Task \| undefined` | 线性扫描。 |

```yaml
Task:
  type: object
  required: [id, title, status, priority, createdAt, updatedAt]
  properties:
    id: { type: string, example: "task-1718375100000-abc123def" }
    title: { type: string }
    description: { type: string }
    status: { type: string, enum: [pending, in_progress, completed] }
    priority: { type: string, enum: [low, medium, high] }
    assigneeId: { type: string, nullable: true }
    dueDate: { type: string, format: date-time, nullable: true }
    createdAt: { type: string, format: date-time }
    updatedAt: { type: string, format: date-time }
```

### `packages/web/src/services/task.ts` —— 异步 AI 任务队列（Tauri）

```yaml
TaskBizType:
  type: string
  enum: [realAvatarTrain, realAvatarSynthesis, soundTts, soundClone, videoGen, asr, autoEdit, publish]
TaskStatus:
  type: string
  enum: [pending, running, success, fail, cancelled]
LocalAiTask:
  type: object
  required: [id, bizType, modelKey, status, param, progress]
  properties:
    id: { type: string }
    bizType: { $ref: "#/TaskBizType" }
    modelKey: { type: string }
    status: { $ref: "#/TaskStatus" }
    param: { type: object, additionalProperties: true }
    result: { type: object, additionalProperties: true }
    progress: { type: integer, minimum: 0, maximum: 100 }
    statusMsg: { type: string }
    startTime: { type: string, format: date-time }
    endTime: { type: string, format: date-time }
TaskFilter:
  type: object
  properties:
    modelKey: { type: string }
    status: { $ref: "#/TaskStatus" }
```

| 操作 | 签名 | 源码 |
|---|---|---|
| `submitTask(task)` | `(LocalAiTask) => Promise<string>` | [task.ts:101](../../packages/web/src/services/task.ts#L101) |
| `cancelTask(id)` | `(string) => Promise<void>` | [task.ts:108](../../packages/web/src/services/task.ts#L108) |
| `getTask(id)` | `(string) => Promise<LocalAiTask \| null>` | [task.ts:115](../../packages/web/src/services/task.ts#L115) |
| `listTasks(filter?)` | `(TaskFilter?) => Promise<LocalAiTask[]>` | [task.ts:122](../../packages/web/src/services/task.ts#L122) |
| `deleteTask(id)` | `(string) => Promise<void>` | [task.ts:129](../../packages/web/src/services/task.ts#L129) |
| `runRealAvatarSynthesis(param)` | `(...) => Promise<...>` | [task.ts:136](../../packages/web/src/services/task.ts#L136) |

---

## 2. 记忆

记忆系统是 v2 重构后的设计，文档见 `docs/plans/v2/2.16-self-evolution/2026-06-13-001-feat-memory-system-redesign.md`（KB 桥接细节见 `2026-06-13-002-memory-kb-bridge-detailed-design.md`，迁移指南见 `2026-06-13-003-memory-transition-guide.md`）。共两层：

1. `MemoryManager`（v2 —— `services/memory/manager.ts`）—— 规范的 CRUD 层
2. `MemoryStore`（旧版，`services/memories.ts`）—— 旧的 v1 接口，仍有少量调用方使用

### `services/memory/manager.ts` —— `memoryManager`（v2）

```yaml
MemoryScope:
  type: string
  enum: [global, agent, session]
SemanticMemory:
  type: object
  required: [id, scope, content, createdAt, updatedAt]
  properties:
    id: { type: string }
    scope: { $ref: "#/MemoryScope" }
    scopeOwner: { type: string, nullable: true, description: agentId 或 sessionId }
    subject: { type: string, description: 三元组主语 —— 若存在则构成 (主, 谓, 宾) RDF 三元组 }
    predicate: { type: string }
    object: { type: string }
    content: { type: string, description: 无三元组时的自由文本回退 }
    tags: { type: array, items: { type: string } }
    source: { type: string, enum: [user_manual, conversation, system] }
    importance: { type: number, minimum: 0, maximum: 1 }
    confidence: { type: number, minimum: 0, maximum: 1 }
    expiresAt: { type: string, format: date-time, nullable: true }
    accessCount: { type: integer, minimum: 0 }
    lastAccessedAt: { type: string, format: date-time, nullable: true }
    createdAt: { type: string, format: date-time }
    updatedAt: { type: string, format: date-time }
NewMemoryInput:
  type: object
  required: [scope]
  properties:
    scope: { $ref: "#/MemoryScope" }
    scopeOwner: { type: string, nullable: true }
    subject: { type: string }
    predicate: { type: string }
    object: { type: string }
    content: { type: string }
    tags: { type: array, items: { type: string } }
    importance: { type: number }
    confidence: { type: number }
    expiresAt: { type: string, format: date-time }
ScopeContext:
  type: object
  properties:
    agentId: { type: string, nullable: true }
    sessionId: { type: string, nullable: true }
MemoryStats:
  type: object
  properties:
    totalMemories: { type: integer }
    byScope: { type: object, additionalProperties: { type: integer } }
    totalEpisodes: { type: integer }
```

| 操作 | 签名 | 源码 |
|---|---|---|
| `memoryManager.init()` | `() => Promise<void>` | [manager.ts:81](../../packages/web/src/services/memory/manager.ts#L81) |
| `memoryManager.isInitialized()` | `() => boolean` | [manager.ts:103](../../packages/web/src/services/memory/manager.ts#L103) |
| `memoryManager.setScopeContext(ctx)` | `(Partial<ScopeContext>) => void` | [manager.ts:109](../../packages/web/src/services/memory/manager.ts#L109) |
| `memoryManager.getScopeContext()` | `() => ScopeContext` | [manager.ts:113](../../packages/web/src/services/memory/manager.ts#L113) |
| `memoryManager.clearScopeContext()` | `() => void` | [manager.ts:117](../../packages/web/src/services/memory/manager.ts#L117) |
| `memoryManager.add(input)` | `(NewMemoryInput) => Promise<SemanticMemory>` | [manager.ts:133](../../packages/web/src/services/memory/manager.ts#L133) |
| `memoryManager.update(id, patch)` | `(string, Partial<SemanticMemory>) => Promise<SemanticMemory \| null>` | [manager.ts:205](../../packages/web/src/services/memory/manager.ts#L205) |
| `memoryManager.delete(id)` | `(string) => Promise<void>` | [manager.ts:219](../../packages/web/src/services/memory/manager.ts#L219) |
| `memoryManager.clearAll()` | `() => Promise<void>` | [manager.ts:225](../../packages/web/src/services/memory/manager.ts#L225) |
| `memoryManager.get(id)` | `(string) => Promise<SemanticMemory \| null>` | [manager.ts:232](../../packages/web/src/services/memory/manager.ts#L232) |
| `memoryManager.listAll()` | `() => Promise<SemanticMemory[]>` | [manager.ts:237](../../packages/web/src/services/memory/manager.ts#L237) |
| `memoryManager.listByScope(scope, scopeOwner)` | `(MemoryScope, string \| null) => Promise<SemanticMemory[]>` | [manager.ts:242](../../packages/web/src/services/memory/manager.ts#L242) |
| `memoryManager.listVisible(override?)` | `(Partial<ScopeContext>?) => Promise<SemanticMemory[]>` | [manager.ts:257](../../packages/web/src/services/memory/manager.ts#L257) |
| `memoryManager.getScratchpad(scope?, scopeOwner?)` | `(MemoryScope = 'global', string \| null = null) => Promise<Scratchpad>` | [manager.ts:271](../../packages/web/src/services/memory/manager.ts#L271) |
| `memoryManager.updateScratchpad(patch, scope?, scopeOwner?)` | `(Partial<Scratchpad>, ...) => Promise<Scratchpad>` | [manager.ts:279](../../packages/web/src/services/memory/manager.ts#L279) |
| `memoryManager.stats()` | `() => Promise<MemoryStats>` | [manager.ts:300](../../packages/web/src/services/memory/manager.ts#L300) |

### `services/memories.ts` —— `memoryStore`（v1 / 旧版）

| 操作 | 签名 | 源码 |
|---|---|---|
| `memoryStore.init()` | `() => Promise<void>` | [memories.ts:49](../../packages/web/src/services/memories.ts#L49) |
| `memoryStore.addMemory(memory)` | `(Omit<SemanticMemory, 'id'\|'createdAt'\|'updatedAt'\|'accessCount'>) => Promise<SemanticMemory>` | [memories.ts:95](../../packages/web/src/services/memories.ts#L95) |
| `memoryStore.updateMemory(id, updates)` | `(string, Partial<SemanticMemory>) => Promise<SemanticMemory \| undefined>` | [memories.ts:134](../../packages/web/src/services/memories.ts#L134) |
| `memoryStore.deleteMemory(id)` | `(string) => Promise<boolean>` | [memories.ts:151](../../packages/web/src/services/memories.ts#L151) |
| `memoryStore.addEpisode(episode)` | `(Omit<Episode, 'id'\|'accessCount'>) => Promise<Episode>` | [memories.ts:178](../../packages/web/src/services/memories.ts#L178) |
| `memoryStore.deleteEpisode(id)` | `(string) => Promise<boolean>` | [memories.ts:207](../../packages/web/src/services/memories.ts#L207) |
| `memoryStore.updateScratchpad(updates)` | `(Partial<Scratchpad>) => Promise<Scratchpad>` | [memories.ts:228](../../packages/web/src/services/memories.ts#L228) |
| `memoryStore.clearAll()` | `() => Promise<void>` | [memories.ts:287](../../packages/web/src/services/memories.ts#L287) |

> 新代码请优先使用 `memoryManager`——`memoryStore` 是 v1 接口，为了与 `ceo-chat-memory` 测试契约保持向后兼容而保留。

### 其它记忆模块

| 模块 | 表面 | 源码 |
|---|---|---|
| `memory/retrieval.ts` | `unifiedRetrieve(ctx, budget?)`，类型 `RetrievalContext`、`RetrievalBudget`、`DEFAULT_BUDGET`、`RetrievedMemoryItem`、`RetrievedEpisodeItem`、`UnifiedRetrievalResult` | [retrieval.ts:93](../../packages/web/src/services/memory/retrieval.ts#L93) |
| `memory/kbBridge.ts` | `linkMemoryToMatchingKb(...)`、`onKbDocumentCreated(...)`，类型 `KbDocumentSnapshot`（⚠️ `verifyKbLinks` 已删：零生产调用且按 `memory_id` 整条清会误删活链，失效清理改由 sidecar `commands/kb-link-verify.ts` 的 `mklink_verify` / `mklink_verify_all` 承担） | [kbBridge.ts:38](../../packages/web/src/services/memory/kbBridge.ts#L38) |
| `memory/cronBridge.ts` | `startMemoryCronBridge(getSessions)`、`stopMemoryCronBridge()` —— 订阅 `clawdao:memory:cron` | [cronBridge.ts:52](../../packages/web/src/services/memory/cronBridge.ts#L52) |
| `memory/migration.ts` | `runMemoryMigration({ force? })` → `MigrationReport` | [migration.ts:93](../../packages/web/src/services/memory/migration.ts#L93) |
| `memory/retention.ts` | `computeExpiresAt(importance)`、`evictExpired(now?)`、`previewExpiring(days)`、`promotePriority(...)` | [retention.ts:35](../../packages/web/src/services/memory/retention.ts#L35) |
| `memory/workspace.ts` | `ensureEmployeeWorkspace(employeeId)`、`initWorkspaceFiles(employeeId)`、`getWorkspaceFile(employeeId, name)` | [workspace.ts:30](../../packages/web/src/services/memory/workspace.ts#L30) |
| `memory/workspaceTemplates.ts` | `MEMORY_TEMPLATE`、`SOUL_TEMPLATE`、`USER_TEMPLATE`、`getWorkspaceTemplates()` | [workspaceTemplates.ts:9](../../packages/web/src/services/memory/workspaceTemplates.ts#L9) |
| `memory.ts` | `saveMemory(entry)`、`retrieveMemories(query, limit=5)`、`extractMemoriesFromSession(messages)`、`compactSessionMessages(...)`、`generateSummary(messages)`、`shouldCompact(messages, config)`、`DEFAULT_COMPACTION_CONFIG` | [memory.ts](../../packages/web/src/services/memory.ts) |
| `services/memory/ceo-chat-service.ts`（再导出） | `runMemoryFallback({ text, employees, modelState, channel, onWritten })`、`classifyMemoryIntentWithLLM(text)` | [ceo-chat-service.ts](../../packages/web/src/stage/services/ceo-chat-service.ts) —— 参见 `docs/solutions/integration-issues/session-adapter-memory-fallback-missing-2026-06-14.md` |

---

## 3. 模型与 Provider

### `services/modelRegistry.ts` —— 全局 Provider/模型注册表

| 操作 | 签名 | 源码 |
|---|---|---|
| `initGlobalRegistry()` | `() => Promise<void>` | `modelRegistry.ts:68` |
| `reloadGlobalRegistry()` | `() => Promise<void>` | `modelRegistry.ts:143` |
| `getProviderConfig(id)` | `(string) => ProviderEntry \| null` | `modelRegistry.ts:156` |
| `fetchProviderConfig(id)` | `(string) => Promise<ProviderEntry \| null>` | `modelRegistry.ts:181` |
| `listProviderIds()` | `() => string[]` | `modelRegistry.ts:208` |
| `setApiKey(id, apiKey)` | `(string, string) => Promise<void>` | `modelRegistry.ts:221` |
| `deleteProviderAuth(id)` | `(string) => Promise<void>` | `modelRegistry.ts:255` |
| `updateProviderConfig(id, patch)` | `(string, Partial<ClawdaoProviderConfig>) => void` | `modelRegistry.ts:290` |
| `__resetForTest()` | `() => void` | `modelRegistry.ts:296` |

```yaml
ClawdaoProviderConfig:
  type: object
  properties:
    id: { type: string }
    displayName: { type: string }
    baseUrl: { type: string }
    apiKey: { type: string }
    models: { type: array, items: { $ref: "#/ModelEntry" } }
ProviderEntry:
  type: object
  properties:
    config: { $ref: "#/ClawdaoProviderConfig" }
    source: { type: string, enum: [builtIn, userAdded, env, authJson] }
```

### `services/providerResolver.ts` —— 单调用解析

| 操作 | 签名 | 源码 |
|---|---|---|
| `resolveProvider(request)` | `({ providerId?, modelId?, capability? }) => ResolvedProvider` | `providerResolver.ts:50` |

```yaml
ResolvedProvider:
  type: object
  properties:
    providerId: { type: string }
    modelId: { type: string }
    baseUrl: { type: string }
    apiKey: { type: string }
    source: { type: string, enum: [builtIn, userAdded, env, authJson, resolved] }
```

### `services/llm/`

| 操作 | 签名 | 源码 |
|---|---|---|
| `chat(options)` | `(ChatOptions) => Promise<ChatResult>` | [llm/chat.ts:26](../../packages/web/src/services/llm/chat.ts#L26) |
| `streamChat(options)` | `(StreamChatOptions) => Promise<ChatResult>` | [llm/chat.ts:49](../../packages/web/src/services/llm/chat.ts#L49) |
| `createLLMProvider(config)` | `(ProviderConfig) => ProviderConfig` | [llm/providerFactory.ts:103](../../packages/web/src/services/llm/providerFactory.ts#L103) |
| `getProviderConfig(id)` | `(string) => ProviderConfig \| null` | [llm/providerFactory.ts:16](../../packages/web/src/services/llm/providerFactory.ts#L16) |
| `normalizeProviderName(name)` | `(string) => string` | [llm/providerFactory.ts:34](../../packages/web/src/services/llm/providerFactory.ts#L34) |
| `providerSupportsStreaming(id)` | `(string) => boolean` | [llm/providerFactory.ts:56](../../packages/web/src/services/llm/providerFactory.ts#L56) |
| `getDefaultModel(id)` | `(string) => string` | [llm/providerFactory.ts:64](../../packages/web/src/services/llm/providerFactory.ts#L64) |
| `normalizeModelForProvider(id, model)` | `(string, string) => string` | [llm/providerFactory.ts:83](../../packages/web/src/services/llm/providerFactory.ts#L83) |
| `tauriFetch(url, init?)` | `(string, RequestInit?) => Promise<ProxyHttpResponse>` | [llm/tauriFetch.ts:91](../../packages/web/src/services/llm/tauriFetch.ts#L91) |
| `tauriStreamFetch(url, init?)` | `(string, RequestInit?) => Promise<AsyncIterable<ProxyHttpStreamEvent>>` | [llm/tauriFetch.ts:128](../../packages/web/src/services/llm/tauriFetch.ts#L128) |
| `llmGateway`（实例） | `LlmGatewayClient` | `llm/llmGateway.ts:169` |

```yaml
ChatOptions:
  type: object
  required: [provider, model, messages]
  properties:
    provider: { type: string }
    model: { type: string }
    messages:
      type: array
      items: { $ref: "#/ChatMessage" }
    temperature: { type: number }
    maxTokens: { type: integer }
    signal: { $ref: "#/AbortSignal" }
ChatMessage:
  type: object
  required: [role, content]
  properties:
    role: { type: string, enum: [user, assistant, system] }
    content:
      oneOf:
        - type: string
        - type: array
          items: { $ref: "#/ContentPart" }
StreamChatOptions:
  allOf:
    - $ref: "#/ChatOptions"
ChatResult:
  type: object
  properties:
    text: { type: string }
    usage:
      type: object
      properties:
        promptTokens: { type: integer }
        completionTokens: { type: integer }
        totalTokens: { type: integer }
    finishReason: { type: string }
ContentPart:
  oneOf:
    - $ref: "#/TextContentPart"
    - $ref: "#/ImageContentPart"
TextContentPart:
  type: object
  required: [type, text]
  properties:
    type: { type: string, enum: [text] }
    text: { type: string }
ImageContentPart:
  type: object
  required: [type, image]
  properties:
    type: { type: string, enum: [image] }
    image: { type: string, description: URL 或 base64 }
```

---

## 4. 技能与工具注册表

### `services/skillRegistry.ts`

| 操作 | 签名 | 源码 |
|---|---|---|
| `getSkillMdLoader()` | `() => SkillMdLoader` | [skillRegistry.ts:106](../../packages/web/src/services/skillRegistry.ts#L106) |
| `setSkillMdLoader(loader)` | `(SkillMdLoader \| null) => void` | [skillRegistry.ts:118](../../packages/web/src/services/skillRegistry.ts#L118) |
| `awaitSkillMdLoaderReady()` | `() => Promise<void>` | [skillRegistry.ts:127](../../packages/web/src/services/skillRegistry.ts#L127) |
| `getAllSkillToolDefinitions()` | `() => ToolDefinition[]` | [skillRegistry.ts:133](../../packages/web/src/services/skillRegistry.ts#L133) |
| `getSkillToolDefinition(name)` | `(string) => ToolDefinition \| undefined` | [skillRegistry.ts:140](../../packages/web/src/services/skillRegistry.ts#L140) |
| `CORE_SKILL_FACTORIES` | `ReadonlyArray<{ name, factory: SkillToolFactory }>` | [skillRegistry.ts:57](../../packages/web/src/services/skillRegistry.ts#L57) |
| `CORE_SKILL_NAMES` | `ReadonlyArray<string>` | [skillRegistry.ts:93](../../packages/web/src/services/skillRegistry.ts#L93) |
| `DefaultSkillTransports` | `{ fileRead, fileWrite, codeSearch, grep, glob, runShell, ... }` | [skillRegistry.ts:155](../../packages/web/src/services/skillRegistry.ts#L155) |

### `services/skillMdLoader.ts`

| 操作 | 签名 | 源码 |
|---|---|---|
| `parseSkillMd(content)` | `(string) => { name, tool: ToolDefinition, body } \| null` | [skillMdLoader.ts:215](../../packages/web/src/services/skillMdLoader.ts#L215) |
| `createSkillMdLoader(options?)` | `(SkillMdLoaderOptions?) => SkillMdLoader` | [skillMdLoader.ts:246](../../packages/web/src/services/skillMdLoader.ts#L246) |

### `services/skills/` —— 具体工具工厂

| 操作 | 签名 | 源码 |
|---|---|---|
| `createFileReadTool(opts?)` | `(FileReadOptions?) => ToolDefinition` | [skills/file_read.ts:60](../../packages/web/src/services/skills/file_read.ts#L60) |
| `createCodeSearchTool(opts?)` | `(CodeSearchOptions?) => ToolDefinition` | [skills/code_search.ts:61](../../packages/web/src/services/skills/code_search.ts#L61) |
| `createGrepTool(opts?)` | `(GrepOptions?) => ToolDefinition` | [skills/grep.ts:49](../../packages/web/src/services/skills/grep.ts#L49) |
| `createGlobTool(opts?)` | `(GlobOptions?) => ToolDefinition` | [skills/glob.ts:51](../../packages/web/src/services/skills/glob.ts#L51) |
| `createRunShellTool(opts?)` | `(...) => ToolDefinition` | [skills/run_shell.ts](../../packages/web/src/services/skills/run_shell.ts) |
| `createImageGenTool(opts?)` | `(ImageGenOptions?) => ToolDefinition` | [skills/image_gen.ts:64](../../packages/web/src/services/skills/image_gen.ts#L64) |
| `createToolErrorHandler(toolName, error)` | `(string, unknown) => string` | [skills/errorHandler.ts:65](../../packages/web/src/services/skills/errorHandler.ts#L65) |
| `MarketplaceAPI`（单例） | `{ list, install, uninstall, search, get }` | `skills/marketplaceAPI.ts:58` |

### `services/promptTemplateService.ts`

| 操作 | 签名 | 源码 |
|---|---|---|
| `PROMPT_TEMPLATES` | `PromptTemplate[]` | [promptTemplateService.ts:10](../../packages/web/src/services/promptTemplateService.ts#L10) |
| `buildPolishPrompt(template, text)` | `(PromptTemplate, string) => string` | [promptTemplateService.ts:43](../../packages/web/src/services/promptTemplateService.ts#L43) |

```yaml
PromptTemplateKey:
  type: string
  enum: [shortHook, speechPolish, formalIntro, productSeed, knowledgeExplain]
PromptTemplate:
  type: object
  required: [key, name, template, category]
  properties:
    key: { $ref: "#/PromptTemplateKey" }
    name: { type: string }
    template: { type: string }
    category: { type: string }
    description: { type: string }
```

---

## 5. 角色卡

### `services/character.ts`

| 操作 | 签名 | 源码 |
|---|---|---|
| `createCharacterCard(partial?)` | `(Partial<CharacterCard>?) => CharacterCard` | [character.ts:199](../../packages/web/src/services/character.ts#L199) |
| `exportCharacterCard(card)` | `(CharacterCard) => string` | [character.ts:258](../../packages/web/src/services/character.ts#L258) |
| `importCharacterCard(json)` | `(string) => CharacterCard \| null` | [character.ts:262](../../packages/web/src/services/character.ts#L262) |

```yaml
CharacterCard:
  type: object
  required: [id, name, systemPrompt, voice]
  properties:
    id: { type: string }
    name: { type: string }
    systemPrompt: { type: string }
    voice: { $ref: "#/CharacterVoiceConfig" }
    avatar: { $ref: "#/CharacterModuleConfig" }
    memory: { $ref: "#/CharacterMemoryConfig" }
    scene: { $ref: "#/CharacterSceneConfig" }
    provider: { $ref: "#/CharacterProviderConfig" }
    data: { $ref: "#/CharacterDataConfig" }
    realAvatar: { $ref: "#/RealAvatarConfig" }
```

---

## 6. 定时任务

### `services/cronRegistrationService.ts` —— 渲染端到 Bun 侧进程的桥

| 操作 | 签名 | 源码 |
|---|---|---|
| `registerCronJob(req)` | `(CronRegistrationRequest) => Promise<...>` | [cronRegistrationService.ts:57](../../packages/web/src/services/cronRegistrationService.ts#L57) |
| `unregisterCronJob(taskId)` | `(string) => Promise<boolean>` | [cronRegistrationService.ts:85](../../packages/web/src/services/cronRegistrationService.ts#L85) |
| `updateCronJob(req)` | `(...) => Promise<...>` | [cronRegistrationService.ts:104](../../packages/web/src/services/cronRegistrationService.ts#L104) |
| `listenForCronDueEvents(onDue)` | `(CronDueListener) => () => void` | [cronRegistrationService.ts:226](../../packages/web/src/services/cronRegistrationService.ts#L226) |

```yaml
CronRegistrationRequest:
  type: object
  required: [taskId, name, content, triggerType, triggerConfig]
  properties:
    taskId: { type: string }
    name: { type: string }
    content: { type: string }
    triggerType: { type: string, enum: [once, interval, cron] }
    triggerConfig:
      type: object
      properties:
        intervalSeconds: { type: integer }
        onceAt: { type: string, format: date-time }
        cronExpression: { type: string }
    assigneeId: { type: string, nullable: true }
CronDueListener:
  type: object
  properties:
    taskId: { type: string }
    name: { type: string }
    content: { type: string }
    assigneeId: { type: string, nullable: true }
    triggerType: { type: string }
    triggerConfig: { $ref: "#/CronRegistrationRequest/properties/triggerConfig" }
    dueAt: { type: string, format: date-time }
```

### `services/piRuntimeManager.ts` —— Pi 运行时（渲染端封装）

| 导出 | 源码 |
|---|---|
| `piRuntimeManager`（`PiRuntimeManager` 类的实例） | [piRuntimeManager.ts:215](../../packages/web/src/services/piRuntimeManager.ts#L215) |
| `agentRuntime`（`piRuntimeManager` 的别名） | [piRuntimeManager.ts:222](../../packages/web/src/services/piRuntimeManager.ts#L222) |
| `activateBusDiscovery()` —— 将渲染端接入 Pi 总线 | [piRuntimeManager.ts:234](../../packages/web/src/services/piRuntimeManager.ts#L234) |
| `ceoSessionManager` —— `{ getActive, ensure, end, list }` | [piRuntimeManager.ts:267](../../packages/web/src/services/piRuntimeManager.ts#L267) |
| `cronService`（懒加载单例） | [piRuntimeManager.ts:334](../../packages/web/src/services/piRuntimeManager.ts#L334) |
| `activateCronService()` | [piRuntimeManager.ts:342](../../packages/web/src/services/piRuntimeManager.ts#L342) |

---

## 7. 智能体路由与消息总线

### `services/agentRouter.ts` —— `agentRouter`（单例）

`AgentRouterService` 负责路由 LLM 的 `streamChat` 调用、挂载工具、应用能力门控，并派发总线事件。导出的实例见 [agentRouter.ts:1051](../../packages/web/src/services/agentRouter.ts#L1051)。

| 方法（节选） | 签名 |
|---|---|
| `agentRouter.sendEvent(channel, payload)` | `(string, any) => void` |
| `agentRouter.routeText(text, ctx)` | `(string, RouteContext) => Promise<RouteResult>` |
| `agentRouter.attachTools(definitions)` | `(ToolDefinition[]) => void` |
| `agentRouter.subscribe(eventType, handler)` | `(string, Handler) => () => void` |

（详见源码 —— 渲染端流量最高的模块，含许多内部方法。）

### `stage/services/` —— CEO/Employee 会话运行时

| 导出 | 源码 |
|---|---|
| `ceoChatService`（单例） | [stage/services/ceo-chat-service.ts](../../packages/web/src/stage/services/ceo-chat-service.ts) |
| `runMemoryFallback({ text, employees, modelState, channel, onWritten })` | 同上（参见 `docs/solutions/integration-issues/session-adapter-memory-fallback-missing-2026-06-14.md`） |
| `classifyMemoryIntentWithLLM(text)` | 同上 |
| `intentClassifier`（单例） | [stage/services/intent-classifier.ts](../../packages/web/src/stage/services/intent-classifier.ts) |
| `taskProcessor`（单例） | [stage/services/task-processor.ts](../../packages/web/src/stage/services/task-processor.ts) |
| `liveChatAdapter` | [stage/services/live-chat-adapter.ts](../../packages/web/src/stage/services/live-chat-adapter.ts) |
| `sceneComposer` | [stage/services/scene-composer.ts](../../packages/web/src/stage/services/scene-composer.ts) |

---

## 8. 知识库

### `services/knowledgeBase/`（通过 `index.ts` 重新导出）

| 操作 | 签名 | 源码 |
|---|---|---|
| `chunkText(text, config?)` | `(string, ChunkConfig?) => Chunk[]` | [kb/chunker.ts:110](../../packages/web/src/services/knowledgeBase/chunker.ts#L110) |
| `chunkDocument(doc, config?)` | `(Document, ChunkConfig?) => Chunk[]` | [kb/chunker.ts:158](../../packages/web/src/services/knowledgeBase/chunker.ts#L158) |
| `parseDocument(input)` | `(string \| Buffer) => Promise<Document>` | kb/parser.ts（已随 plan 167 W0-4 删除，不再提供源码链接） |
| `crawlWeb(url, options?)` | `(string, CrawlOptions?) => Promise<Document[]>` | kb/webCrawler.ts（已随 plan 167 W0-4 删除，不再提供源码链接） |
| `embed(texts)` | `(string[]) => Promise<number[][]>` | [kb/embedding.ts](../../packages/web/src/services/knowledgeBase/embedding.ts) |
| `vectorStore`（实例） | upsert / query / delete | [kb/vectorStore.ts](../../packages/web/src/services/knowledgeBase/vectorStore.ts) |
| `retrieve(query, options?)` | `(string, RetrieveOptions?) => Promise<RetrieveResult>` | [kb/retriever.ts](../../packages/web/src/services/knowledgeBase/retriever.ts) |
| `buildContext(chunks, budget?)` | `(Chunk[], number?) => ContextBlock` | [kb/contextBuilder.ts](../../packages/web/src/services/knowledgeBase/contextBuilder.ts) |

---

## 9. 市场与 IM

### `services/marketplace.ts`

| 操作 | 签名 | 源码 |
|---|---|---|
| `fetchMarketIndex(url?)` | `(string?) => Promise<MarketRegistryIndex>` | [marketplace.ts:52](../../packages/web/src/services/marketplace.ts#L52) |
| `fetchMarketManifest(manifestUrl)` | `(string) => Promise<AgentManifest>` | [marketplace.ts:77](../../packages/web/src/services/marketplace.ts#L77) |
| `searchMarketAgents(index, query)` | `(MarketRegistryIndex, string) => MarketSearchResult[]` | [marketplace.ts:92](../../packages/web/src/services/marketplace.ts#L92) |
| `getMarketTags(index)` | `(MarketRegistryIndex) => string[]` | [marketplace.ts:115](../../packages/web/src/services/marketplace.ts#L115) |
| `getMarketCache()` | `() => MarketCache \| null` | [marketplace.ts:138](../../packages/web/src/services/marketplace.ts#L138) |
| `saveMarketCache(cache)` | `(MarketCache) => void` | [marketplace.ts:147](../../packages/web/src/services/marketplace.ts#L147) |
| `getInstalledMarketAgents()` | `() => string[]` | [marketplace.ts:151](../../packages/web/src/services/marketplace.ts#L151) |
| `addInstalledMarketAgent(id)` | `(string) => void` | [marketplace.ts:160](../../packages/web/src/services/marketplace.ts#L160) |
| `removeInstalledMarketAgent(id)` | `(string) => void` | [marketplace.ts:168](../../packages/web/src/services/marketplace.ts#L168) |
| `isMarketAgentInstalled(id)` | `(string) => boolean` | [marketplace.ts:173](../../packages/web/src/services/marketplace.ts#L173) |

### `services/imReplyService.ts` 与 `imSessionService.ts`

| 操作 | 签名 | 源码 |
|---|---|---|
| `registerImReplyHandler(handler)` | `(ImReplyHandler) => void` | [imReplyService.ts:16](../../packages/web/src/services/imReplyService.ts#L16) |
| `sendImReply(conversationId, platform, content)` | `(string?, string?, string) => void` | [imReplyService.ts:20](../../packages/web/src/services/imReplyService.ts#L20) |
| `handleImSessionResponse(ctx)` | `(ImSessionContext) => Promise<...>` | [imSessionService.ts:39](../../packages/web/src/services/imSessionService.ts#L39) |

---

## 10. Tauri ↔ 渲染端桥

`services/tauri.ts` 从 `@tauri-apps/api/core` 重新导出 `invoke(cmd, args?)`。渲染端通过此表面调用原生命令。每个命令也可通过 `POST /api/tauri/:cmd` 从 Bun 侧进程触发（参见 [bun-backend-zh_CN.md §3](./bun-backend-zh_CN.md#3-tauri-代理--回退命令矩阵)）。

| 命令分类 | 示例命令 | 侧进程回退 |
|---|---|---|
| 技能 | `load_user_skills`、`ensure_user_skills_dir` | ✓ 通过 `tauri-fallback.ts` |
| 文件系统 | `path_exists`、`read_text_file`、`write_text_file`、`list_directory` | ✓ 通过 `tauri-fallback.ts` |
| 侧进程状态 | `gateway_status` | ✓ |
| 托盘 / 窗口 | `update_tray_menu`、`show_main_window`、`hide_main_window` | ✗（仅 Tauri，503） |
| 浮层 | `toggle_overlay`、`show_overlay`、`hide_overlay` | ✗（仅 Tauri，503） |
| 截屏 | `capture_screen`、`capture_area` | ✗（仅 Tauri，503） |
| 语音唤醒 | `voice_start_wake_word_listening`、`voice_stop_wake_word_listening` | ✗（仅 Tauri，503） |
| 数字人 | `start_real_avatar_service`、`stop_real_avatar_service`、`synthesize_real_avatar_video` | ✗（仅 Tauri，503） |
| IM 网关 | `im_gateway_start`、`im_gateway_stop` | ✗（仅 Tauri，503） |
| 虚拟摄像头 | `vc_start`、`vc_stop` | ✗（仅 Tauri，503） |

---

## 11. 通用结果信封模式

需要同时表达成功和失败的模块（例如 Bun 侧进程、task-processor、ceo-chat-service）采用以下信封：

```yaml
Result:
  type: object
  required: [success]
  properties:
    success: { type: boolean }
    data: {}
    error: { type: string, description: "success=false 时存在" }
```

对于长时间运行的操作，信封会与 `LocalAiTask` 行搭配（参见 [§ 1](#1-任务)），调用方轮询 `getTask(id)` 跟踪进度。

---

## 12. 约定

- **所有 I/O 都是异步的。** 公开服务面内不出现同步文件系统或同步数据库调用。
- **错误在调用方处定型**，不跨服务边界抛出，除非该操作在结构上无法返回合理的默认值（例如输入格式错误）。类似 `runMemoryFallback` 这样的辅助函数会吞掉内部错误并通过 `console.warn` 记录 —— 规范模式参见 session-adapter 记忆路由文档。
- **模块实例使用小驼峰**（`memoryManager`、`taskStore`、`agentRouter`、`piRuntimeManager`）；纯函数使用小驼峰动词（`addMemory`、`registerCronJob`）。
- **携带认证的调用走 Bun 侧进程** —— 永远不要从渲染端直接调用 `pi-ai` 的 Provider。标准模式是 `await invoke(...)` → Tauri 代理 → `POST /api/llm/chat` → `piChat()`（位于 `pi-chat.ts`）。
- **认证存储统一**在 `~/.clawdao/auth.json`（参见 [bun-backend-zh_CN.md § 5](./bun-backend-zh_CN.md#5-凭据存储约定)）。
