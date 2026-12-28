# ClawDao 实体命名字典（Entity Naming Dictionary）

> **目的：** 在前端 UI → 渲染端 service → Bun 侧进程 → Tauri 命令 → Rust 数据库 / 业务对象 的全栈链路中，固定每个业务实体的规范名称（中英）。本字典是后续所有开发、命名、重构、迁移的强制参考。
>
> **状态：** v1.3 · 2026-10-23 · 本版本配套 fix-21 完成 **Tauri 命令前缀 `pi_gateway_*` → `gateway_*`**（§3.41 / §3.45 + §3 表 + P1 行动项同步更新；**推翻了 v1.2 那条「新代码用 `agent_server_*`」的过期建议** —— 理由见 §3.41 备注）。上一版本 v1.2 配套 plan 037 / 037-C 完成 LLM 域命名统一（§3.15 / §3.20 更新 + 新增 §3.70 providerAuth）。
>
> ⭐⭐ **「`pi` 前缀」的唯一判据（v1.3 起）**：这个 `pi` 指的是**第三方 Pi SDK**（`@earendil-works/pi-coding-agent` / `pi-ai`）吗？
> - **是** ⇒ 合法（`pi-runtime.ts` / `pi-chat.ts` / `services/pi/` / `piAiMessage` …）。
> - **不是**（指我们自己） ⇒ **违规**，必须改（`pi_gateway_*` / `PiGateway*` / `piId` / `piSession` … —— fix-21 已全部改完）。
> - 顺带一条**通用判据**（不限于 `pi`）：**组件名 / 产品名**（如 `airi`、`openclaw`、`miniMax`）出现在**我们自己**的实体命名里 ⇒ 违规；但**被集成的第三方对象**的名字（飞书 / 钉钉 / 微信 / `im_gateway_*` 的 IM 业务域）⇒ 合法。
>
> **维护原则：** 一个实体 = 一个英文名 = 一个中文名。出现分歧时以本字典为准；新术语必须先登记再使用。

---

## 工作区主次（plan 076 R2）

| 实体 | 位置 | 备注 |
|---|---|---|
| **主程序包** | `packages/clawdao/`（npm 名 **`@clawdao/clawdao`**） | ⭐⭐ **唯一发布**的包；含核心运行时 + `clawdao` CLI + gateway |
| 前端包 | `packages/web/`（`@clawdao/web`） | `private: true` ⇒ **只构建不发布**（由 gateway 同源托管） |
| 其余辅助包 | `packages/{agent-sdk,ddn-client-hub,im-gateway-*,shared-types,shared-utils}` | 与主包**并列** ⇒ 主次靠**命名**区分（yarn v1 的实际约束是**根**必须 `private: true`、发布包不能当根；主包 2026-12-13 起**不在** workspaces 里，见 plan 191） |

> ⭐ 完整对照表见 [`packages/README.md`](../../packages/README.md)。

## 1. 为什么需要这份字典

历史原因，ClawDao 在不同层之间使用了同一实体的不同名称（典型例子：`memory` / `memories` / `Memory` / `MemoryStore` / `memv2` / `MemoryRecord` / `MemoryV2Record` 全部指代同一概念的某个子集）。这种命名漂移在三个层面造成实际损害：

1. **新人理解成本高。** 看到 `MemoryStore.addMemory` 和 `memoryManager.add` 不知道是否要调用同一个。
2. **重构危险。** 重命名时容易遗漏变体，留下“死代码”或“影子调用”。
3. **跨层追踪困难。** 从 UI 的中文标签“记忆” → service 调用 → DB 表 → Rust 结构体，本应是一条直链，目前是迷宫。

字典锁定 **每个实体一个规范英文名 + 一个规范中文名**；变体要么收敛到规范名，要么被显式标记为“已废弃别名（迁移用）”。

---

## 2. 命名规范（MVC 视角）

每一层都使用规范英文名。**绝对禁止给同一实体在跨层链路里换英文名或加后缀。**

| 层 | 命名风格 | 示例 |
|---|---|---|
| UI 组件 / 标签 | i18n key 用 `camelCase` 完整英文，值用中文 | `memory.title = "记忆管理"` |
| 渲染端 service / TS 模块 | `camelCase` 单数，与字典一致 | `services/memory/`, `memoryManager` |
| Bun 侧进程（HTTP API） | URL 路径用复数（REST 风格）但 schema 字段用单数 | `/api/llm/chat`、`/api/cron/register` |
| Tauri 命令 | `snake_case`，**带实体短前缀**（如 `memv2_*`、`kb_*`）但**与字典中规范名同源** | `memv2_upsert`、`kb_create` |
| Rust struct | `PascalCase`，**单数**，**与字典规范名严格一致**（可加 `Record` 后缀表示 DB 记录） | `MemoryV2Record`、`KnowledgeBaseRecord` |
| 数据库表 | `snake_case` **复数** | `memories_v2`、`knowledge_bases` |
| DB 字段 | `snake_case` | `scope_owner`、`content` |
| JSON over Tauri | `camelCase`（serde `rename_all = "camelCase"`） | `scopeOwner`、`createdAt` |
| 文档 / 计划 | 规范中文名，必要时附英文 | “记忆（memory）系统 v2 重构” |

> **唯一允许的例外：** 表名复数（DB 约定）、URL 路径复数（REST 约定）、Rust struct 加 `Record` 后缀（DB 记录约定）。其它任何位置都必须用单数规范名。

---

## 3. 实体字典

按字典规范英文名（**单数**）字母升序。每个实体给出：**规范中文名 / 规范英文名 / 变体 / 跨层映射 / 备注**。

### 3.1 数字人（avatar / realAvatar）

| 字段 | 值 |
|---|---|
| 规范中文名 | 数字人（真）/ 头像（普通） |
| 规范英文名（普通） | `avatar` |
| 规范英文名（真数字人） | `realAvatar` |
| 跨层映射 | UI: `AvatarPanel`、TS: `services/avatar/`、`realAvatarService.ts`、Tauri: `start_real_avatar_service`、DB: `real_avatar_models`、Struct: `RealAvatarModelRecord` |
| 变体（已废弃/迁移中） | `digitalHuman` ❌、`virtualAvatar` ❌ |
| 备注 | “真数字人”指对接外部模型（Duix 等）的，“头像”指简单贴图。`RealAvatarModelRecord` 即规范。**v1.0.27 起 VRM / Live2D 路径移除**（见 3.47 / 3.48 / 3.49），替换为 B2 真实视频输出（LiveAct 单图驱动）。 |

> **v1.0.27 切换说明**：本条目沿用至 v1.0.22（含）；自 v1.0.27 起，`AvatarPanel` (VRM/Live2D) 不再是数字人主路径，真实视频输出（见 3.50）成为唯一主路径。旧 VRM/Live2D 资产文件、preset 资源、4 段 demo 链接全量清除；lipSync 抽象（见 3.50 备注）保留并复用。

### 3.2 智能体（agent）

| 字段 | 值 |
|---|---|
| 规范中文名 | 智能体（外部可执行进程） / Agent（市场中的条目） |
| 规范英文名 | `agent` |
| 跨层映射 | UI: `AgentHub`、TS: `services/agentHub/`、`AgentHub` Slice、marketplace.ts、registryLoader.ts、Tauri: `spawn_agent`、`list_agents`、DB: `agents`、`agent_presets`、Struct: `AgentRecord`、`AgentPresetRecord` |
| 变体（已废弃） | `agentInstance` ❌（应用 `InstanceRecord`）、`externalAgent` ❌（直接 `agent`） |
| 备注 | `AgentRecord` = 数据库条目；`InstanceRecord` = 进程实例（`agents` 表之外的子进程状态）。两者**不是同一实体**，不要混用。 |

### 3.3 字节切块（chunk）

| 字段 | 值 |
|---|---|
| 规范中文名 | 知识库分块 / 文档切片 |
| 规范英文名 | `chunk` |
| 跨层映射 | TS: `services/knowledgeBase/chunker.ts`、`KnowledgeChunkRecord`、Tauri: `kb_search` 等、DB: `knowledge_chunks` |
| 备注 | 单个文档被切分后的向量检索单位。 |

### 3.4 命令 / 命令面板（command / command palette）

| 字段 | 值 |
|---|---|
| 规范中文名 | 命令 / 命令面板 |
| 规范英文名 | `command` |
| 跨层映射 | TS: `services/commandPalette/`（如存在）、Tauri: `app_*`、`system_*` 业务命令、Struct: 命令参数 struct |
| 备注 | **不要**和 Tauri 的 `#[command]` 宏同名实体混淆。字典中“command”指业务命令；Tauri 宏是 Rust 实现细节。 |

### 3.5 角色卡（character / characterCard）

| 字段 | 值 |
|---|---|
| 规范中文名 | 角色卡 / 角色 |
| 规范英文名 | `character` |
| 跨层映射 | UI: `CharacterSettingsModal`、`ceo-chat.tsx`、TS: `services/character.ts`、`characterEmployee.ts`、i18n: `character.*` |
| 备注 | `CharacterCard` = 单条角色卡数据；`character` 是抽象实体名。`EmployeeRecord` 是 `CharacterCard` 的运行时实例化。 |

### 3.6 会话（session）

| 字段 | 值 |
|---|---|
| 规范中文名 | 会话 |
| 规范英文名 | `session` |
| 跨层映射 | UI: `SessionPanel`、TS: `sessionSlice.ts`、`AgentSession`、Tauri: `session_*`、Struct: `SessionRecord`、DB: `sessions`、Bun: `clawdao:ceo`、`clawdao:employee:<id>` 主题 |
| 备注 | 一个 CEO 会话 = 一个 Employee 会话。`SessionHookContext` 是会话钩子上下文。 |

### 3.7 上下文（context）

| 字段 | 值 |
|---|---|
| 规范中文名 | 上下文 |
| 规范英文名 | `context` |
| 跨层映射 | TS: `services/knowledgeBase/contextBuilder.ts`、`getMemoryContext`、types: `ScopeContext`、`MemoryContextOptions`、`RetrievalContext` |
| 备注 | 复合概念，至少包含 KB 上下文、记忆上下文、路由上下文。各自有 `*Context` 类型，但**实体名都是 `context`**。 |

### 3.8 草稿本（scratchpad）

| 字段 | 值 |
|---|---|
| 规范中文名 | 草稿本 |
| 规范英文名 | `scratchpad` |
| 跨层映射 | TS: `Scratchpad`、`memoryManager.getScratchpad/updateScratchpad`、Tauri: `scratchpad_upsert/get`、DB: `scratchpad_v2`（v2）、`scratchpad`（v1）、Struct: `ScratchpadRecord` |
| 备注 | 短期工作记忆，是 `MemoryScope` 下的子实体。 |

### 3.9 数字人（digitalHuman）→ 已合并到 3.1 avatar

> 字典 v1.0 起，`digitalHuman` 是 `realAvatar` 的废弃别名。

### 3.10 员工（employee）

| 字段 | 值 |
|---|---|
| 规范中文名 | 员工 / Employee |
| 规范英文名 | `employee` |
| 跨层映射 | UI: `employee-tab`、TS: `services/characterEmployee.ts`、Tauri: `employee_create/list/get/update/delete`、DB: `employees`、Struct: `EmployeeRecord` |
| 备注 | `Employee` = `CharacterCard` + 运行时绑定。**不要**用 `agent` 替代（agent 指外部进程）。**v1.0.24 起进入 A4 自演化阶段**（见 3.51 attemptState / 3.52 promotion），员工行为由 `attemptState` 引擎驱动，不再是固定 prompt。 |

### 3.11 情节记忆（episode）

| 字段 | 值 |
|---|---|
| 规范中文名 | 情节记忆 / 情节 |
| 规范英文名 | `episode` |
| 跨层映射 | TS: `Episode`、`RetrievedEpisodeItem`、Tauri: `episode_upsert/list_by_session/delete`、DB: `episodes_v2`（v2）、Struct: `EpisodeRecord` |
| 备注 | 记忆的子实体，绑定到 `session_id`。`v2` 标记和 `MemoryV2Record` 对齐。 |

### 3.12 提取队列（extractionQueue）

| 字段 | 值 |
|---|---|
| 规范中文名 | 记忆提取队列 |
| 规范英文名 | `extractionQueue` |
| 跨层映射 | Tauri: `extraction_enqueue/list_pending/set_status`、DB: `extraction_queue`、Struct: `ExtractionQueueRecord` |
| 备注 | 内部记忆处理流水线的暂存表。 |

### 3.13 文件 / 文件系统（file / fs）

| 字段 | 值 |
|---|---|
| 规范中文名 | 文件 / 文件系统 |
| 规范英文名 | `file` / `fs`（仅在 `fs.rs` 模块名时使用） |
| 跨层映射 | Tauri: `path_exists`、`read_text_file`、`write_text_file`、`list_directory`、TS: `services/file_*`、openFile.ts |
| 备注 | 文件读写命令在 Tauri 层有 `fs_*` 模块名，但**命令名不强制带 `file_` 前缀**。`fs` 仅出现在 Rust 模块名中。 |

### 3.14 知识库（knowledgeBase）

| 字段 | 值 |
|---|---|
| 规范中文名 | 知识库 |
| 规范英文名 | `knowledgeBase`（camelCase）/ `knowledge_base`（snake_case） |
| 跨层映射 | UI: `KnowledgeBase` 组件、TS: `services/knowledgeBase/`、`knowledgeBaseSlice`、Tauri 命令: `kb_*`、Struct: `KnowledgeBaseRecord`、DB: `knowledge_bases` |
| 变体（已废弃） | `kb_*` 之外的 `knowledge_base_*` 命令 ❌ |
| 备注 | **Tauri 命令前缀用 `kb_*`（已锁定）**。但**不要扩散**——所有 Rust struct、TS 类型、UI 标签都必须是完整名 `knowledgeBase`。`kb` 仅在 Tauri 命令名中出现。 |

### 3.15 LLM / 模型调用（llm / chat）

| 字段 | 值 |
|---|---|
| 规范中文名 | 大模型调用 |
| 规范英文名 | `llm` / `chat` |
| 跨层映射 | UI: ModelTab、TS: `services/llm/`（`client.ts` / `chat.ts` / `dispatch.ts`）、Bun: `/api/llm/chat`、`/api/llm/providers`、Tauri: `llm_*` |
| 备注 | `llm` = 后端抽象名；`chat` = 单次调用。`ChatOptions`、`ChatResult`、`ChatMessage` 等类型名沿用。**v1.2（plan 037）**：`services/llm/` 是 LLM 域唯一目录（barrel 出口 `index.ts`）；`dispatch.ts` 的 `llmComplete` / `llmEmbed` 是 useCase 驱动调用的唯一入口；`llmGateway` ❌ 已改名 `llmClient`（避免与 `imGateway` / `piGateway` 废弃名碰撞）。 |

### 3.16 市场（marketplace）

| 字段 | 值 |
|---|---|
| 规范中文名 | 市场 / Agent 市场 |
| 规范英文名 | `marketplace` |
| 跨层映射 | UI: `Marketplace` 组件、TS: `services/marketplace.ts`、`MarketplaceAPI`、`marketplaceSlice` |
| 备注 | 仅指 Agent 市场和技能市场。`market` 不单独使用。 |

### 3.17 记忆（memory） ⭐ 重点

| 字段 | 值 |
|---|---|
| 规范中文名 | 记忆 |
| 规范英文名 | `memory`（**永远是单数**） |
| 跨层映射（**MVC 链路全用单数**） | UI: `memory` i18n key、TS: `services/memory/`、`memoryManager` 单例、`Memory`、`MemoryType`、`MemoryScope`、Tauri: `memv2_*`（前缀锁死 `memv2_` 不可改）、Struct: `MemoryV2Record`（v2）、`MemoryRecord`（v1 旧）、DB: `memories_v2`（表名复数）、JSON: `memory` |
| 变体（**必须收敛**） | `memories` ❌ → 改 `memory`（v1 `services/memories.ts` 模块名是历史包袱，新代码导入应改 `services/memory/manager.ts`）；`memory_sys` ❌ → 改 `memory`；`MemoryMgmt` ❌ → 改 `memory` |
| 备注 | **本字典的核心示例。** 用户原话：“记忆系统、记忆管理系统都是 memory，不是 memory_sys”。**全栈链路上任何字段、类型、文件名（除 `services/memories.ts` 历史文件名）、变量、表名 JSON 字段都用单数 `memory`**。v1/v2 通过 `V2Record` / `_v2` 后缀区分版本，**不是**通过 `Memories` / `Memorys` 之类拼写区分。⚠️ **记忆 ↔ 知识库链接**（`memory_kb_links`，命令前缀 `mklink_`）：失效清理由 sidecar `mklink_verify` / `mklink_verify_all` **逐条**负责（`commands/kb-link-verify.ts`，cron `kb-link-verify` 每 6 小时）—— ⚠️ **不许**用 `mklink_delete_for_memory` 做失效清理（那是按 `memory_id` 删**全部**链接，会把活链一起删掉）；⚠️ `kbSourceIds` 只存 **kbId**（`string[]`），反查文档必须 JOIN `memory_kb_links`。 |

### 3.18 通知（notification）

| 字段 | 值 |
|---|---|
| 规范中文名 | 通知 |
| 规范英文名 | `notification` |
| 跨层映射 | TS: `services/notification.ts`、Tauri: `notification_*` |
| 备注 | 桌面通知、托盘通知统一为 `notification`。 |

### 3.19 组织（org / organization）

| 字段 | 值 |
|---|---|
| 规范中文名 | 组织 / 部门 / 团队 |
| 规范英文名 | `org`（**默认**）/ `organization`（仅在 Rust struct 完整名时） |
| 跨层映射 | UI: `org-editor` 组件、TS: `orgs/`、Tauri: `org_*`、`OrganizationRecord`、DB: `organizations`、`org_members`、`teams`、`org_edges`、`org_canvas_*` |
| 备注 | `org_*` 是前缀系列；`organization` 仅作为 `*Record` 完整名出现。 |

### 3.20 提供商 / 模型注册（provider / model）

| 字段 | 值 |
|---|---|
| 规范中文名 | 模型提供商 / 模型 |
| 规范英文名 | `provider`（提供商）/ `model`（具体模型） |
| 跨层映射 | TS: `services/llm/catalog.ts`（`ModelEntry`）、`services/llm/resolver.ts`（`resolveModelConfig`）、`services/llm/providerAuth.ts`（凭证，见 3.70）、Bun: `/api/llm/providers`、`/api/providers/sync` |
| 变体（已废弃/已删除） | `providerResolver.ts` ❌（v1.2 删除：`resolveProvider` 是 `resolveModelConfig` 的重复实现，零生产调用）、`promptModel.ts` ❌（v1.2 删除，零生产调用）、`modelRegistry.ts` ❌ → `providerAuth.ts`、`modelCatalog.ts` ❌ → `services/llm/catalog.ts`、`piIdForDisplayName` ❌ → `providerIdFromDisplayName` |
| 备注 | 不要混用。`ProviderConfig` 是提供商配置；`ModelEntry` 是单个模型。**v1.2（plan 037-C）**：LLM 域纯逻辑全部收进 `services/llm/`，文件名不再重复 model/llm 前缀；选择态字段用 `activeModelIds` / `activeModelByCapability`（`activeEntryIds` ❌）。 |

### 3.21 角色 / 权限（role / capability）

| 字段 | 值 |
|---|---|
| 规范中文名 | 角色 / 能力 |
| 规范英文名 | `role`（业务角色）/ `capability`（能力） |
| 跨层映射 | TS: `services/capabilities.ts`、Tauri: `*_capabilities` 字段 |
| 备注 | `role` = 人/员工的角色；`capability` = 该角色可执行的能力。**不是同一实体。** |

### 3.22 场景（scene）

| 字段 | 值 |
|---|---|
| 规范中文名 | 场景 |
| 规范英文名 | `scene` |
| 跨层映射 | UI: `SceneSettings`、TS: `services/sceneComposer.ts`、Tauri: `scene_*`、DB: `scenes`、Struct: `SceneRecord` |
| 备注 | 与 `stage`（舞台）区分——`scene` = 业务场景配置；`stage` = 运行时舞台。 |

### 3.23 计划任务 / 定时任务（cron / scheduledTask）

| 字段 | 值 |
|---|---|
| 规范中文名 | 定时任务 / 计划任务 |
| 规范英文名 | `scheduledTask`（**默认/规范**）/ `cron`（**仅在 Bun 侧进程 URL 和主题名中使用**） |
| 跨层映射 | UI: 任务中心 → 定时任务、TS: `services/cronRegistrationService.ts`、`services/cron/`、Tauri: `scheduled_task_*`、DB: `scheduled_tasks`、`task_executions`、Struct: `ScheduledTaskRecord`、`TaskExecutionRecord`、Bun: `/api/cron/*` 路径、`cron:task:due` 主题 |
| 备注 | **本字典的第二个核心示例。** 用户将“cron / 定时任务 / 计划任务”统一为 `scheduledTask`；`cron` 仅在 Bun 侧进程（HTTP URL 路径、bus 主题、变量名 `cronService`）作为**协议级短名**保留。Rust struct、TS 类型、DB 表都用完整名 `scheduledTask`。 |

### 3.24 会话（session）→ 见 3.6

### 3.25 设置（settings）

| 字段 | 值 |
|---|---|
| 规范中文名 | 设置 |
| 规范英文名 | `settings` |
| 跨层映射 | UI: `SettingsPanel`、TS: `settingsSlice.ts`、`services/settings.ts`、Tauri: `*_settings` |
| 备注 | 仅复数。 |

### 3.26 技能（skill） ⭐ 重点

| 字段 | 值 |
|---|---|
| 规范中文名 | 技能 |
| 规范英文名 | `skill`（**单数**） |
| 跨层映射 | UI: i18n `skills` 段、TS: `services/skillRegistry.ts`（**单数**）、`services/skills/`（**复数目录**）、`userSkillService.ts`、Tauri: `load_user_skills`、`read_user_skill`、Struct: `SkillFile`、DB: 无（文件存储） |
| 变体（必须收敛） | `skills` 在 TS 模块名中（`services/skillRegistry.ts` 已是单数，**OK**；`services/skills/` 目录名是复数但内部文件名 `file_read.ts` 等是单数工具，**OK**）；Tauri 命令中**混合** `load_user_skills` / `read_user_skill`——`load_user_skills` 应改为 `load_user_skill_files` 或保留但加注释 |
| 备注 | `skill` = 单个技能；`skills` = 集合（URL 路径、目录名）。**实体名是单数 `skill`**。Tauri 命令命名建议**统一为 `*_skill_*` 风格**：把 `load_user_skills` → `load_user_skill_files`、`install_user_skill` 保持不变。 |

### 3.27 切片（slice）

| 字段 | 值 |
|---|---|
| 规范中文名 | Redux 切片 |
| 规范英文名 | `slice`（Redux Toolkit 概念） |
| 跨层映射 | TS: `store/slices/*`、`store/*Slice.ts` |
| 备注 | 仅用于 Redux Toolkit 的 `createSlice` 概念。**不是业务实体**，仅是代码组织名。 |

### 3.28 阶段 / 舞台（stage）

| 字段 | 值 |
|---|---|
| 规范中文名 | 舞台 |
| 规范英文名 | `stage` |
| 跨层映射 | UI: `main-stage.tsx`、TS: `stage/services/`、`stage/components/`、Tauri: `stage_*`、DB: `stages`、Struct: `StageRecord` |
| 备注 | 与 `scene` 区分——`stage` = 运行时舞台；`scene` = 业务场景。**v1.0.25 起进入 B2 真实视频输出阶段**（见 3.50），`stage` 不再渲染 VRM/Live2D 模型，而是订阅 liveact-server 的实时视频流（见 3.48 / 3.49）。 |

### 3.29 任务（task） ⭐ 重点

| 字段 | 值 |
|---|---|
| 规范中文名 | 任务（**有三个子实体，见下表**） |
| 规范英文名 | `task`（**单数**） |
| 子实体 | 见 3.29.1 / 3.29.2 / 3.29.3 |
| 备注 | “任务”在 ClawDao 中至少指三种概念，**必须区分**。 |

#### 3.29.1 任务（轻量 / 渲染端） = `task`

| 字段 | 值 |
|---|---|
| 规范中文名 | 任务（轻量） |
| 规范英文名 | `task` |
| 跨层映射 | TS: `services/tasks/store.ts`、`taskStore`、`Task`、`TaskStatus`（`pending/in_progress/completed`） |
| 备注 | localStorage 存储的简单待办任务，**仅渲染端**。不要与 LocalAiTask 混用。 |

#### 3.29.2 任务（AI 异步） = `localAiTask`

| 字段 | 值 |
|---|---|
| 规范中文名 | AI 异步任务 |
| 规范英文名 | `localAiTask` |
| 跨层映射 | TS: `services/task.ts`、`LocalAiTask`、`TaskBizType`、Tauri: `task_*`（`submit_task` 等）、Struct: `LocalAiTask`、`TaskRecord`、DB: `tasks` |
| 备注 | Tauri DB 存储的长时 AI 任务。`TaskRecord` 内部 = `LocalAiTask` 的持久化形式。 |

#### 3.29.3 计划任务 / 定时任务 = `scheduledTask`

→ 见 3.23。**`scheduledTask` 是 `task` 的子实体，不与 `localAiTask` 混用。**

### 3.30 团队（team）

| 字段 | 值 |
|---|---|
| 规范中文名 | 团队 |
| 规范英文名 | `team` |
| 跨层映射 | Tauri: `team_*`、DB: `teams`、Struct: `TeamRecord` |
| 备注 | 与 `org`、`agent` 区分。 |

### 3.31 遥测（telemetry）

| 字段 | 值 |
|---|---|
| 规范中文名 | 遥测 |
| 规范英文名 | `telemetry` |
| 跨层映射 | TS: `services/telemetry.ts`、Tauri: `telemetry_*`、DB: `telemetry`、Struct: `TelemetryRecord` |
| 备注 | 应用埋点。仅复数（不可数概念）。 |

### 3.32 工具（tool）

| 字段 | 值 |
|---|---|
| 规范中文名 | 工具 |
| 规范英文名 | `tool` |
| 跨层映射 | TS: `ToolDefinition`、`ToolExecuteFn`、`services/skills/*Tool`、Bun: `tool-registry.ts` |
| 备注 | AI 函数调用的最小单元。`ToolDefinition` 是其类型名。 |

### 3.33 事务（transaction）→ 用 task 3.29

### 3.34 转向 / 转写（turn）

| 字段 | 值 |
|---|---|
| 规范中文名 | 对话轮次 |
| 规范英文名 | `turn` |
| 跨层映射 | Tauri: `turn_*`、DB: `turns`、Struct: `TurnRecord` |
| 备注 | 用户↔LLM 一次交互为一轮。 |

### 3.35 TTS / 语音合成（tts）

| 字段 | 值 |
|---|---|
| 规范中文名 | 语音合成 |
| 规范英文名 | `tts` |
| 跨层映射 | TS: `services/tts.ts`、`TtsExecutor`、Tauri: `tts_*`、DB: `tts_history`、Struct: `TtsHistoryRecord` |
| 备注 | `voice` 包含 `tts` + `asr`，是更上层的概念。`tts` 是子实体。 |

### 3.36 虚拟形象（virtualAvatar）→ 已合并到 3.1 avatar

### 3.37 语音（voice）

| 字段 | 值 |
|---|---|
| 规范中文名 | 语音 |
| 规范英文名 | `voice` |
| 跨层映射 | UI: `voice` 面板、TS: `services/voice/`、`voiceLibrary.ts`、Tauri: `voice_*`、DB: `voice_entries`、Struct: `VoiceEntryRecord` |
| 备注 | 包含 `tts` + `asr` + 音色库。 |

### 3.38 工作区（workspace）

| 字段 | 值 |
|---|---|
| 规范中文名 | 工作区 |
| 规范英文名 | `workspace` |
| 跨层映射 | TS: `services/memory/workspace.ts`、`workspaceTemplates.ts`、`MEMORY_TEMPLATE`、`SOUL_TEMPLATE`、`USER_TEMPLATE`、Tauri: `workspace_*`、DB: 无（文件） |
| 备注 | 每个 Employee 拥有 `MEMORY.md` / `SOUL.md` / `USER.md` 三个文件，统称工作区。 |

### 3.39 IM 网关（imGateway）

| 字段 | 值 |
|---|---|
| 规范中文名 | IM 网关（即时通讯网关） |
| 规范英文名 | `imGateway`（**默认**）/ `imChannel`（仅当指代“渠道”时） |
| 跨层映射 | UI: `imChannel/`、TS: `services/imChannel/`、`imReplyService.ts`、`imSessionService.ts`、`imGatewaySlice`、Tauri: `im_gateway_*`、Struct: 见 im 域 |
| 备注 | `imGateway` = 网关主体；`imChannel` = 一个渠道（飞书/钉钉/微信）；`imReply` = 单次回复；`imSession` = IM 中的会话。**四个相关但不同的实体**。 |

### 3.40 MCP（mcp）

| 字段 | 值 |
|---|---|
| 规范中文名 | 模型上下文协议 |
| 规范英文名 | `mcp` |
| 跨层映射 | TS: `services/mcp/`、Tauri: `mcp_*`、Bun: `/api/mcp/tools` |
| 备注 | Model Context Protocol 缩写，全小写。 |

### 3.41 嵌入式代理服务（agentServer） ⭐ plan 006 核心

| 字段 | 值 |
|---|---|
| 规范中文名 | 嵌入式代理服务 / Agent 服务 |
| 规范英文名 | `agentServer`（camelCase）/ `agent-server`（kebab-case，仅文件名 / 资源目录） |
| 跨层映射 | Rust: `services::embedded::AgentServerService`、Tauri 命令: `gateway_start` / `gateway_stop` / `gateway_status` / `gateway_get_token` / `gateway_get_status` / `gateway_restart`、Bun: `<resource>/embedded/agent-server/src/launcher.ts` → `/api/ceo/prompt` 等 |
| 资源路径 | `packages/clawdao/{bin,deps,vendors,src,manifest.json}` |
| 端口 | 18790（`manifest.ports.default`，同时通过 `manifest.env.PORT` 注入） |
| 变体（已废弃，**必须收敛**） | `piGateway` ❌ → 改 `agentServer`；`pi-gateway` ❌ → 改 `agent-server`（资源路径、文件名）；`pi_gateway_*` ❌ → 改 **`gateway_*`**（**v1.0.33 fix-21 已完成**，见下方备注）；`openclaw-runtime` ❌ → 已整体并入 `agent-server/vendors/openclaw/`；`openclaw` ❌（作为独立 service 时） → 改 `agentServer` |
| 备注 | **本字典 v1.1 新增的核心条目。** 计划 006 合并了此前的 `pi-gateway`（Bun 侧 Hono + Pi runtime）与 `openclaw-runtime`（Node 侧 openclaw + @proj-airi/server-runtime）两个独立 sidecar。Pi 自身已支撑 chat/agent/mcp/embeddings/sessions 全部功能，所以现在只有一个 Bun 嵌入式服务，openclaw npm 包以 `vendor` 角色存在（见 §3.43）。Rust struct 命名、目录名、manifest 字段、文档全部用 `agentServer` / `agent-server`。<br>⭐⭐ **Tauri 命令前缀是 `gateway_*` 而不是 `agent_server_*`**（v1.0.33 fix-21 定案，**推翻了本字典 v1.2 写的 P1 行动项**）：<br>① **为什么不是 `agent_server_*`**：那条 P1 写于 2026-08-21（plan 006 时代）。此后 **plan 076** 把产品面整体翻成 gateway —— CLI 正式命令 `clawdao gateway start`、前端入口 `getGatewayUrl()`、端口常量 `PROD_GATEWAY_PORT` ⇒ **产品面已全面叫 gateway**。再把命令前缀叫 `agent_server_`，反而会与**只存在于 Rust / manifest 层**的 `agent-server` **实体名**错位（前端 `services/adapters/agent-server.ts` 指的是**另一层**：会话传输适配器）。<br>② **为什么不叫 `pi_gateway_*`**：`pi_` 是**已登记的废弃旧名**（§3.45 原文：「`pi-gateway` 在 v1.0.4 时代仅做 AI 模型路由」），**不带任何语义** ⇒ 违反 §2「绝对禁止给同一实体在跨层链路里换英文名或加后缀」+ 用户「不能出现组件或功能名称」的要求。<br>③ **改名清单**（fix-21）：8 条命令 `pi_gateway_*` → `gateway_*`；类型 `PiGatewayInfo`/`PiGatewayStartResult`/`PiGatewayService`/`PiGatewayWs`/`PiGatewayCard` → `Gateway*`；文件 `commands/pi-gateway.ts` → `commands/gateway.ts`、`commands/pi_gateway.rs` → `commands/gateway.rs`、`PiGatewayCard.tsx` → `GatewayCard.tsx`、`adapters/pi.ts` → `adapters/employeeAdapter.ts`（`PiEmployeeAdapter` → `EmployeeAdapter`）。<br>④ **⚠️ 边界**：`agent_server` / `agent-server` **仍**是 **Rust / manifest 层的实体名**（`AgentServerService` / `manifest.json` 的 `name`）；`gateway_*` 是**命令前缀**。两者**分层不同，不是同一个东西**，不要混用。 |

### 3.42 嵌入式服务（embeddedService）

| 字段 | 值 |
|---|---|
| 规范中文名 | 嵌入式服务 |
| 规范英文名 | `embeddedService`（camelCase）/ `embedded-service`（kebab-case，仅目录名） |
| 跨层映射 | 资源根: `apps/desktop/src-tauri/resources/embedded/`、Rust: `services::embedded::{AgentServerService, ServiceManifest, ServiceRegistry}`、Bun: `<resource>/embedded/<name>/`、Tauri: `services` 命令族（`add_service` / `remove_service` / `list_services` / `start_service` 等） |
| 变体（已废弃） | `bundledService` ❌、`bundled-service` ❌、`sidecar` ❌（仅在指代 `agent-server` 旧实现时用） |
| 备注 | 一个 `embeddedService` = 一个 `resources/embedded/<name>/manifest.json` 描述的 Bun 进程 + 它声明的 `vendors[]` + 它声明的 `bin/` 运行时。**当前只有一个实例：`agentServer`**（见 §3.41）。添加第二个服务（如 `vision-worker`）只需新建 `resources/embedded/vision-worker/` + 写 `manifest.json`，**零 Rust / 配置改动**。<br>**快速入门**：[docs/guides/embedded-services-overview.md](../guides/embedded-services-overview.md)（`setup-embedded-services` 名字直义 + 全部后端服务清单）。 |

### 3.43 第三方供应商包（vendor） ⭐ plan 006 新增

| 字段 | 值 |
|---|---|
| 规范中文名 | 第三方供应商包 / 嵌入式服务依赖的第三方 npm 包 |
| 规范英文名 | `vendor`（camelCase）/ `vendor`（目录名 kebab-case 同） |
| 跨层映射 | 资源路径: `apps/desktop/src-tauri/resources/embedded/<service>/vendors/<name>/`、版本钉: `vendors/<name>/.version`（一行 semver）、安装入口: `manifest.vendors: ["<name>"]`、Setup: `scripts/ci/setup-embedded-services.cjs` 的 `setupVendors()` |
| 变体（已废弃） | `thirdPartyPackage` ❌、`extension` ❌（与 openclaw 的 `extensions/` 子概念不同）、`plugin` ❌ |
| 备注 | vendor = embedded-service 自身不写、由 npm registry 拉、且被 vendored 进 `.app` 的代码包。区别于 §3.32 `tool`（AI 函数调用的最小单元）和 §3.26 `skill`（prompt + 工具的封装）。**当前唯一 vendor：`vendors/openclaw/`**（见 §3.44）。新增 vendor 步骤：(1) `mkdir vendors/<name>/`；(2) `echo "x.y.z" > vendors/<name>/.version`；(3) 在 `<service>/manifest.json` 加 `"vendors": ["<name>"]`。Build 时 setup-embedded-services.cjs 自动 `bun install --production` 到 `vendors/<name>/node_modules/`。 |

### 3.44 OpenClaw（openclaw）→ vendor

| 字段 | 值 |
|---|---|
| 规范中文名 | OpenClaw 多渠道 AI 网关 |
| 规范英文名 | `openclaw`（npm 包名） |
| 跨层映射 | 资源路径: `packages/clawdao/vendors/openclaw/`、npm: `openclaw@<version>`、版本钉: `vendors/openclaw/.version`、引用方: 由 `agent-server` 自身按需 `import`，**不**由 Rust 单独 spawn（plan 006 之后） |
| 备注 | **v1.1 起：`openclaw` 不再是独立 service，不再由 `apps/desktop/src-tauri/resources/openclaw-runtime/` 承载。** 它是 `agentServer` 的一个 vendor（§3.43）。在 plan 006 之前的代码里它作为 sidecar（`openclaw-runtime/openclaw.mjs`）由 `ServerRuntimeService` 启动；plan 006 起该 sidecar 整体废弃，相关 Tauri 命令（`server_runtime_*`）保留为 deprecated 转发。**TS 模块名 `services/adapters/openclaw.ts` 也属于同一收敛范围（plan 005 覆盖）**。 |

### 3.45 Pi 网关（piGateway）→ 已合并到 3.41 agentServer

| 字段 | 值 |
|---|---|
| 规范中文名 | Pi 网关（已废弃） |
| 规范英文名 | `piGateway` ❌（**v1.0.33 fix-21 起连 Tauri 命令名也不再允许**） |
| 跨层映射（旧） | 资源: `resources/pi-gateway/`（v1.0.4，已删除）、脚本: `setup-pi-gateway-runtime.cjs` / `setup-openclaw-runtime.cjs`（**v1.1.1 已删除**）、Tauri 命令: `pi_gateway_*`（**v1.0.33 fix-21 已改为 `gateway_*`**） |
| 备注 | **v1.1 起 `piGateway` 是 `agentServer` 的废弃别名；v1.1.1 起 `setup-pi-gateway-runtime.cjs` 与 `setup-openclaw-runtime.cjs` 已被彻底删除**（不再保留 shim 转发）。名称漂移的根因：`pi-gateway` 在 v1.0.4 时代仅做 AI 模型路由（用户原话："`pi-gateway` 仅仅是 AI 模型路由？"），重构后它已经承担 chat/agent/mcp/bus 等全部 Pi Agent 能力，名称应改为 `agentServer`。<br>⭐⭐ **v1.0.33 fix-21 更新**：原先还留着「`pi-gateway` 仅允许出现在 Tauri 命令名 `pi_gateway_*` 1 个版本（renderer 兼容期）」这条豁免 ⇒ **该豁免已到期并作废**（兼容期早在 plan 076 W3/W4 就随「渲染端与 sidecar 同版本分发」结束了）⇒ 现在 **`pi_gateway_*` 在代码 / 文档里一律禁止**。<br>⚠️ **仍可出现 `pi` 前缀的地方（合法）**：指**真正的第三方 Pi SDK** 时（`@earendil-works/pi-coding-agent` / `pi-ai`）—— 例如 `packages/clawdao/src/server/pi-runtime.ts`、`pi-chat.ts`、`pi-chat-utils.ts`，以及前端 `services/pi/` 目录。**判据：这个 `pi` 指的是第三方 SDK，还是我们自己？** 指 SDK ⇒ 合法；指我们自己 ⇒ 违规。 |

### 3.46 嵌入式运行时（embeddedRuntime）

| 字段 | 值 |
|---|---|
| 规范中文名 | 嵌入式运行时（Bun / Node） |
| 规范英文名 | `embeddedRuntime`（camelCase）/ `embedded-runtime`（kebab-case） |
| 跨层映射 | 资源: `<service>/bin/bun`（macOS/Linux）、`<service>/bin/bun.exe`（Windows）、Rust: `embedded.rs::resolve_bin`、Setup: `setup-embedded-services.cjs::setupBun` |
| 变体（已废弃） | `node` ❌（plan 006 "Bun only — no Node"）、`nodeRuntime` ❌、`runtime` ❌（无修饰词的 `runtime` 太通用） |
| 备注 | 计划 006 起 ClawDao **只支持 Bun** 作为嵌入式运行时，**完全废弃 Node**。`bin/bun` 跨平台由 manifest 的 `platforms.<os>.bin` 字段声明（`bin/bun` on darwin/linux, `bin/bun.exe` on win32），setup-embedded-services.cjs 在 build 阶段下载匹配当前 host 平台 / 架构的 Bun。Setup 脚本会清理错平台的旧二进制以避免被 Tauri 一起打包。 |

---

### 3.47 老板页（bossPage）

| 字段 | 值 |
|---|---|
| 规范中文名 | 老板页 |
| 规范英文名 | `bossPage` |
| 跨层映射 | UI: `BossPage/`（前 CEO chat）、TS: `services/boss/`、Tauri: `boss_*`、DB: `boss_events`、Struct: `BossEventRecord` |
| 变体（已废弃/迁移中） | `ceoChat` ❌（v1.0.13 原名，v1.0.24 改名）、`ceo-chat` ❌、`CEO` ❌ |
| 备注 | v1.0.13 的 `CeoChatPage` 在 v1.0.24 改名为 `BossPage`（"老板"页）。保留 CEO 主动规划功能 + 加 A4 review 面板（见 3.51 / 3.52）。路径迁移用 codemod 批量替换。 |

### 3.48 LiveAct（liveAct）

| 字段 | 值 |
|---|---|
| 规范中文名 | LiveAct 真实视频模型 |
| 规范英文名 | `liveAct`（camelCase）/ `liveact-server`（kebab-case，**仅指服务部署**） |
| 跨层映射 | liveact-server 端（Python + PyTorch）、ClawDao gRPC client: `apps/desktop/src-tauri/src/services/liveact_client.rs`、TS 包装: `services/liveact/liveactClient.ts` |
| 变体（已废弃） | `LivePortrait` ❌（同类不同实现，不直接采用）、`sadtalker` ❌、`musetalk` ❌（v1.0.15 4 模型选择器，**v1.0.25 起合并为 liveact**） |
| 备注 | B2 真实视频输出（v1.0.25）的默认 backend。接受单张参考图 + 驱动音频 → 实时视频流。基于 PyTorch + GPU。详见 docs/plans/v1/12-digital-employee-live-platform.md §3。 |

### 3.49 liveact-server（liveactServer）

| 字段 | 值 |
|---|---|
| 规范中文名 | liveact-server（LiveAct 推理服务） |
| 规范英文名 | `liveactServer`（camelCase）/ `liveact-server`（kebab-case） |
| 跨层映射 | 部署: `infra/docker/liveact-server.Dockerfile`、gRPC 端口: 50051、HTTP health: 8080、proto: 参考 [CyberVerse AvatarService](https://github.com/dsd2077/CyberVerse/blob/main/proto/avatar.proto) |
| 变体（已废弃） | `avatar-server` ❌、`face-anim-server` ❌ |
| 备注 | **用户自托管 Docker 容器**，不在 ClawDao 进程内嵌。ClawDao 通过 `LIVEACT_SERVER_URL` 配置连接（默认 `http://localhost:50051`）。启动延迟 5-10s（首次拉镜像）。客户机需 GPU：NVIDIA 8GB+ 或 Apple Silicon M1+。v1.0.27 之前作为 v1.0.22 AvatarPanel 的降级路径；v1.0.27 之后是**唯一主路径**。 |

### 3.50 真实视频输出（stageLiveOutput）

| 字段 | 值 |
|---|---|
| 规范中文名 | 真实视频输出（舞台实时视频） |
| 规范英文名 | `stageLiveOutput`（camelCase） |
| 跨层映射 | UI: `StagePanel/`、TS: `services/liveact/stageRenderer.ts`、Tauri command: `liveact_generate_stream`、Struct: `StageOutputFrame` |
| 变体（已废弃） | `vrm-render` ❌（v1.0.22）、`live2d-render` ❌（v1.0.22）、`avatar-output` ❌（太通用） |
| 备注 | v1.0.25 起的舞台主输出。视频流来源 = liveact-server 实时帧。**lipSync 抽象保留**：viseme 权重作为额外驱动信号送入 liveact-server。B2 不可达时 StagePanel 显示引导页（v1.0.27 之后），不**回退到 VRM/Live2D**。 |

### 3.51 attemptState（attemptState） ⭐ A4 核心

| 字段 | 值 |
|---|---|
| 规范中文名 | 员工尝试状态（attempt state） |
| 规范英文名 | `attemptState`（单数，camelCase） |
| 跨层映射 | TS: `AttemptState` / `AttemptEngine`、Rust: `apps/desktop/src-tauri/src/employee/attemptState.rs`、Tauri: `attempt_state_*`、DB: `attempt_states`、Struct: `AttemptStateRecord` |
| 子实体 | 见 3.51.1 / 3.51.2 / 3.51.3 |
| 备注 | A4 自演化（v1.0.24）核心数据结构。**4 步流程**：attempt → checkpoint → user review → promotion。每个 attempt 必须落库（durable writeback，AGENTS guardrails）。**遵守单 session-centered runtime**，**无并行执行**，**无 promotion 状态机**。 |

#### 3.51.1 promotionTier

| 字段 | 值 |
|---|---|
| 规范中文名 | 晋级档位 |
| 规范英文名 | `promotionTier`（camelCase） |
| 取值 | `micro`（auto review）/ `minor`（user_confirm review）/ `major`（admin_only review） |
| 备注 | 决定 requiredApprovalMode（见 3.51.3）。三档对齐是 A4 的核心安全闸。 |

#### 3.51.2 promotionState

| 字段 | 值 |
|---|---|
| 规范中文名 | 晋级状态 |
| 规范英文名 | `promotionState`（camelCase） |
| 取值 | `pending` / `approved` / `rejected` / `rolled_back` |
| 备注 | 终态保护：`approved` / `rejected` / `rolled_back` 后拒绝迟到更新。 |

#### 3.51.3 requiredApprovalMode

| 字段 | 值 |
|---|---|
| 规范中文名 | 所需审批模式 |
| 规范英文名 | `requiredApprovalMode`（camelCase） |
| 取值 | `auto` / `user_confirm` / `admin_only` |
| 备注 | 与 promotionTier 严格对齐：`micro` → `auto`、`minor` → `user_confirm`、`major` → `admin_only`。AGENTS guardrails 显式要求。 |

### 3.52 promotion（promotion）

| 字段 | 值 |
|---|---|
| 规范中文名 | 晋级记录 |
| 规范英文名 | `promotion`（单数） |
| 跨层映射 | TS: `PromotionRecord`、Rust: `attemptState.rs::Promotion`、DB: `promotion_records`、Struct: `PromotionRecord` |
| 备注 | 每次 attempt 通过 review 后生成一条 promotion 记录。**注意**：本实体指"晋级记录"（historical fact），与 3.51.2 promotionState（"状态"）不同——后者是字段，前者是记录。 |

### 3.53 录播（recording）

> **2026-08-13 更新（ADR-028）**：录播实现归 clawdao-live-studio；下表「跨层映射」中的 Rust/DB 路径不再在 ClawDao 主仓实施，产品术语与 workspace 约定不变。

| 字段 | 值 |
|---|---|
| 规范中文名 | 录播 / 录制会话 |
| 规范英文名 | `recording`（单数） |
| 跨层映射 | TS: `RecordingService`、Rust: `apps/desktop/src-tauri/src/recording/videoRecorder.rs`、Tauri: `recording_*`、DB: `recordings` / `recording_segments`、Struct: `RecordingRecord` |
| 变体（已废弃） | `livestream` ❌（保留给 v1.1+ C2 多端点）、`broadcast` ❌ |
| 备注 | C3 录播（v1.0.26）输出物 = mp4 + srt + json 三件套。**workspace 默认** = macOS `~/Movies/clawdao/recordings/`、Linux `~/Movies/clawdao/recordings/`、Windows `%USERPROFILE%\\Videos\\clawdao\\recordings\\`。**用户可配置**（settings UI `recording.workspace_path`）。**仅本地 file:// 分享**（OSS / S3 分享留到 v1.1+）。 |

### 3.54 直播工作区（liveWorkspace / recordingWorkspace）

> **2026-08-13 更新（ADR-028）**：workspace 管理实现归 clawdao-live-studio；路径约定（`~/Movies/clawdao/recordings/` 等）不变。

| 字段 | 值 |
|---|---|
| 规范中文名 | 直播工作区（C3 录播存储路径） |
| 规范英文名 | `liveWorkspace`（camelCase，**首选**）/ `recordingWorkspace`（camelCase，**语义更准确**） |
| 跨层映射 | TS: `services/recording/workspace.ts`、Rust: `recording/workspace.rs`、Tauri: `recording_workspace_*`、Settings: `recording.workspace_path` 字段 |
| 备注 | **优先用 `liveWorkspace`** 与产品定位（数字员工实时直播平台）一致；`recordingWorkspace` 作为兼容性别名保留 1 个版本。默认 `~/Movies/clawdao/recordings/`（Windows `%USERPROFILE%\\Videos\\clawdao\\recordings\\`）。v1.0.27 后**用户必须配置**（v1.0.26 有默认值，v1.0.27 改为强制）。 |

### 3.55 数字员工实时直播（digitalEmployeeLive） ⭐ 总体产品定位

| 字段 | 值 |
|---|---|
| 规范中文名 | 数字员工实时直播 |
| 规范英文名 | `digitalEmployeeLive`（camelCase） |
| 跨层映射 | 营销文案、文档标题、`STRATEGY.md §0` 一句话定位 |
| 变体（已废弃/迁移中） | `vtuber-stream` ❌、`avatar-broadcast` ❌、`live-streaming` ❌、`digitalHumanLive` ❌（与 entity 3.1 avatar 混淆） |
| 备注 | **v1.0.22 之后的产品总定位**。涵盖 A4 员工自演化 + B2 真实视频舞台 + C3 录播三个能力。STRATEGY.md §0 一句话定位升级为「本地优先的 AI Agent 容器运行时 + **数字员工实时直播平台**」。**不在 UI 中作为单独 component 出现**——是文档 / 营销 / 战略层概念。 |

---


### 3.56 项目（project） ⭐ v1.0.23 项目 Tab 重构

| 字段 | 值 |
|---|---|
| 规范中文名 | 项目 |
| 规范英文名 | `project`（camelCase，单数） |
| 复数（Redux / 列表语境） | `projects` |
| 跨层映射 | UI: `ProjectsPage`、`ProjectCard`、TS: `apps/project/types.ts`、Redux: `store/slices/project.slice.ts`（`projectReducer`、`selectActiveProjects`）、Tauri settings key: **不再使用**（v1.0.23 统一到 Redux projectSlice，废除旧的 `projectCwd`/`sessionProjects`/`projectRecents` 三个 Tauri Store key） |
| 资源路径（REST 风格） | `/api/v1/projects`（未来 Registry API）；**本地存储** = Redux `projectSlice`（localStorage key: `clawdao.projects.v1`） |
| 变体（已废弃/迁移中） | `projectCwd` ❌（已删除，v1.0.23 改为 projectSlice 中的 `activeProjectId`）、`sessionProjects` ❌（已删除，改为 `Session.projectId`）、`projectRecents` ❌（已删除，projectSlice 已包含全部项目列表） |
| 备注 | **核心原则：项目 = 文件夹**。一个项目就是一个本地目录（可以是 git clone 来的仓库，也可手工创建的空目录）。CEO 对话（`CeoChatSession.projectId`）和员工会话（`Session.projectId`）都通过 `projectId` 字段关联到项目。**所有操作统一经 Redux projectSlice，禁止直写 Tauri Store。** |


### 3.57 clawdao-live-studio（liveStudio） ⭐ v1.0.25/26 改归属（ADR-028）

| 字段 | 值 |
|---|---|
| 规范中文名 | 直播工作室（数字员工实时直播的独立应用） |
| 规范英文名 | `clawdao-live-studio`（repo / 包名）/ `liveStudio`（camelCase 代码引用） |
| 定位 | 独立应用（Project），拥有 **B2 舞台**（liveact client / WebCodecs 渲染 / StagePanel 完整 UI / liveact-server Dockerfile）+ **C3 录播**（录制引擎 / srt / workspace / RecordingsTab）；mp4/srt 合成消费 video-factory。ClawDao 消费但不拥有 |
| 跨层映射 | repo: `~/Documents/projects/Hub/clawdao-live-studio/`；CPP 协议: `.clawdao/project.json`（复用 video-factory 模板）；ClawDao 侧: 薄 StagePanel 壳 + RecordButton + RecordingsTab（消费其 HTTP API） |
| 命名消歧 | plan 27（27-service-separation-plan.md）的「项目 B 数字人直播工厂 (live-studio)」scope 是 agent-server 运行时抽离，**同名不同物**；自 ADR-028 起 `clawdao-live-studio` 专指舞台 + 录播，plan 27 原项目 B 改称 `clawdao-agent-server` |
| 备注 | 2026-08-13 ADR-028 设立。传输层 HTTP 起步（ADR-021 的 gRPC 对齐条款不再强制）。workspace 路径约定沿用 3.54。 |

### 3.58 持续目标（sessionGoal） ⭐ v1.0.26 B1

| 字段 | 值 |
|---|---|
| 规范中文名 | 持续目标 / 目标 |
| 规范英文名 | `sessionGoal`（camelCase，DB 投影 / TS 类型）/ `goal`（命令前缀、slice 名） |
| 跨层映射 | Rust: `apps/desktop/src-tauri/src/goal_store.rs`（`GoalStore` / `SessionGoal`）、Tauri: `create_goal` / `get_goal` / `list_goals` / `update_goal` / `pause_goal` / `resume_goal` / `update_goal_objective` / `clear_goal` / `account_goal_usage` 等、TS: `services/goal/`（`GoalService` / `GoalContinuation` / `GoalAccounting`）、Redux: `goalSlice`、UI: `components/GoalPanel/`、DB: `session_goals` |
| 变体（已废弃） | `taskGoal` ❌（与 task 实体混淆）、`longGoal` ❌ |
| 备注 | v1.0.26 B1（plan 29 / ADR-029）。6 态状态机 active / paused / blocked / usage_limited / budget_limited / complete；Agent 只能置 complete/blocked（带 `expectedGoalId` 乐观锁）。objective ≤ 4000 字符。 |

### 3.59 延续延迟（goalDeferral）

| 字段 | 值 |
|---|---|
| 规范中文名 | 延续延迟（暂停自动延续标记） |
| 规范英文名 | `goalDeferral`（camelCase） |
| 跨层映射 | Rust: `GoalStore::{has,set,clear}_deferral`、Tauri: `has_goal_deferral` / `set_goal_deferral` / `clear_goal_deferral`、DB: `goal_continuation_deferrals` |
| 备注 | 仅一张「标记表」——某 session 存在记录即表示用户暂停了自动延续；goal 本身保持 active。`clear_goal` 时连带清除。 |

### 3.60 目标引导（goalSteering）

| 字段 | 值 |
|---|---|
| 规范中文名 | 目标引导（steering 提示词） |
| 规范英文名 | `goalSteering`（camelCase） |
| 跨层映射 | TS: `services/goal/GoalSteering.ts`（`continuationPrompt` / `budgetLimitPrompt` / `objectiveUpdatedPrompt`） |
| 备注 | 注入 Agent 上下文的提示词模板。objective 一律视为用户数据：`<objective>` XML 包裹 + `escapeXml` 转义，禁止拼成裸指令。 |

### 3.61 任务清单（todoList / plan）

| 字段 | 值 |
|---|---|
| 规范中文名 | 任务清单 |
| 规范英文名 | `plan`（工具名 / slice 名 / 事件前缀）/ `todoList`（产品叙述用语） |
| 跨层映射 | 类型: `packages/shared-types/src/plan.ts`（`PlanItem` / `UpdatePlanArgs` / `StepStatus`）、MCP 工具: `update_plan`（`services/plan/mcp-tool.ts`）、事件桥: `services/plan/planBridge.ts`、Redux: `planSlice`、UI: `components/chat/PlanBlock.tsx` / `PlanItem.tsx` |
| 变体（已废弃） | `taskList` ❌（与 task 实体混淆）、`checklist` ❌ |
| 备注 | v1.0.26 B2（plan 30）。**不持久化**（决策 TDL-2）：Redux + 会话消息流（role=tool 消息 `toolCall.name === 'update_plan'`），重开会话从消息历史重建。状态三态 pending / in_progress / completed，至多一个 in_progress。 |

### 3.62 任务步骤（planItem / stepStatus）

| 字段 | 值 |
|---|---|
| 规范中文名 | 任务步骤 |
| 规范英文名 | `planItem`（camelCase，单条）/ `stepStatus`（状态枚举） |
| 跨层映射 | 类型: `PlanItem` / `StepStatus`（shared-types）、渲染: `PlanItem.tsx` |
| 备注 | `step` 文本支持 Markdown 行内代码；形如文件路径的 code span（如 `src/foo.ts`）渲染为可点击链接（决策 TDL-5）。 |

### 3.63 编排策略（orchestrationStrategy）

| 字段 | 值 |
|---|---|
| 规范中文名 | 编排策略 |
| 规范英文名 | `orchestrationStrategy`（camelCase，完整）/ `strategy`（上下文内简称） |
| 跨层映射 | 类型: `packages/shared-types/src/orchestration.ts`（`OrchestrationStrategy` / `StrategyStatus` / `OrchestrationMode`）、Rust: `orchestration_store.rs`、Tauri 命令: `*_orchestration_strategy*`、TS: `services/orchestration/`、UI: `components/OrchestrationPanel/StrategyCard.tsx` |
| 变体（已废弃） | `plan`（编排语境）❌（与 3.61 任务清单冲突）、`workflow` ❌（与 creatorWorkflow 混淆） |
| 备注 | v1.0.26 B3（plan 31）。绑定 goalId；mode 为 serial / parallel / conditional（conditional 求值留 v1.1）。审批态 `awaiting_ceo`：CEO 工具或 BossPage 审批对话框确认后才可执行。 |

### 3.64 子策略（subStrategy）

| 字段 | 值 |
|---|---|
| 规范中文名 | 子策略（员工子任务） |
| 规范英文名 | `subStrategy`（camelCase）/ `sub`（上下文内简称） |
| 跨层映射 | 类型: `OrchestrationSubStrategy` / `SubStrategyStatus` / `RetryPolicy`（shared-types）、DB: `orchestration_sub_strategies`、UI: `components/OrchestrationPanel/EmployeeSubTask.tsx` |
| 备注 | 分配给单个员工：employeeId + taskDescription + retryPolicy + timeoutMs；serial 链用 `parentId` 指前驱，产出经 `outputKey` 汇入上下文管道。执行时为员工建 mini-goal（session key `employee:{employeeId}:{subId}`，复用 B1）。 |

### 3.65 上下文管道（pipelineContext）

| 字段 | 值 |
|---|---|
| 规范中文名 | 上下文管道（编排运行期产出总线） |
| 规范英文名 | `pipelineContext`（camelCase） |
| 跨层映射 | 类型: `PipelineContext` / `PipelineArtifact` / `PipelineError`（shared-types）、实现: `services/orchestration/pipeline-context.ts` |
| 备注 | 运行期结构，**不落库**：前序子任务产出按 outputKey 汇入 artifacts，作为后续子任务 inputContext 的来源（`resolveInputContext`）。持久化的输入/输出快照写在 sub 的 `inputContext` / `outputContext` 字段。 |

### 3.66 安全模式（securityMode）

| 字段 | 值 |
|---|---|
| 规范中文名 | 安全模式（三档） |
| 规范英文名 | `securityMode`（camelCase，配置上下文）/ `mode`（Slice 字段） |
| 跨层映射 | 类型: `SecurityMode`（shared-types/security.ts）、Redux: `store/slices/securitySlice.ts`、UI: `components/SettingsPanel/SecurityTab.tsx`、拦截: `services/security/safety-interceptor.ts` |
| 备注 | v1.0.26 B4（plan 32）。三档：`trusted`（无检查）/ `review`（推荐，dangerous 弹窗）/ `restricted`（dangerous 直拒）。localStorage 持久化（`clawdao_security_config_v1`）。 |

### 3.67 安全规则（securityRule）

| 字段 | 值 |
|---|---|
| 规范中文名 | 安全规则 |
| 规范英文名 | `securityRule`（camelCase，完整）/ `rule`（上下文内简称） |
| 跨层映射 | 类型: `SecurityRule`（shared-types/security.ts）、默认值: `DEFAULT_POLICIES[mode]`（services/security/default-policies.ts）、UI: SecurityTab 的「自定义规则」段 |
| 备注 | 四 target：command / file_write / file_read / network。三 decision：allow / prompt / forbidden。决策最严格优先（forbidden > prompt > allow）。 |

### 3.68 审批（approval）

| 字段 | 值 |
|---|---|
| 规范中文名 | 审批 / 审批请求 |
| 规范英文名 | `approval`（camelCase，事件/模块）/ `approvalRequest`（请求对象） |
| 跨层映射 | 类型: `ApprovalRequest` / `ApprovalResult` / `ApprovalDecision`（shared-types/security.ts）、Service: `services/security/approval-service.ts`、Store: `ApprovalStore`（session 缓存）+ `store/slices/approvalSlice.ts`（弹窗状态）、UI: `components/SecurityDialog/ApprovalDialog.tsx` |
| 备注 | 单弹窗形态走 Redux `approvalSlice`，service 持有 `pending` resolver map，dialog 按钮通过 `approvalService.resolvePending(id, decision)` 触发。restricted + dangerous severity → service 直接拒绝。 |

### 3.69 审计日志（auditLog）

| 字段 | 值 |
|---|---|
| 规范中文名 | 审计日志 |
| 规范英文名 | `auditLog`（camelCase，单例）/ `auditEvent`（单条事件） |
| 跨层映射 | 类型: `AuditEvent` / `AuditEventType`（shared-types/security.ts）、Service: `services/security/audit-log.ts`（500 条循环缓冲 + localStorage 持久化）、UI: `components/SecurityDialog/AuditLogPanel.tsx`（内嵌 SecurityTab） |
| 备注 | 7 类事件：command / file_write / file_read / network / approval / mode_change / secret_masked。`auditLog.record(...)` 是单一写入入口（§10）。 |

### 3.70 提供商凭证（providerAuth） ⭐ v1.2 新增

| 字段 | 值 |
|---|---|
| 规范中文名 | 提供商凭证（apiKey） |
| 规范英文名 | `providerAuth`（camelCase，单数） |
| 跨层映射 | TS: `services/llm/providerAuth.ts`（`ProviderAuth` 类型、`getProviderAuth` / `fetchProviderAuth` / `setProviderAuth` / `deleteProviderAuth`）、Bun: `/api/auth/set` / `/api/auth/get/:provider` / `/api/auth/list` / `/api/auth/delete/:provider` / `/api/auth/reload`、sidecar: `pi-runtime.ts::setProviderAuth`、文件: `~/.clawdao/auth.json`（0600，**apiKey 唯一持久源**） |
| 变体（已废弃） | `ClawdaoProviderConfig` ❌ → `ProviderAuth`、`ProviderEntry`（凭证视图）❌、`setApiKey` ❌ → `setProviderAuth`、`updateProviderConfig` ❌（已删除：baseUrl/model 写内存 cache 重启即丢，属病灶非功能） |
| 备注 | v1.2（plan 037）设立。**职责仅限 apiKey 读写**；baseUrl / 协议 / model 列表是 `ModelEntry` 的职责（store.bin 唯一源），凭证服务不再承诺这些字段。`ModelEntry.apiKey` 字段废弃——表单保存时 write-through 到 auth.json，读取经 `/api/auth/get`。SDK 侧的 `credentials` / `AuthStorage` 是 vendor（pi-coding-agent）内部术语，不出现在 ClawDao 业务代码。 |

### 3.71 梦境（dreaming） ⭐ v1.0.28 新增（ADR-032）

| 字段 | 值 |
|---|---|
| 规范中文名 | 梦境 / 梦境巩固 |
| 规范英文名 | `dreaming`（camelCase，模块/设置）/ `dreamRun`（单次运行） |
| 跨层映射 | TS: `services/memory/dreaming/`（orchestrator / scoring / promotion / diary / status / confirm / types）、Store: `AppSettings.dreaming`（enabled + frequency 5 档）、Tauri: `dream_*` 命令族、Rust: `database/dream_repo.rs`、DB: `dream_runs` + `memory_recall_events`、UI: `capabilities/components/DreamingTab/`（2026-08-29 提为能力中心一级 tab，与技能/MCP/记忆同级）、脚本: `dreaming-reflect.mjs` / `dreaming-promote.mjs`（+ .skill.md）、cron: `dreaming-tick`（`7 * * * *`，memory-cron.ts） |
| 备注 | 三阶段 Light（确定性聚合）→ REM（LLM 反思 + 日记）→ Deep（打分门 + 晋升）。渲染侧编排，gateway 只发 tick（沿用 daily-consolidate 分工）。 |

### 3.72 梦境日记（dreamDiary / DREAMS.md）

| 字段 | 值 |
|---|---|
| 规范中文名 | 梦境日记 |
| 规范英文名 | `dreamDiary`（camelCase）/ 文件名 `DREAMS.md` |
| 跨层映射 | TS: `services/memory/dreaming/diary.ts`（formatDiaryEntry / parseDiaryEntries / appendDreamDiary）、UI: `capabilities/components/DreamingTab/DiaryView.tsx`、落盘: 配置根目录（与 MEMORY.md 同目录约定） |
| 备注 | 格式对齐 openclaw：`<!-- dream-entry -->` marker + `*日期*` 首行 + 四小节 + `\n---\n` 分隔。 |

### 3.73 睡眠信号（dreamSignal / recallEvent）

| 字段 | 值 |
|---|---|
| 规范中文名 | 睡眠信号 / recall 事件 |
| 规范英文名 | `dreamSignal`（聚合信号）/ `recallEvent`（单条召回事件） |
| 跨层映射 | DB: `memory_recall_events`（埋点事件流）、Rust: `dream_recall_stats`（聚合查询）、TS: `retrieval.ts::bumpAccessAsync`（fire-and-forget 双写）、`dreaming/scoring.ts`（6 信号加权：relevance 0.30 / frequency 0.24 / queryDiversity 0.15 / recency 0.15 / consolidation 0.10 / conceptualRichness 0.06） |
| 备注 | 埋点失败必须静默，不得影响检索主链路；`source` 字段标记检索集成点（session / ceo / im / pi / context-injection）。 |

### 3.74 记忆晋升（dreamPromotion / promotedAt）

| 字段 | 值 |
|---|---|
| 规范中文名 | 记忆晋升 |
| 规范英文名 | `dreamPromotion`（流程）/ `promotedAt`（时间戳字段） |
| 跨层映射 | TS: `dreaming/promotion.ts`（preimage 安全闸 + 三重校验）+ `dreaming/confirm.ts`（IM 待确认队列）、`retention.ts::promotePriority()`（复用）、DB: `memories_v2.promoted_at` 列、UI: `capabilities/components/DreamingTab/SignalsView.tsx`（今日已提升 / 待确认） |
| 备注 | IM provenance 候选不自动晋升，需用户在梦境 Tab 确认（prompt injection 防线）。 |

### 3.75 计划进度条（PlanStrip） ⭐ v1.0.29 新增（plan 044 W3）

| 字段 | 值 |
|---|---|
| 规范中文名 | 计划进度条 |
| 规范英文名 | `PlanStrip`（组件）/ `planStrip`（概念） |
| 跨层映射 | UI: `components/chat/PlanStrip.tsx`（CEO 老板页 + SessionPanel 两处挂载，共用组件）、数据源: `store/slices/planSlice.ts` `current[sessionId]`（只读，无手改入口） |
| 备注 | 方案 3 的第二展示面：输入框上方常驻「计划 N/M + 当前步」，点击展开完整 PlanBlock；无 plan 不渲染。不是新面板，属输入区内嵌工具条。执行步骤时间线（ExecBlock）原样保留，二者不互相取代。 |

### 3.76 计划先行规则（planFirst / buildPlanUseRules）

| 字段 | 值 |
|---|---|
| 规范中文名 | 计划先行 / 先 update_plan 再执行 |
| 规范英文名 | `plan-first`（概念）/ `PLAN_MIN_EXPECTED_TOOL_CALLS`（阈值常量）/ `buildPlanUseRules()` / `planProgressPrompt()` / `buildPlanSummary()` |
| 跨层映射 | 单一来源: `services/plan/planSteering.ts`（纯函数，无副作用）、Goal 域引用: `services/goal/GoalSteering.ts`（依赖方向 goal → plan）、注入面: CEO/Employee 系统提示词 |
| 备注 | 预计 ≥3 次工具调用（>2 步）必须先 `update_plan`；步骤粒度 3-12；一步一更；至多一个 in_progress。提示词共享文本禁止在 prompt 文件里复制粘贴（防漂移）。 |

### 3.77 计划护栏（planGuard）

| 字段 | 值 |
|---|---|
| 规范中文名 | 计划护栏（无 plan 连跑提醒） |
| 规范英文名 | `planGuard`（模块）/ `needsPlanReminder()` / `takeTurnSteering()` |
| 跨层映射 | TS: `services/plan/planGuard.ts`（进程内 per-session 计数，幂等）、重置: `planBridge.emitPlanUpdated`（plan 落地自动清 episode）、注入: 会话下一 turn 开头 |
| 备注 | 同一会话连续 ≥3 次工具调用且无 plan 快照时注入一次「请先 update_plan」steering，同 episode 不重复打扰。 |

### 3.78 客户端标识（clientId / CID） ⭐ v1.0.37 新增（plan 161）

| 字段 | 值 |
|---|---|
| 规范中文名 | 客户端标识 |
| 规范英文名 | `clientId`（代码 / 接口，camelCase）；**CID**（界面简称） |
| 跨层映射 | sidecar 身份: `packages/clawdao/src/server/telemetry/identity.ts`（`TelemetryIdentity.clientId`）+ `~/.clawdao/identity.json`（字段 `clientId`）、sidecar 命令: `telemetry_status` → `{ clientId, alias }`、前端**唯一出口**: `packages/web/src/services/clientIdentity.ts` → `getClientId()` / `resetClientIdCache()`、遥测载荷: `hello` / `telemetry` → `clientId`、服务端: ddn-hub `server/app/model/client_installation.js`（属性 `clientId`，**DB 列名仍是 `install_id`** —— plan 161 §7.5 裁决「列名不动」，零 DDL）、对外接口: `GET /api/v1/product/updates/resolve?clientId=` 与 `POST /api/v1/client/link`（body `{ clientId }`）、官网管理台: 灰度白名单 / 决策模拟器 |
| 变体（必须收敛） | ~~`installId`~~ → **`clientId`**（2026-11-29 用户拍板；`installId` 语义是「安装实例」，与「客户端」实体不是一回事，且与 ddn-hub 表 `client_installations` 对不上）；~~`getClientUid()`~~ → **`getClientId()`**；~~`uid`~~（旧称） |
| 备注 | **CID = 这台机器上这个客户端安装实例**的随机 UUID（**不采硬件指纹**、不随账号变化）。重装应用不丢（随 `~/.clawdao` 一起没才丢）。灰度分桶以本实体为键：`sha256(CID + salt) % 100`。⚠️ **域边界**：ddn-hub 支付域的 `clientId`（PayPal/OAuth 的 client id）与 `services/bilibiliIngest.ts` 里的 `CID`（B 站视频 ID）**同名不同义**，检索时别串味。⚠️ **不留兼容 shim**（§6 第 3 步的「保留旧名转发」惯例本次**不适用**：用户明确「要干净」）—— 唯一例外是 `~/.clawdao/identity.json` 的**一次性文件格式迁移**（读旧 `installId` ⇒ 写回新 `clientId`），否则用户升级即丢身份、灰度重新分桶。 |
### 3.79 空间 / 空间索引（space / spaceIndex） ⭐ v1.0.38 新增（plan 166）

| 字段 | 值 |
|---|---|
| 规范中文名 | 空间（用户的默认知识库）；空间索引 |
| 规范英文名 | `space`（camelCase）/ `space_index`（snake_case，仅 DB 表与命令名） |
| 跨层映射 | sidecar 命令: `space_get_root` / `space_set_root` / `space_index_scan` / `space_index_status` / `space_rate_file` / `space_file_rating` / `space_organize_scan` / `kg_sync` / `kg_graph` / `kg_status`、sidecar 模块: `commands/space.ts`（**空间根唯一真值**）/ `commands/space-index.ts`（索引）/ `commands/space-links.ts`（入参归一 `toRelativeSpacePath` + 整行读取 `loadSpaceIndexRows` + 边 `buildSpaceEdges`）/ `commands/space-rating.ts`（评价 + 成稿判定）/ `commands/space-organize.ts`（**L1 规则层**）/ `commands/space-kg.ts`（**持久化知识图谱**）/ `commands/trash.ts`（垃圾箱）/ `prompt/space-section.ts`（提示词段）/ `extensions/space-tools.ts`（5 个工具）、前端: `services/space/bootSpaceRoot.ts`（**唯一读点**）/ `services/space/trash.ts` / `services/space/spaceLinks.ts` / `services/space/spaceRating.ts` / `services/space/spaceOrganize.ts` / `components/FileManager/`（`scope='space'`）、DB: `space_settings`（单行表）/ `trash_entries` / `kb_file_index` / `kb_file_fts` / `kg_nodes` / `kg_edges` / `kg_meta` |
| 变体（必须收敛） | ~~`workspaceRoot`~~（Tauri `settings.json` 里的老键：**只作一次性迁移来源**，搬进 `space_settings` 后前端不再写）；~~`知识库` 作为独立导航项~~（plan 166 Q5：左侧只留「空间」一个入口，记忆仍在知识库面板内）；~~`workspace`~~（那是员工的三文件工作区，见 3.38，**同名不同义**）；~~`maturity` 落库~~（**派生值不落库**：`kb_file_index` 是增量表，存量行永远补不上 ⇒ `deriveSpaceMaturity()` 唯一实现、所有读点现算，该列恒为 NULL）；~~`knowledgeGraph.ts`~~（**渲染侧内存版图谱，已删** —— 零生产调用、第二份实现；持久化图只有 sidecar `space-kg.ts` 一份） |
| 备注 | 空间 = **用户自己的 Markdown 文件夹**（零私有格式）。⭐ **三个「唯一」**：① 写 `space_settings` 的只有 `space_set_root`；② 要空间根一律调 `resolveSpaceRoot()`（不许自己回落 `getClawdaoHome()`）；③ 索引**不接 `root` 参数**，永远只对 `resolveSpaceRoot()` 生效。⚠️ `kb_file_index` 的主键是 **(root_path, file_path)** 而不是单 `file_path` —— 换根后同名文件会互相覆盖且**不会变红**（与 W0-1「chunk id 必须带 kb」同源事故）。⚠️ `kb_file_fts` 是 FTS5 虚拟表 + **字符级切分 shadow 列**，`segmentCjk()` 被索引写入与查询串**共用**（漏一处 = 静默零结果）。⚠️ 「空间」在 UI 上是**一个**入口，但宿主有两个（左侧 `files` 视图 + 右 dock 的 `space` Tab，共享 `scopes.space` 状态）—— 不是重复实现。⚠️ **评价 / 成稿**：`rating` 列的唯一写点是 `space_rate_file`；**索引 UPSERT 不含 `rating` / `maturity` 两列**（否则一次扫描就冲掉用户评价）；成稿判定只有两个来源 —— 手动 `rating='final'` 与 frontmatter `status: final`（落 `frontmatter_status`，migration `176`），**不实现**「陈旧 / 热度」类推断。⚠️ **L1 整理建议**（`space_organize_scan`）：**只建议不落盘**（接受 = 走既有 `deleteFiles` ⇒ 垃圾箱）、**成稿永不进候选集**、**零模型调用**（`modelCalls` 恒 0）；信号**全部来自索引**（不碰文件系统）；「忽略」是**渲染侧本机偏好**（`localStorage`），不是知识库真值。⚠️ **持久化图谱**（`kg_*`，migration `177`）：节点 id = `file:<相对路径>` / `memory:<记忆 id>`（**不把根路径编进 id**）；**整表重建**（图是派生数据，增量维护漏一种删除就是幽灵节点），`created_at` 保留首次出现时间；`kg_edges` **不建外键**（整表重建会把「先删后插」的顺序焊死）；**同一对节点只留一条边**（`buildSpaceEdges` 按设计不去重，而边 id 是点对 ⇒ 不收敛就会让度数虚高 + 计数与 `kg_status` 对不上）；`kg_meta` 同时存 `synced_at` **与 `root_path`** ⇒ 换根后**不许**把旧根的图画到新空间里（不匹配一律当作没同步过，fail-closed）。 |


### 3.80 空间 L4 AI 整理（spaceAi / kbAi） ⭐ v1.0.38 新增（plan 166 W2-6）

| 字段 | 值 |
|---|---|
| 规范中文名 | AI 整理（空间知识库的 L4 层）；整理运行记录；整理提案 |
| 规范英文名 | `spaceAi`（camelCase，渲染侧）/ `space_ai_*`（snake_case，命令名）/ `kb_ai_*`（snake_case，DB 表） |
| 跨层映射 | sidecar 命令: `space_ai_settings_get` / `space_ai_settings_set` / `space_ai_due` / `space_ai_run_begin` / `space_ai_run_finish` / `space_ai_runs_list` / `space_ai_proposals_list` / `space_ai_proposal_decide` / `space_ai_proposal_apply`、sidecar 模块: `commands/space-ai-organize.ts`（跑一次 + 提案校验入库）/ `commands/space-ai-settings.ts`（**频率门** + 陈旧 `running` 兜底）/ `commands/space-ai-apply.ts`（**唯一写盘点**）、脚本: `scripts/space-ai-organize.mjs` + `.skill.md`、cron: `space-ai-tick`（`41 * * * *`，只发 bus 事件 `space:ai-organize-tick`）、前端: `services/space/spaceAiOrganize.ts`（**唯一出口**）/ `components/FileManager/SpaceAiPanel.tsx` / `cronBridge.ts`（tick 分支）、DB: `space_ai_settings`（单行）/ `kb_ai_runs` / `kb_ai_proposals` |
| 变体（必须收敛） | ~~`proposals_json` 单表~~（plan §4 草案 ⑤：提案要**逐条持久状态** ⇒ 拆 `kb_ai_runs` + `kb_ai_proposals` 两表）；~~`accepted_count`~~（实际列是 `proposal_count` / `dropped_count` / `applied_count`，`applied_count` 是**查询时**按 `status='applied'` 现算的，不是存列）；~~`status: 'skipped'` 由渲染侧产生~~（渲染侧**没凭据就不建运行记录**，`skipped` 只是 sidecar 仍支持的能力）；~~「中档模型」~~（仓库没有档位目录 ⇒ 用用户当前激活的模型并如实记录 `model`） |
| 备注 | D12 四层闸门里**唯一要调模型**的一层（L1 零成本 / L2 默认关 / L3 仅手动 / **L4 周期或手动**）。⭐ **四条硬约束**：① **只出提案不落盘** —— 写盘只发生在 `space_ai_proposal_apply`（且**全有或全无**）；② **成稿只读**（入库时丢 `final-readonly` + 应用时**再查一遍**）；③ **输入不灌全文**（每文件短摘要 ≤160 字符，候选上限 120，超出如实 `skippedCount`）；④ **提案入库前逐条校验**，被丢的如实回报 `dropped[]`。⚠️ **`actionable` 是服务端真值**（`SPACE_AI_ACTIONABLE_KINDS = ['add-tags','create-topic-page']`），渲染侧**不许**自己按 kind 判 —— 两套口径会让「点了没反应」变成假能力。⚠️ **`tokens_used` 可为 NULL，绝不写 0 冒充**（上游不回报 usage 是常态）；UI 显示「未回报」。⚠️ **频率门在服务端**（`space_ai_due` 是唯一判据，过点补跑），渲染侧只负责「due 就跑」。⚠️ **应用关闭时不会自动跑**（cron 只发进程内 bus 事件、凭据在渲染侧）⇒ 下次打开后的下一个整点补跑，UI 必须如实写明。⚠️ **任何一步失败都要 `run_finish` 收口**，否则那条 `running` 会一直挡路（只有 1 小时后 `failStaleRunningRuns` 才清）。⚠️ **没凭据不建运行记录** —— 否则每小时的 tick 堆一条空跑，而 `space_ai_due` 拿「上一次运行」当窗口起点，**空跑会把真正的整理推迟一整个周期**。 |

### 3.81 空间 L2 轻量分类 / L3 深度整理（spaceAiClassify / kbAiSummaries） ⭐ v1.0.38 新增（plan 166 W2-3）

| 字段 | 值 |
|---|---|
| 规范中文名 | 轻量分类（空间知识库的 L2 层）；分类缓存摘要；分类运行记录；深度整理（L3） |
| 规范英文名 | `spaceAiClassify`（camelCase，渲染侧）/ `space_ai_l2_*` · `space_ai_classify_*`（snake_case，命令名）/ `kb_ai_summaries` · `kb_ai_classify_runs`（snake_case，DB 表） |
| 跨层映射 | sidecar 命令: `space_ai_l2_get` / `space_ai_l2_set` / `space_ai_classify_begin` / `space_ai_classify_finish` / `space_ai_classify_status` / `space_ai_classify_runs_list`、sidecar 模块: `commands/space-ai-classify.ts`（候选 + 校验入库）/ `commands/space-ai-text.ts`（**短摘录唯一读取**，L2 与 L4 共用）/ `commands/space-ai-organize.ts`（`deep` trigger + `budgetForTrigger` + 优先读缓存摘要）/ `commands/space-ai-settings.ts`（频率门只看自动运行）、脚本: `scripts/space-ai-classify.mjs` + `.skill.md` / `scripts/space-ai-deep.skill.md`、cron: 复用 `space-ai-tick`（`41 * * * *`；渲染侧**先 L2 后 L4**）、前端: `services/space/spaceAiClassify.ts`（**唯一出口**）/ `components/FileManager/SpaceAiClassifySection.tsx` / `SpaceAiPanel.tsx`（「深度整理」按钮）、DB: `space_ai_settings.l2_enabled`（默认 **0 = 关**）/ `kb_ai_summaries` / `kb_ai_classify_runs` |
| 变体（必须收敛） | ~~「候选集 = L1 可疑项 + 新增/变更文件」~~（实际收敛为「**未分类或内容已变的非成稿文件**」，并排除 L1 能零成本判掉的空文件 / 临时产物 / 标了无用）；~~「L2 用最便宜档模型」~~（仓库没有档位目录 ⇒ 用用户当前激活的模型并如实记录 `model`）；~~「L3 单独一套管线 / 单独建表」~~（复用 L4 的 `kb_ai_runs` / `kb_ai_proposals`，只是 `trigger = 'deep'` + 更宽预算 + 另一份 skill）；~~`SPACE_AI_TEXT_EXTENSIONS`~~（模块私有，不导出 —— 守卫要求导出物必须注册或登记） |
| 备注 | D12 四层闸门里「最便宜的那一档」。⭐ **五条硬约束**：① **默认关**（`l2_enabled = 0`，cron 只认服务端 `enabled && pending > 0`）；② **只碰候选集**，成稿永不分类；③ **缓存按 `content_hash` 判新鲜**（不一致 / 摘要为空 / 索引无 hash ⇒ 一律当作没分类），**读点只有一个** `readCachedSummary`，L4 也走它；④ **finish 只认本次候选快照**（`candidates_json`）—— 模型回显的路径一律 `not-a-candidate`，期间被改 ⇒ `stale-hash`，期间被标成稿 ⇒ `final-readonly`；⑤ **L2 有自己的运行表**（plan §5「每次运行留记录」+ 单飞落点）。⚠️ **迁移每次开库都重跑** ⇒ `ALTER TABLE … ADD COLUMN` 必须**单独一份并标容错**（容错是整文件粒度，混在建表那份里会让第二次开库跳过后面的建表）。⚠️ **频率门只看自动运行**（`weekly` / `monthly`）—— 手动与 deep 不推后周期，但在飞检查覆盖所有 trigger。⚠️ `tokens_used` 可为 NULL，**绝不写 0 冒充**。 |


## 4. 全栈一致性检查表


下列每个实体在引入新代码前，都必须确认其 **规范名** 在 5 层链路（UI → TS → Tauri → Struct → DB）一致。下表为常用检查项。

| 规范名 | UI i18n key | TS 模块/类型 | Tauri 命令前缀 | Struct | DB 表 |
|---|---|---|---|---|---|
| `memory` | `memory.*` | `services/memory/`、`Memory*` | `memv2_*` | `MemoryV2Record` | `memories_v2` |
| `task` (lightweight) | `task.*` | `services/tasks/store.ts`、`Task` | — | — | localStorage |
| `localAiTask` | — | `services/task.ts`、`LocalAiTask` | `task_*` | `TaskRecord` | `tasks` |
| `scheduledTask` | 任务中心 | `services/cron/`、`cronRegistrationService.ts` | `scheduled_task_*` | `ScheduledTaskRecord` | `scheduled_tasks` |
| `skill` | `skills.*` | `services/skillRegistry.ts` | `load_user_skills` ⚠️ 建议 `load_user_skill_files` | `SkillFile` | 文件 |
| `knowledgeBase` | `knowledgeBase` | `services/knowledgeBase/` | `kb_*` | `KnowledgeBaseRecord` | `knowledge_bases` |
| `employee` | `employee.*` | `services/characterEmployee.ts` | `employee_*` | `EmployeeRecord` | `employees` |
| `agent` | `agentHub` | `services/agentHub/`、`marketplace.ts` | `agent_*` / `spawn_agent` | `AgentRecord` | `agents` |
| `org` | `org-editor` | `orgs/` | `org_*` | `OrganizationRecord` | `organizations` |
| `voice` | `voice.*` | `services/voice/` | `voice_*` | `VoiceEntryRecord` | `voice_entries` |
| `tts` | — | `services/tts.ts` | `tts_*` | `TtsHistoryRecord` | `tts_history` |
| `imGateway` | im 平台 | `services/imChannel/`、`imGatewaySlice` | `im_gateway_*` | — | — |
| `mcp` | mcp | `services/mcp/` | `mcp_*` | — | — |
| `agentServer` | 代理服务卡片 | `services/http/gatewayService.ts`、`AgentServerService` | `gateway_*`（**v1.0.33 fix-21 起**；旧名 `pi_gateway_*` 已作废） | `AgentServerInfo` | — |
| `embeddedService` | — | `services/embedded/`、`ServiceManifest`、`ServiceRegistry` | `services` 命令族 | `ServiceInfo`、`ServiceStartResult` | — |
| `vendor` | — | `resources/embedded/<svc>/vendors/<name>/` | — | — | — |
| `embeddedRuntime` | — | `bin/bun`、`bin/bun.exe` | — | — | — |
| `provider` | 模型 | `services/llm/catalog.ts`、`services/llm/providerAuth.ts` | `provider_*` | `ProviderConfig` | `providers` |
| `model` | 模型 | `services/llm/catalog.ts`（`ModelEntry`） | — | `ModelEntry` | — |
| `providerAuth` | — | `services/llm/providerAuth.ts` | — | — | `~/.clawdao/auth.json` |
| `tool` | — | `ToolDefinition` | — | — | — |
| `episode` | — | `Episode` | `episode_*` | `EpisodeRecord` | `episodes_v2` |
| `scratchpad` | — | `Scratchpad` | `scratchpad_*` | `ScratchpadRecord` | `scratchpad_v2` |
| `workspace` | — | `services/memory/workspace.ts` | `workspace_*` | — | 文件 |
| `clientId`（**CID**） | 账号菜单「CID」行 | `services/clientIdentity.ts`（`getClientId()`）、`services/telemetry/identity.ts` | `telemetry_status` | `TelemetryIdentity.clientId` | `~/.clawdao/identity.json` 的 `clientId`；ddn-hub `client_installations.install_id`（JS 属性 `clientId`） |
| `cron` | — | `cronRegistrationService.ts` | — | — | — |
| `telemetry` | — | `telemetry.ts` | `telemetry_*` | `TelemetryRecord` | `telemetry` |
| `session` | `SessionPanel` | `sessionSlice.ts` | `session_*` | `SessionRecord` | `sessions` |
| `realAvatar` | `AvatarPanel` | `realAvatarService.ts` | `real_avatar_*` | `RealAvatarModelRecord` | `real_avatar_models` |

⚠️ 标出的不一致项（`load_user_skills` 等 Tauri 命令）列入下节迁移计划。

---

## 5. 已知命名漂移与迁移计划

下列项目需要在本字典发布后逐步收敛。新代码必须使用规范名；老代码可在下列优先级下迁移：

| 优先级 | 漂移点 | 规范 | 行动 |
|---|---|---|---|
| P0 | `services/memories.ts` 文件名 | `services/memory/store.ts` 或合并入 `memory/manager.ts` | 在 v2.16 自我进化 PR 合并时同步重命名；旧文件保留为 re-export shim 一个版本 |
| P0 | `MemoryStore` 类名（v1） | 全部迁移到 `MemoryManager`；`memoryStore` 实例移除 | v2 自我进化 PR 完成后逐步删除 `memories.ts` |
| P1 | Tauri `load_user_skills` 命令名 | `load_user_skill_files` | 提一个小 PR 仅做命令重命名 + 调用方更新，标记 `load_user_skills` 为 `#[deprecated]` 转发 shim |
| P1 | Tauri 命令 `kb_*` 前缀 | 保留 `kb_` 短前缀，但**所有其他层**必须用完整 `knowledgeBase` | 文档化 `kb` ↔ `knowledgeBase` 映射，**禁止**在 TS 中出现 `kb_` 前缀（除 `services/knowledgeBase/` 目录内本地变量） |
| P1 | Tauri 命令 `memv2_*` 前缀 | 保留 `memv2_`，但**所有其他层**必须用 `memory`（单数） | 同上，文档化映射 |
| P2 | `services/skills/` 目录复数 | 保持（集合目录约定），但**文件名 / 类名 / 变量名全部单数** `skill` | 内部已经是单数（`file_read.ts` 是工具名），无需变动 |
| P2 | Tauri `cron_*` 命令（旧的） | 全部迁移到 `scheduled_task_*` | 现行实现已是 `scheduled_task_*`；Bun 侧进程 URL `/api/cron/*` 保留 |
| P3 | `imChannel` / `imReply` / `imSession` / `imGateway` 四个实体 | 全部统一为 `im*` 前缀系列，不再混用 `imChannel` | 文档化区分；`imChannel` 仅在指“渠道”时使用 |
| P3 | `digitalHuman` / `virtualAvatar` 旧别名 | 全部替换为 `realAvatar` | 在 solutions/integration-issues/ 中检索并替换 |
| P0 | `pi-gateway` 资源目录 / `pi-gateway.ts` 入口名 | 全部改 `agent-server` / `launcher.ts` | plan 006 Phase 4 step 6 已执行；`commands/pi_gateway.rs` 的 shim **已在 v1.0.33 fix-21 退役**（文件改名 `commands/gateway.rs`） |
| P0 | `openclaw-runtime` 资源目录 | 已删除，文件迁到 `embedded/agent-server/vendors/openclaw/` | plan 006 Phase 0 已执行 |
| P0 | `openclaw` 作为独立 sidecar | 改为 `agentServer` 的 vendor | plan 006 已执行；`ServerRuntimeService` 保留 stub 函数，标 `#[deprecated]` 转发到 `gateway_start` |
| P0 | `node` 作为嵌入式运行时 | 改 Bun；Rust 端 `find_node` 不再 fallback 到 system node | plan 006 已执行；`install_agent_runtime` 改用 bundled `bin/bun` |
| P1 | Tauri 命令 `pi_gateway_*` 命名 | ⭐ **v1.0.33 fix-21 已定案：直接改 `gateway_*`**（**不是** `agent_server_*`） | 已执行：8 条命令全部改名；兼容期随 plan 076「渲染端与 sidecar 同版本分发」结束 ⇒ 不留 shim |
| P0 | `apps/desktop/scripts/setup-pi-gateway-runtime.cjs` | **v1.1.1 已删除**（不再保留 shim）。调用方直接改 `apps/desktop/scripts/ci/setup-embedded-services.cjs` | done（v1.1.1）；受影响：`build-desktop.mjs`、`.gitlab-ci.yml`、`docs/release.md`、`BUILD.md`、plan 006 §7 风险条目 |
| P0 | `scripts/setup-openclaw-runtime.cjs` | **v1.1.1 已删除**（不再保留 shim） | done（v1.1.1）；`apps/desktop/src-tauri/src/commands/system.rs` 的 `install_agent_runtime` 已改调 unified script |
| P1 | `piIdForDisplayName` | `providerIdFromDisplayName`（alias 删除，全仓替换） | plan 037-C（v1.2） |
| P1 | `providerResolver.ts` / `promptModel.ts` | **删除**（`resolveModelConfig` / `toProviderConfig` 的重复实现，零生产调用） | plan 037-C（v1.2） |
| P1 | `llmGateway` / `LlmGatewayClient` | `llmClient` / `LlmClient`（`services/llm/client.ts`） | plan 037-C（v1.2） |
| P1 | `modelRegistry.ts` / `ClawdaoProviderConfig` / `setApiKey` | `services/llm/providerAuth.ts` / `ProviderAuth` / `setProviderAuth`（见 3.70） | plan 037-C（v1.2） |
| P1 | `activeEntryIds` / `activeEntryByCapability` | `activeModelIds` / `activeModelByCapability`（含 store.bin key 迁移到 `clawdao.*.v1`） | plan 037-C（v1.2） |
| P1 | `services/{modelCatalog,modelResolver,modelStorage,providerIdUtil,piBuiltinProviders,resolveChatParams,chatParams,chatParamsMeta}.ts` | 收编进 `services/llm/`（`catalog/resolver/storage/providerId/builtinProviders/chatParams.ts`） | plan 037-C（v1.2） |
| P2 | `CeoCurrentModelBadge` | `CurrentModelBadge`（`CEO` 是 bossPage 废弃别名，见 3.47） | plan 037-C（v1.2） |
| P2 | `services/adapters/pi-gateway.ts` | agentServer 命名（见 3.41） | 不在 plan 037 范围；波及 adapter 体系，单独 PR |
| P0 | `installId` / `getClientUid()` / `uid` | **`clientId` / `getClientId()`**（见 3.78） | plan 161（2026-11-29 用户拍板「要干净」）：客户端仓 + ddn-hub 两侧同步改；**不留兼容 shim**；唯一例外是 `~/.clawdao/identity.json` 的一次性文件格式迁移（否则用户升级即丢身份） |

---

## 6. 跨层重命名操作流程

当需要为某个实体更名时（例如未来的 `agent` 拆分为 `humanAgent` + `aiAgent`）：

1. **登记。** 先在本文档 §3 增补或修改条目，提交 PR。
2. **改 Schema。** Rust struct 改名 → DB 迁移脚本（`migrations/*.sql`）加列 / 改名。
3. **改 Tauri 命令。** `#[command]` 函数改名，**保留旧名转发 shim 至少一个版本**。
4. **改 TS 类型。** `services/*.ts` 同步重命名 → `git grep` 全仓替换。
5. **改 UI。** i18n key 重命名 → 触发 zh-CN.json / en-US.json 双语更新。
6. **改文档。** 搜索本字典 + `docs/plans/` + `docs/archive/solutions/` 中所有引用，更新。
7. **运行字典校验。** 见下节。

---

## 7. 校验脚本

`scripts/check-entity-naming.sh`（占位，**待实现**）会扫描全仓，输出违反本字典的代码位置。检查项：

- `git grep -nE "MemoryStore|memorySys|MemoryMgmt|MemorySystem"` → 应为 0
- `git grep -nE "load_user_skill[\\b_]"` 在 `src-tauri/src/commands/` → 仅允许旧名 + 注释标记 `#[deprecated]`
- `git grep -nE "kb_"` 在 `packages/web/src/services/**/*.ts` → 仅允许 `services/knowledgeBase/` 目录内部
- `git grep -nE "memories\\b"` 在 `packages/web/src/**/*.ts`（除 `services/memories.ts`）→ 应为 0
- `git grep -nE "\\bdigitalHuman\\b|\\bvirtualAvatar\\b"` → 应为 0
- `git grep -nE "\\bopenclaw-runtime\\b|\\bpi-gateway\\b"` 在 `apps/desktop/src-tauri/resources/` 下 → 应为 0（v1.1 起 plan 006 资源树只剩 `embedded/agent-server/`，`pi-gateway/` / `openclaw-runtime/` 目录必须不存在）
- `git grep -nE "\\bopenclaw-runtime\\b"` 在 `apps/desktop/src-tauri/src/` → 仅允许历史注释 + `ServerRuntimeService` 内的 `#[deprecated]` 提示，不允许新的 spawn 代码
- `ls apps/desktop/scripts/setup-pi-gateway-runtime.cjs scripts/setup-openclaw-runtime.cjs 2>/dev/null` → 两个文件都不应存在（v1.1.1 已彻底删除）。`find . -name 'setup-pi-gateway-runtime.cjs' -o -name 'setup-openclaw-runtime.cjs' | grep -v node_modules | grep -v target | grep -v release` 应为 0 行（除本字典的脚注 + 历史 plan 文档外）
- `git grep -nE "Command::new\(["']node["']\)"` 在 `apps/desktop/src-tauri/src/` → 应为 0（plan 006 "Bun only — no Node"）
- `git grep -nE "\binstallId\b|\bgetClientUid\b|\bresetClientUidCache\b"` 在 `packages/` 与 `apps/desktop/src-tauri/src/` → 应为 0（plan 161 起客户端标识统一为 `clientId` / `getClientId()`，见 3.78；**唯一例外**：`~/.clawdao/identity.json` 的一次性文件格式迁移代码里允许出现 `installId` 作为**读回退**，且必须带注释说明）

实现 PR 欢迎提交至 `scripts/check-entity-naming.sh`。

---

## 8. 字典维护

- **新增实体：** 在本文档 §3 增补一条；不允许在 PR 评论中临时定义。
- **废弃别名：** 在该实体的“变体”字段标 ❌ 并附 PR 链接；不在主条目中删除。
- **冲突解决：** 若两个团队对同一概念想用不同名字，先在 PR 评审中讨论并最终由本字典锁定。
- **版本：** 每次变更升级 `vN.M`；旧条目加变更日志。

---

## 9. 相关文档

- [docs/api/bun-backend.md](../api/bun-backend.md) · [docs/api/bun-backend-zh_CN.md](../api/bun-backend-zh_CN.md) —— Bun 侧进程 API
- [docs/api/internal-interfaces.md](../api/internal-interfaces.md) · [docs/api/internal-interfaces-zh_CN.md](../api/internal-interfaces-zh_CN.md) —— 内部服务接口
- docs/development-plan.md —— 项目总计划
- [docs/coding-standards.md](../coding-standards.md) —— 编码规范
- `docs/archive/solutions/integration-issues/session-adapter-memory-fallback-missing-2026-06-14.md` —— `memory` 路由典型修复案例
- `docs/plans/v2/2.16-self-evolution/2026-06-13-001-feat-memory-system-redesign.md` —— `memory` v2 重构计划

### 3.48 项目清单（projectMeta）

| 字段 | 值 |
|---|---|
| 概念 | 描述 ClawDao 可插拔应用（Project）元信息的 JSON 对象 |
| 别名 | projectManifest （已废弃，与 manifest.json 旧名混同） |
| 跨层映射 | 后端: projectRunner.ts 的 ProjectMetaJson 接口、TS 客户端: runtimeService.ts 的 ProjectMeta 接口、前端: AppRunnerModal.tsx |
| 存储格式 | .clawdao/project.json（标准，推荐）、manifest.json（兼容旧版）、package.json（兜底） |
| 解析顺序 | manifest.json -> .clawdao/project.json -> package.json，见 loadProjectMeta() |
| 备注 | 解析逻辑在 projectRunner.ts 的 loadProjectMeta() 函数，旧名 loadProjectManifest() 已废弃。ProjectMetaJson 接口包含 name / description / intro / icon / readme。README 内容优先取清单字段，若均无则直接读取 README.md 文件。 |
