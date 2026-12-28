# ClawDao Internal Service Interfaces

> **Source root:** [`packages/web/src/services/`](../../packages/web/src/services/) and [`packages/web/src/stage/services/`](../../packages/web/src/stage/services/)
> **Format:** OpenAPI 3.0.3 style for the type definitions + per-function paths for the runtime methods
> **Generated from:** `git grep -n "^export"` over the services tree

This is the in-process TypeScript API that adapters, React components, Tauri commands, the cron bridge, and the Bun sidecar call. Every entry is a **callable symbol exported by a single module**; module instances (e.g. `memoryManager`, `taskStore`) are listed under their own "Class instance" heading.

Conventions:
- All `Promise<T>` returns reject on unrecoverable I/O / DB errors; recoverable errors are encoded in a result object (`{ success, error, data? }`).
- Long-running operations report progress via the `task` table (see [§ Tasks](#1-tasks)).
- Persistence lives behind [`store.ts`](../../packages/web/src/services/store.ts) for renderer-side and behind Tauri SQLite (`src-tauri/src/`) for native.

---

## 1. Tasks

Two parallel task abstractions: lightweight `TaskStore` (renderer-side, localStorage-backed) and `LocalAiTask` (Tauri DB-backed, async AI work).

### `packages/web/src/services/tasks/store.ts` — `taskStore`

| Operation | Signature | Description |
|---|---|---|
| `taskStore.init()` | `() => Promise<void>` | Load tasks from `localStore` (idempotent). |
| `taskStore.addTask(task)` | `(Omit<Task, 'id'\|'createdAt'\|'updatedAt'>) => Promise<Task>` | Create task. Auto-assigns `task-<ts>-<rand>` id. |
| `taskStore.getAllTasks()` | `() => Task[]` | Snapshot of all tasks in memory. |
| `taskStore.getTasksByStatus(status)` | `(TaskStatus) => Task[]` | Filter helper. |
| `taskStore.updateTask(id, updates)` | `(string, Partial<Task>) => Promise<Task \| undefined>` | Update fields + bump `updatedAt`. |
| `taskStore.deleteTask(id)` | `(string) => Promise<boolean>` | Returns true if removed. |
| `taskStore.completeTask(id)` | `(string) => Promise<Task \| undefined>` | Convenience: set `status: 'completed'`. |
| `taskStore.getTaskById(id)` | `(string) => Task \| undefined` | Linear scan. |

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

### `packages/web/src/services/task.ts` — async AI task queue (Tauri)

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

| Operation | Signature | Source |
|---|---|---|
| `submitTask(task)` | `(LocalAiTask) => Promise<string>` | [task.ts:101](../../packages/web/src/services/task.ts#L101) |
| `cancelTask(id)` | `(string) => Promise<void>` | [task.ts:108](../../packages/web/src/services/task.ts#L108) |
| `getTask(id)` | `(string) => Promise<LocalAiTask \| null>` | [task.ts:115](../../packages/web/src/services/task.ts#L115) |
| `listTasks(filter?)` | `(TaskFilter?) => Promise<LocalAiTask[]>` | [task.ts:122](../../packages/web/src/services/task.ts#L122) |
| `deleteTask(id)` | `(string) => Promise<void>` | [task.ts:129](../../packages/web/src/services/task.ts#L129) |
| `runRealAvatarSynthesis(param)` | `(...) => Promise<...>` | [task.ts:136](../../packages/web/src/services/task.ts#L136) |

---

## 2. Memory

The memory system is the v2 redesign documented in `docs/plans/v2/2.16-self-evolution/2026-06-13-001-feat-memory-system-redesign.md` (with the KB bridge detailed in `2026-06-13-002-memory-kb-bridge-detailed-design.md` and the transition guide in `2026-06-13-003-memory-transition-guide.md`). Two layers:

1. `MemoryManager` (v2 — `services/memory/manager.ts`) — the canonical CRUD layer
2. `MemoryStore` (legacy, `services/memories.ts`) — older v1 surface still used in a few call sites

### `services/memory/manager.ts` — `memoryManager` (v2)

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
    scopeOwner: { type: string, nullable: true, description: agentId or sessionId }
    subject: { type: string, description: Triple subject — when present, forms a (subject, predicate, object) RDF triple }
    predicate: { type: string }
    object: { type: string }
    content: { type: string, description: Free-text fallback when no triple }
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

| Operation | Signature | Source |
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

### `services/memories.ts` — `memoryStore` (v1 / legacy)

| Operation | Signature | Source |
|---|---|---|
| `memoryStore.init()` | `() => Promise<void>` | [memories.ts:49](../../packages/web/src/services/memories.ts#L49) |
| `memoryStore.addMemory(memory)` | `(Omit<SemanticMemory, 'id'\|'createdAt'\|'updatedAt'\|'accessCount'>) => Promise<SemanticMemory>` | [memories.ts:95](../../packages/web/src/services/memories.ts#L95) |
| `memoryStore.updateMemory(id, updates)` | `(string, Partial<SemanticMemory>) => Promise<SemanticMemory \| undefined>` | [memories.ts:134](../../packages/web/src/services/memories.ts#L134) |
| `memoryStore.deleteMemory(id)` | `(string) => Promise<boolean>` | [memories.ts:151](../../packages/web/src/services/memories.ts#L151) |
| `memoryStore.addEpisode(episode)` | `(Omit<Episode, 'id'\|'accessCount'>) => Promise<Episode>` | [memories.ts:178](../../packages/web/src/services/memories.ts#L178) |
| `memoryStore.deleteEpisode(id)` | `(string) => Promise<boolean>` | [memories.ts:207](../../packages/web/src/services/memories.ts#L207) |
| `memoryStore.updateScratchpad(updates)` | `(Partial<Scratchpad>) => Promise<Scratchpad>` | [memories.ts:228](../../packages/web/src/services/memories.ts#L228) |
| `memoryStore.clearAll()` | `() => Promise<void>` | [memories.ts:287](../../packages/web/src/services/memories.ts#L287) |

> Prefer `memoryManager` for new code — `memoryStore` is the v1 surface retained for backward compatibility with the `ceo-chat-memory` test contract.

### Other memory modules

| Module | Surface | Source |
|---|---|---|
| `memory/retrieval.ts` | `unifiedRetrieve(ctx, budget?)`, types `RetrievalContext`, `RetrievalBudget`, `DEFAULT_BUDGET`, `RetrievedMemoryItem`, `RetrievedEpisodeItem`, `UnifiedRetrievalResult` | [retrieval.ts:93](../../packages/web/src/services/memory/retrieval.ts#L93) |
| `memory/kbBridge.ts` | `linkMemoryToMatchingKb(...)`, `onKbDocumentCreated(...)`, type `KbDocumentSnapshot`（⚠️ `verifyKbLinks` 已删：零生产调用且按 `memory_id` 整条清会误删活链，失效清理改由 sidecar `commands/kb-link-verify.ts` 的 `mklink_verify` / `mklink_verify_all` 承担） | [kbBridge.ts:38](../../packages/web/src/services/memory/kbBridge.ts#L38) |
| `memory/cronBridge.ts` | `startMemoryCronBridge(getSessions)`, `stopMemoryCronBridge()` — subscribes to `clawdao:memory:cron` | [cronBridge.ts:52](../../packages/web/src/services/memory/cronBridge.ts#L52) |
| `memory/migration.ts` | `runMemoryMigration({ force? })` → `MigrationReport` | [migration.ts:93](../../packages/web/src/services/memory/migration.ts#L93) |
| `memory/retention.ts` | `computeExpiresAt(importance)`, `evictExpired(now?)`, `previewExpiring(days)`, `promotePriority(...)` | [retention.ts:35](../../packages/web/src/services/memory/retention.ts#L35) |
| `memory/workspace.ts` | `ensureEmployeeWorkspace(employeeId)`, `initWorkspaceFiles(employeeId)`, `getWorkspaceFile(employeeId, name)` | [workspace.ts:30](../../packages/web/src/services/memory/workspace.ts#L30) |
| `memory/workspaceTemplates.ts` | `MEMORY_TEMPLATE`, `SOUL_TEMPLATE`, `USER_TEMPLATE`, `getWorkspaceTemplates()` | [workspaceTemplates.ts:9](../../packages/web/src/services/memory/workspaceTemplates.ts#L9) |
| `memory.ts` | `saveMemory(entry)`, `retrieveMemories(query, limit=5)`, `extractMemoriesFromSession(messages)`, `compactSessionMessages(...)`, `generateSummary(messages)`, `shouldCompact(messages, config)`, `DEFAULT_COMPACTION_CONFIG` | [memory.ts](../../packages/web/src/services/memory.ts) |
| `services/memory/ceo-chat-service.ts` (re-export) | `runMemoryFallback({ text, employees, modelState, channel, onWritten })`, `classifyMemoryIntentWithLLM(text)` | [ceo-chat-service.ts](../../packages/web/src/stage/services/ceo-chat-service.ts) — see `docs/solutions/integration-issues/session-adapter-memory-fallback-missing-2026-06-14.md` |

---

## 3. Models & Providers

### `services/modelRegistry.ts` — global provider/model registry

| Operation | Signature | Source |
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

### `services/providerResolver.ts` — single-call resolution

| Operation | Signature | Source |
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

| Operation | Signature | Source |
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
| `llmGateway` (instance) | `LlmGatewayClient` | `llm/llmGateway.ts:169` |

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
    image: { type: string, description: URL or base64 }
```

---

## 4. Skills & Tool registry

### `services/skillRegistry.ts`

| Operation | Signature | Source |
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

| Operation | Signature | Source |
|---|---|---|
| `parseSkillMd(content)` | `(string) => { name, tool: ToolDefinition, body } \| null` | [skillMdLoader.ts:215](../../packages/web/src/services/skillMdLoader.ts#L215) |
| `createSkillMdLoader(options?)` | `(SkillMdLoaderOptions?) => SkillMdLoader` | [skillMdLoader.ts:246](../../packages/web/src/services/skillMdLoader.ts#L246) |

### `services/skills/` — concrete tool factories

| Operation | Signature | Source |
|---|---|---|
| `createFileReadTool(opts?)` | `(FileReadOptions?) => ToolDefinition` | [skills/file_read.ts:60](../../packages/web/src/services/skills/file_read.ts#L60) |
| `createCodeSearchTool(opts?)` | `(CodeSearchOptions?) => ToolDefinition` | [skills/code_search.ts:61](../../packages/web/src/services/skills/code_search.ts#L61) |
| `createGrepTool(opts?)` | `(GrepOptions?) => ToolDefinition` | [skills/grep.ts:49](../../packages/web/src/services/skills/grep.ts#L49) |
| `createGlobTool(opts?)` | `(GlobOptions?) => ToolDefinition` | [skills/glob.ts:51](../../packages/web/src/services/skills/glob.ts#L51) |
| `createRunShellTool(opts?)` | `(...) => ToolDefinition` | [skills/run_shell.ts](../../packages/web/src/services/skills/run_shell.ts) |
| `createImageGenTool(opts?)` | `(ImageGenOptions?) => ToolDefinition` | [skills/image_gen.ts:64](../../packages/web/src/services/skills/image_gen.ts#L64) |
| `createToolErrorHandler(toolName, error)` | `(string, unknown) => string` | [skills/errorHandler.ts:65](../../packages/web/src/services/skills/errorHandler.ts#L65) |
| `MarketplaceAPI` (singleton) | `{ list, install, uninstall, search, get }` | `skills/marketplaceAPI.ts:58` |

### `services/promptTemplateService.ts`

| Operation | Signature | Source |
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

## 5. Characters

### `services/character.ts`

| Operation | Signature | Source |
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

## 6. Cron

### `services/cronRegistrationService.ts` — renderer-side bridge to the Bun sidecar

| Operation | Signature | Source |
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

### `services/piRuntimeManager.ts` — Pi runtime (renderer-side wrapper)

| Export | Source |
|---|---|
| `piRuntimeManager` (`PiRuntimeManager` class instance) | [piRuntimeManager.ts:215](../../packages/web/src/services/piRuntimeManager.ts#L215) |
| `agentRuntime` (alias of `piRuntimeManager`) | [piRuntimeManager.ts:222](../../packages/web/src/services/piRuntimeManager.ts#L222) |
| `activateBusDiscovery()` — hook renderer into the Pi bus | [piRuntimeManager.ts:234](../../packages/web/src/services/piRuntimeManager.ts#L234) |
| `ceoSessionManager` — `{ getActive, ensure, end, list }` | [piRuntimeManager.ts:267](../../packages/web/src/services/piRuntimeManager.ts#L267) |
| `cronService` (lazy singleton) | [piRuntimeManager.ts:334](../../packages/web/src/services/piRuntimeManager.ts#L334) |
| `activateCronService()` | [piRuntimeManager.ts:342](../../packages/web/src/services/piRuntimeManager.ts#L342) |

---

## 7. Agent router & message bus

### `services/agentRouter.ts` — `agentRouter` (singleton)

`AgentRouterService` routes LLM `streamChat` calls, attaches tools, applies capability gating, and dispatches bus events. See [agentRouter.ts:1051](../../packages/web/src/services/agentRouter.ts#L1051) for the exported instance.

| Method (selected) | Signature |
|---|---|
| `agentRouter.sendEvent(channel, payload)` | `(string, any) => void` |
| `agentRouter.routeText(text, ctx)` | `(string, RouteContext) => Promise<RouteResult>` |
| `agentRouter.attachTools(definitions)` | `(ToolDefinition[]) => void` |
| `agentRouter.subscribe(eventType, handler)` | `(string, Handler) => () => void` |

(See source — this is the highest-traffic module in the renderer; many internal methods.)

### `stage/services/` — CEO/Employee session runtime

| Export | Source |
|---|---|
| `ceoChatService` (singleton) | [stage/services/ceo-chat-service.ts](../../packages/web/src/stage/services/ceo-chat-service.ts) |
| `runMemoryFallback({ text, employees, modelState, channel, onWritten })` | as above (see `docs/solutions/integration-issues/session-adapter-memory-fallback-missing-2026-06-14.md`) |
| `classifyMemoryIntentWithLLM(text)` | as above |
| `intentClassifier` (singleton) | [stage/services/intent-classifier.ts](../../packages/web/src/stage/services/intent-classifier.ts) |
| `taskProcessor` (singleton) | [stage/services/task-processor.ts](../../packages/web/src/stage/services/task-processor.ts) |
| `liveChatAdapter` | [stage/services/live-chat-adapter.ts](../../packages/web/src/stage/services/live-chat-adapter.ts) |
| `sceneComposer` | [stage/services/scene-composer.ts](../../packages/web/src/stage/services/scene-composer.ts) |

---

## 8. Knowledge Base

### `services/knowledgeBase/` (re-exported from `index.ts`)

| Operation | Signature | Source |
|---|---|---|
| `chunkText(text, config?)` | `(string, ChunkConfig?) => Chunk[]` | [kb/chunker.ts:110](../../packages/web/src/services/knowledgeBase/chunker.ts#L110) |
| `chunkDocument(doc, config?)` | `(Document, ChunkConfig?) => Chunk[]` | [kb/chunker.ts:158](../../packages/web/src/services/knowledgeBase/chunker.ts#L158) |
| `parseDocument(input)` | `(string \| Buffer) => Promise<Document>` | kb/parser.ts（已随 plan 167 W0-4 删除，不再提供源码链接） |
| `crawlWeb(url, options?)` | `(string, CrawlOptions?) => Promise<Document[]>` | kb/webCrawler.ts（已随 plan 167 W0-4 删除，不再提供源码链接） |
| `embed(texts)` | `(string[]) => Promise<number[][]>` | [kb/embedding.ts](../../packages/web/src/services/knowledgeBase/embedding.ts) |
| `vectorStore` (instance) | upsert / query / delete | [kb/vectorStore.ts](../../packages/web/src/services/knowledgeBase/vectorStore.ts) |
| `retrieve(query, options?)` | `(string, RetrieveOptions?) => Promise<RetrieveResult>` | [kb/retriever.ts](../../packages/web/src/services/knowledgeBase/retriever.ts) |
| `buildContext(chunks, budget?)` | `(Chunk[], number?) => ContextBlock` | [kb/contextBuilder.ts](../../packages/web/src/services/knowledgeBase/contextBuilder.ts) |

---

## 9. Marketplace & IM

### `services/marketplace.ts`

| Operation | Signature | Source |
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

### `services/imReplyService.ts` & `imSessionService.ts`

| Operation | Signature | Source |
|---|---|---|
| `registerImReplyHandler(handler)` | `(ImReplyHandler) => void` | [imReplyService.ts:16](../../packages/web/src/services/imReplyService.ts#L16) |
| `sendImReply(conversationId, platform, content)` | `(string?, string?, string) => void` | [imReplyService.ts:20](../../packages/web/src/services/imReplyService.ts#L20) |
| `handleImSessionResponse(ctx)` | `(ImSessionContext) => Promise<...>` | [imSessionService.ts:39](../../packages/web/src/services/imSessionService.ts#L39) |

---

## 10. Tauri ↔ renderer bridge

`services/tauri.ts` re-exports `invoke(cmd, args?)` from `@tauri-apps/api/core`. The renderer calls native commands via this surface. Each command is also reachable from the Bun sidecar via `POST /api/tauri/:cmd` (see [bun-backend.md §3](./bun-backend.md#3-tauri-proxy--fallback-command-matrix)).

| Command category | Example commands | Fallback in sidecar |
|---|---|---|
| Skills | `load_user_skills`, `ensure_user_skills_dir` | ✓ via `tauri-fallback.ts` |
| Filesystem | `path_exists`, `read_text_file`, `write_text_file`, `list_directory` | ✓ via `tauri-fallback.ts` |
| Sidecar status | `gateway_status` | ✓ |
| Tray / window | `update_tray_menu`, `show_main_window`, `hide_main_window` | ✗ (Tauri-only, 503) |
| Overlay | `toggle_overlay`, `show_overlay`, `hide_overlay` | ✗ (Tauri-only, 503) |
| Capture | `capture_screen`, `capture_area` | ✗ (Tauri-only, 503) |
| Voice wake-word | `voice_start_wake_word_listening`, `voice_stop_wake_word_listening` | ✗ (Tauri-only, 503) |
| Real avatar | `start_real_avatar_service`, `stop_real_avatar_service`, `synthesize_real_avatar_video` | ✗ (Tauri-only, 503) |
| IM gateway | `im_gateway_start`, `im_gateway_stop` | ✗ (Tauri-only, 503) |
| Virtual camera | `vc_start`, `vc_stop` | ✗ (Tauri-only, 503) |

---

## 11. Common result-envelope pattern

Modules that need to surface both success and failure (e.g. the Bun sidecar, task-processor, ceo-chat-service) use this envelope:

```yaml
Result:
  type: object
  required: [success]
  properties:
    success: { type: boolean }
    data: {}
    error: { type: string, description: "Present when success=false" }
```

For long-running operations the envelope is paired with a `LocalAiTask` row (see [§ 1](#1-tasks)) and the caller polls `getTask(id)` to track progress.

---

## 12. Conventions

- **All I/O is async.** No sync filesystem or sync DB calls in the public service surface.
- **Errors are typed at the call site**, not thrown across the service boundary unless the operation is structurally incapable of returning a sensible default (e.g. malformed input). Helpers like `runMemoryFallback` swallow internal errors and log via `console.warn` — see the session-adapter memory-routing doc for the canonical pattern.
- **Module instances are lowercase** (`memoryManager`, `taskStore`, `agentRouter`, `piRuntimeManager`); pure functions are camelCase verbs (`addMemory`, `registerCronJob`).
- **Auth-bearing calls go through the Bun sidecar** — never call `pi-ai` providers directly from the renderer. The pattern is `await invoke(...)` → Tauri proxies → `POST /api/llm/chat` → `piChat()` in `pi-chat.ts`.
- **Auth storage is shared** at `~/.clawdao/auth.json` (see [bun-backend.md § 5](./bun-backend.md#5-auth-storage-convention)).
