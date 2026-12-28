# ClawDao 全局开发规范（§1 ~ §9）

> ⭐ **本文件是分册，不是一次性注入的上下文。**
> 它由 `AGENTS.md` 拆分而来（2026-11-17）。
>
> **为什么拆出来**：整份 `AGENTS.md` 曾膨胀到 366KB / 232,801 字符，
> 而 Pi SDK 会把它**全文**注入 `system.sections.project_context`
> ⇒ 每个新会话一开门就自带约 11 万 token 的固定前缀
> ⇒ 压缩也压不动它（SDK 压缩排除 system 消息 + 原样复制回压缩条目）
> ⇒ 用户实测「上下文已达模型上限」，且「新建会话 / 点压缩」都无效。
>
> ⇒ **这几条是硬约束，写代码前应当读。**
> 但它们**不必**每次都占满上下文：需要哪条就读哪条。

---

## 全局开发规范

### §1 绝对禁止硬编码关键逻辑

以下内容**禁止**以硬编码方式出现在代码中：

| 禁止内容 | 替代方案 | 示例违规 |
|---------|---------|---------|
| 任务类型 → 员工能力的映射规则 | 员工名册 + 技能注册表（Skill Catalog） | `ceo-chat-service.ts` 中的关键词→能力映射 |
| 员工技能的关联描述 | 技能目录（Skill Registry） | 系统提示词中写死的「文案→content-writing」 |
| 定时任务指令说明 | 独立 SKILL.md + 技能注入 | 混在大段提示词中的 `<<scheduled>>` 指令 |
| 工具/功能的能力说明 | SKILL.md 文件系统 | 在代码中描述功能而非引用技能文档 |

**原则**：凡是可以通过配置/注册表/技能文件声明的内容，都不得硬编码在代码中。

### §2 技能优先原则

1. **所有 LLM 可见的能力**都必须以技能（SKILL.md）形式声明
2. **所有员工能力**必须关联到技能注册表中的技能
3. **技能目录（Skill Catalog）** 必须注入到 LLM 系统提示词中
4. **新增能力**优先新建 SKILL.md，再修改注册表，最后才考虑改代码

### §3 技能目录注入规范

修改 `buildCeoSystemPrompt()` 等系统提示词构建函数时：
1. 保留员工名册展示（动态生成，无硬编码）
2. 注入技能目录作为独立区块（调用 `buildSkillCatalog()`）
3. 任务分配规则引用技能注册表，而不是硬编码关键词
4. 定时任务等系统能力使用独立 SKILL.md 声明再注入

> **参考实现**：上游开源 agent 的 prompt builder + skill catalog 模式

### §4 后台Bun服务优先原则

**跨平台共享的业务逻辑应优先放在 Pi Gateway（Bun sidecar）中，而非 Rust/Tauri 层。** Rust 层仅负责桌面原生能力（窗口管理、Tauri 插件、原生 API 调用），所有跨平台（桌面 + Web）需要的业务功能应通过 Pi Gateway 的 HTTP API 实现。

| 场景 | 应放在 | 原因 |
|------|--------|------|
| 定时任务调度 | Pi Gateway（`cron-service.ts`） | 需要跨平台可用，Web 模式下无 Rust 运行时 |
| LLM 调用代理 | Pi Gateway（`/api/llm/chat`） | 统一管理认证和 Provider 配置，Web 模式同样需要 |
| 认证/API Key 管理 | Pi Gateway（`/api/auth/*`） | 桌面和 Web 共享同一份 auth.json |
| 员工会话管理 | Pi Gateway（`/api/sessions`） | 跨平台会话持久化 |
| 窗口管理/系统托盘 | Rust/Tauri | 需要原生桌面 API |
| 文件系统监听 | Rust/Tauri（`tauri-plugin-fs`） | 需要原生文件系统能力 |
| 全局快捷键 | Rust/Tauri（`tauri-plugin-global-shortcut`） | 需要原生键盘钩子 |

**架构图**：
```
React App (renderer)
  ├── Pi Gateway (Bun :5291) — 公共业务逻辑层
  │   ├── Cron scheduling     → 定时任务
  │   ├── LLM proxy           → AI 调用
  │   ├── Auth management     → 认证
  │   └── Session management  → 会话
  └── Rust/Tauri — 桌面原生层
      ├── 窗口管理
      ├── 原生插件（fs, shell, global-shortcut）
      └── 数据库 CRUD（SQLite 写操作，WAL 模式允许并发读）
```

**例外**：当某项业务逻辑必须使用 Tauri 原生插件且无 Web 等价实现时，可暂留在 Rust 层，但需在代码注释中标注 `// [DESKTOP-ONLY]` 并创建 ADR 记录决策。Web 模式下通过 Pi Gateway 的 `/api/tauri/:cmd` 代理进行降级处理。

### §5 记忆系统共享规范（2026-06-13 起生效）

> 本规范定义了 ClawDao 记忆系统（Memory）与知识库（Knowledge Base）的统一使用规则。**所有涉及会话上下文、用户偏好、长期知识的代码变更，必须先阅读本规范。**
>
> 完整设计文档：`docs/plans/v2/2.16-self-evolution/2026-06-13-001-feat-memory-system-redesign.md`
> KB-记忆桥接细节：`docs/plans/v2/2.16-self-evolution/2026-06-13-002-memory-kb-bridge-detailed-design.md`

#### 5.1 系统架构摘要

```
┌─────────────────────────────────────────────────┐
│  Unified Retrieval Layer          (retrieval.ts) │
│  query → semantic_search + episode_search        │
│       + kb_vector_search → merge → rerank        │
└──────────┬──────────────────────────┬────────────┘
           │                          │
┌──────────▼─────────┐   ┌───────────▼────────────┐
│  Memory Store       │   │  KB Store              │
│  (SQLite + FTS5)    │   │  (SQLite + Vectors)    │
│                     │   │                        │
│  3 layers:           │   │  Documents + Chunks   │
│  Semantic/Episode/  │   │  Embedding Search      │
│  Scratchpad          │   │                        │
│  3 scopes:           │   │                        │
│  GLOBAL/AGENT/      │   │                        │
│  SESSION             │   │                        │
└──────────────────────┘   └────────────────────────┘
         ▲                            ▲
         │      MemoryKBLink          │
         └────────────────────────────┘
          bidirectional reference
```

#### 5.2 记忆操作两路径

| 路径 | 执行者 | 方式 | 用途 |
|------|--------|------|------|
| **A. 自动 (Auto)** | `sessionHooks.ts` + `extractor.ts` | Session 生命周期钩子 | 会话提取、组织同步、员工同步 |
| **B. 手动 (Tool)** | LLM 通过 memory_* 工具 | `memory_add/search/stats/delete` | AI 主动读写记忆 |

**两条路径写入的记忆都需经过去重**（按 subject+predicate + 内容相似度）。

#### 5.3 范围分配规则（强制）

所有记忆写入时必须标记正确的 `scope`：

| 记忆内容 | 强制 Scope | 说明 |
|---------|-----------|------|
| 组织架构（部门、成员、汇报关系） | `GLOBAL` | 所有人可见，CEO 和各员工共享 |
| 项目全局规则（技术选型、编码规范） | `GLOBAL` | 同组织级 |
| 员工个人信息（角色、性格、擅长领域） | `AGENT(employeeId)` | 仅该员工可见 |
| 员工从会话中学到的技能 | `AGENT(employeeId)` | 仅该员工 |
| 当前会话的临时上下文 | `SESSION(sessionId)` | 仅该会话，TTL = 1d |
| KB 文档摘要 | `GLOBAL` + `kbSourceIds` | 全局可发现，详情指向 KB |
| CEO 决策记录（"CEO说..."） | `GLOBAL` | 组织级重要信息 |
| 用户个人偏好（"我喜欢简洁的回答"） | `AGENT(当前agent)` | 如果用户是个人身份；`GLOBAL` 如果用户是组织身份 |

**禁止**：
- 将 SESSION 范围记忆标记为 GLOBAL（信息泄露风险）
- 将组织级规则标记为 AGENT（导致其他 agent 不知情）

#### 5.4 记忆与知识库的边界（强制）

| | 记忆 (Memory) | 知识库 (KB) |
|--|--------------|-------------|
| **内容** | 一句话语义事实 | 完整文档/chunks |
| **粒度** | 原子化（一条事实） | 结构化的文档段落 |
| **更新** | 频繁（会话→提取→合并） | 低频（用户主动添加） |
| **存储** | SQLite FTS5（关键词） | SQLite 向量（余弦相似度） |
| **TTL** | 按优先级（1d/3d/30d/永久） | 永久（直到用户删除） |
| **作用** | "知道怎么做" | "知道什么" |

**相互引用规则**：
- 记忆引用 KB：通过 `kbSourceIds` 字段（**`string[]`，只存 kbId**）+ `kbSourceSummaries`（`string[]`）；
  ⚠️ **不存 docId** —— 要从记忆反查具体文档必须 JOIN `memory_kb_links`
  （`packages/web/src/services/memory/types.ts` 是真值；本节此前写的
  `[{kbId, docId, kbName, summary}]` 与实现不符，已于 2026-12-06 按实测更正）
- KB 引用记忆：通过 `memory_kb_links` 表（PK `(memory_id, kb_id, doc_id)`；
  失效清理由 sidecar `mklink_verify` 逐条负责 —— plan 166 W2-5）
- **不存储重复内容**：记忆只存摘要，全文在 KB 中
- **概要优先**：检索时优先返回记忆摘要，需要详情时回退到 KB

```
✅ 正确做法:
  memory.content = "项目使用 React 18 + TypeScript"
  memory.kbSourceIds = ["tech-stack"]
  memory.kbSourceSummaries = ["包含完整项目搭建指南"]

❌ 错误做法:
  memory.content = "项目使用 React 18 + TypeScript，以下是完整搭建步骤：..."  (全文，不该放记忆)
```

#### 5.5 记忆提取流程（Session 生命周期约束）

```
Session Start ──→ 读取记忆上下文 ──→ 注入 system prompt
     │                                      │
     │  Auto-Sync:                    onTopicChange:
     │  - 员工信息写入记忆            - quick rules 提取
     │  - 组织架构同步                - topic 标记
     │  - 会话元信息写入              - scratchpad 更新
     │                                      │
     └──────────── Session End ──────────────┘
                              │
                     LLM Extraction (extractor.ts):
                     - 提取事实/偏好/规则/错误/经验
                     - 生成 Episode
                     - 更新 Scratchpad
                     - 建立 KB 引用
                     - 去重后写入存储
```

**开发者必须确保**：
1. 所有 Session 关闭时调用 `sessionHooks.onSessionEnd()`
2. 话题切换时调用 `sessionHooks.onTopicChange()`
3. 不绕过 extractor 直接写 memoryStore

#### 5.6 记忆工具命名与行为规范

| 工具名 | 用途 | 参数 | 行为约束 |
|--------|------|------|---------|
| `memory_add` | 写入一条记忆 | `content`, `type?`, `scope?`, `subject?`, `predicate?`, `tags?` | 自动去重 + 设置重要性 + 记录 source=tool_write |
| `memory_search` | 搜索记忆 | `query`, `maxResults?` | 返回记忆摘要 + 关联 KB 引用 |
| `memory_stats` | 统计概览 | 无 | 返回各类型数量 + 各范围分布 |
| `memory_delete_by_query` | 批量删除 | `query`, `dryRun?` (默认 true) | 必须先 dry-run 确认，再删除 |

**所有记忆工具**必须遵循 "never-throw" 模式（错误编码在返回文本中，而非抛出异常）。

#### 5.7 集成点（Session / Adapter 接入规范）

**任何新的 Session 类型或 Agent Adapter** 接入记忆系统时：

| 接入点 | 必须实现的接口 | 参考实现 |
|--------|-------------|---------|
| 读取记忆上下文 | `UnifiedRetrieval.retrieve(query, sessionContext)` → 注入 system prompt | `SessionPanel/index.tsx` |
| 会话结束提取 | `sessionHooks.onSessionEnd(sessionId, messages)` | `services/memory/sessionHooks.ts` |
| 话题切换 | `sessionHooks.onTopicChange(sessionId, recentMessages)` | 同上 |
| 自动同步 | `autoSync.syncEmployee()` / `syncOrg()` | `services/memory/autoSync.ts` |

**禁止**：
- 在各 adapter 内部自己实现记忆检索逻辑（必须调用 UnifiedRetrieval）
- 在各 adapter 内部自己实现记忆提取（必须通过 sessionHooks）
- 在 session 类型中绕过 memory manager 直接操作 SQLite

#### 5.8 去重规则（禁止覆盖）

记忆系统有 3 层去重，**开发者不可绕过**：

```
Level 1 (写入前): subject + predicate 精确匹配 → 更新旧记录，标记 supersededBy
Level 2 (写入前): 内容相似度 > 0.85 → 合并标签，更新访问计数
Level 3 (每日合并): LLM 审查 → 语义去重、合并重复、删除垃圾
```

**开发者不得**：
- 在 extractor 外自行实现去重（重复编码）
- 在写入前不清查是否有重复（导致记忆膨胀）
- 手动删除 memory_kb_links 而不更新关联的记忆

#### 5.9 文件位置约定（禁止重复实现）

| 功能 | 唯一实现位置 | 禁止在其他位置重复实现 |
|------|------------|---------------------|
| 记忆 CRUD | `services/memory/storage.ts` | 任何 adapter、组件、store slice |
| 记忆提取 | `services/memory/extractor.ts` | 任何 adapter 内的独立提取逻辑 |
| 记忆检索 | `services/memory/retrieval.ts` | adapter 或 session 内的独立检索 |
| 记忆持久化 | SQLite via Tauri invoke | IndexedDB、localStorage、JSON 文件 |
| 知识库检索 | `services/knowledgeBase/retriever.ts` | 任何 adapter 内的独立向量检索 |
| 知识库分块嵌入 | `services/knowledgeBase/chunker.ts` + `embedding.ts` | 独立的 chunk/embedding 实现 |
| 记忆工具 | `services/adapters/memoryTools.ts` | 其他文件中的 memory_* 工具实现 |
| Session 钩子 | `services/memory/sessionHooks.ts` | 分散在各 adapter 的提取逻辑 |

#### 5.10 记忆系统代码变更 Checklist

新增或修改记忆相关代码时，需通过以下检查：

- [ ] 使用 `UnifiedRetrieval.retrieve()` 而非自建检索逻辑
- [ ] 新记忆写入前经过了去重（`addMemoryWithDedup()`）
- [ ] 标记了正确的 `scope`（GLOBAL/AGENT/SESSION）
- [ ] 遵循了记忆-KB 边界（记忆不存全文）
- [ ] 涉及 KB 时建立了 `MemoryKBLink`
- [ ] 使用了 `services/memory/` 下的存储服务而非直接操作 SQLite
- [ ] Session 关闭时调用了 `onSessionEnd()`
- [ ] 工具遵循 "never-throw" 模式
- [ ] 不绕过 extractor 直接写入 memoryStore
- [ ] 新增测试覆盖对应模块

### §6 Pi-AI 编程规范（2026-06-13 起生效）

> 这是 clawdao 的核心开发范式：**基于 Pi-AI 的编程，编写调用 skill+script 优先，固定逻辑的硬编码尽量少做或不做。**
>
> 适用所有涉及 LLM 能力、多步业务流程、工具实现的代码变更。

#### 6.1 核心原则

```
                 ┌──────────────────────────────┐
                 │  Pi-AI Programming Model      │
                 │                               │
                 │  1. SKILL.md 优先声明         │
                 │  2. Script 实现执行体          │
                 │  3. TypeScript 只做薄层编排     │
                 │  4. 硬编码 LLM prompt → 禁止   │
                 └──────────────────────────────┘
```

#### 6.2 代码归属矩阵

每一段代码变更，先判断属于哪一类：

| 代码类型 | 应该写在哪 | 说明 |
|---------|-----------|------|
| **LLM prompt / 指令** | **SKILL.md** (markdown文件) | 让 LLM 自我读取和执行。禁用在 TS 字符串中硬编码 |
| **多步业务流程** | **Script** (.mjs 文件) | 可独立测试、可被 skill 调用、可被 cron 触发 |
| **确定性算法** | **TypeScript** (薄层) | 排序、去重、TTL计算、数据结构操作 |
| **工具定义** | **TypeScript ToolDefinition** (薄层) | 只做参数校验 + execute 调 script |
| **数据持久化** | **TypeScript** (基础设施) | SQLite CRUD、IPC、文件IO |
| **UI/状态管理** | **TypeScript/TSX** | React 组件、Redux slice |

#### 6.3 禁止行为（强制）

| 禁止事项 | 原因 | 正确做法 |
|---------|------|---------|
| ❌ 在 TS 文件中硬编码 LLM prompt（字符串中的长段中文/英文指令） | prompt 变化频繁，硬编码后不可被 LLM 自我感知和修改 | 移到 SKILL.md body |
| ❌ 在 TS 中实现本可由脚本+skill完成的业务流程 | 业务流程变化频繁，改 TS 需要重新编译发布 | 写成 .mjs 脚本，由 TS 编排调用 |
| ❌ 在 adapter/session 内自建 LLM 检索或提取逻辑 | 导致能力分散、无法复用 | 通过 UnifiedRetrieval / sessionHooks 调用 skill |
| ❌ 在 tool execute 中内联超过 50 行的确定性业务逻辑 | 工具定义应该只做薄层参数校验和调用 | 内联逻辑 → script 或 skill |
| ❌ 用 `run_shell` 调脚本但不提供对应的 SKILL.md | 工具需要有声明才能被 LLM 理解和调用 | 先写 SKILL.md，再写脚本 |

#### 6.4 三种模式

##### 模式 A：全 Skill（LLM驱动的工作）

用于**需要 LLM 智能决策**的工作：提取、分析、审查、合并。

```
文件结构:
  skills/<name>.skill.md     ← LLM prompt + 使用说明
  scripts/<name>.mjs         ← 轻量执行脚本（IO + LLM调用 + 输出格式）
  services/<name>.ts         ← ~30-50行 薄层编排

约束:
  - SKILL.md 必须包含完整的输入/输出格式说明
  - Script 必须可独立运行（cat data | node script.mjs）
  - TypeScript 只做：何时调用、调用后处理结果、异常处理
```

##### 模式 B：Script + Tool（确定性工作）

用于**步骤固定但需要编排**的工作：同步、转换、计算。

```
文件结构:
  scripts/<name>.mjs         ← 完整业务逻辑
  services/adapters/<name>Tool.ts  ← ~50行 ToolDefinition（参数校验 + 调 script）

约束:
  - Script 必须接受 JSON stdin、输出 JSON stdout
  - Tool 只做参数校验和错误包装，不实现业务逻辑
  - 如果 script 逻辑涉及 LLM，必须配套 SKILL.md
```

##### 模式 C：纯 TypeScript（基础设施）

用于**确定性、性能敏感、与LLM无关**的工作：存储、IPC、检索排序、UI。

```
文件结构:
  services/<name>.ts         ← 直接实现

约束:
  - 不超过 300 行（超出应考虑是否应拆分为 skill+script）
  - 不能包含 LLM prompt 字符串
  - 确保可独立测试
```

#### 6.5 代码变更 Checklist

新增任何功能时，先回答：

- [ ] 逻辑是否涉及 LLM？→ 走模式 A（SKILL.md + script + TS薄层）
- [ ] 逻辑是否是多步确定性流程？→ 走模式 B（script + Tool）
- [ ] 逻辑是否是基础设施？→ 走模式 C（纯 TS）
- [ ] TS 中是否有超过 3 行的 LLM prompt 字符串？→ 必须移到 SKILL.md
- [ ] 是否有原本可以写成 script 的硬编码逻辑？→ 必须抽出

#### 6.6 参考实例

本项目的 Pi-AI 编程实践：

| 实例 | 模式 | SKILL.md | Script | TS |
|------|------|---------|--------|-----|
| 记忆提取 | A | `skills/memory-extract.skill.md` | `scripts/memory-extract.mjs` → ScriptRunner | `services/memory/extractor.ts` (~30行) |
| 每日合并 | A | `skills/daily-consolidate.skill.md` | `scripts/daily-consolidate.mjs` → ScriptRunner | `services/memory/consolidator.ts` (~30行) |
| 组织同步 | B | `skills/org-sync.skill.md` | `scripts/org-sync.mjs` → ScriptRunner | `services/memory/autoSync.ts` (~30行) |
| KB元数据提取 | A | `skills/kb-meta-extract.skill.md` | `scripts/kb-meta-extract.mjs` → ScriptRunner | `services/memory/kbBridge.ts` (~50行) |
| 记忆搜索工具 | B | — (已有) | — | `services/adapters/memoryTools.ts` (~100行) |
| KB检索工具 | C | — | — | `services/adapters/kbSearch.ts` (~150行) |
| 存储层 | C | — | — | `services/memory/storage.ts` (~300行) |

> **完整设计文档**: `docs/plans/v2/2.16-self-evolution/2026-06-13-004-memory-pi-ai-review.md`

#### 6.7 ScriptRunner — 脚本统一执行入口（强制）

**所有 TS 调用脚本必须通过 `services/scriptRunner.ts`，禁止直接 `spawn`/`fork`/`exec`。**

ScriptRunner 是 TS 和 script 之间的唯一桥梁：

```
TS (薄层编排)
  └→ scriptRunner.run(name, input)
       └→ Pi Gateway POST /api/scripts/run
            └→ import() script module → main(input)
                 └→ 返回 JSON
```

**规则**：
- 每个 `.mjs` 脚本必须导出 `async function main(input)` — 接受 JSON 对象，返回 JSON 可序列化值
- 脚本通过 `fetch('http://localhost:5291/api/llm/chat')` 调用 LLM（经由 Pi Gateway 代理，统一管理 API key）
- TS 层只做参数准备、结果处理、错误包装（每处 ~30 行）
- 脚本注册在 Pi Gateway 的 `script-runner.ts` 注册表中，通过名称引用

> **实现参考**: `docs/plans/v2/2.16-self-evolution/2026-06-13-004-memory-pi-ai-review.md#built-in-infrastructure-scriptrunner`

#### 6.8 分层职责速查

```
层          │ 文件                │ 做什么                         │ 行数
───────────┼─────────────────────┼───────────────────────────────┼─────
SKILL.md   │ skills/*.skill.md  │ LLM prompt + 使用说明          │ ~100
Script     │ scripts/*.mjs       │ 业务执行体（调LLM / 多步流程） │ ~100
TS 编排     │ services/*.ts       │ 何时调用、错误处理、结果映射   │ ~30
TS 工具     │ services/adapters/*.ts│ 参数校验 + 调 ScriptRunner   │ ~100
TS 基础设施 │ services/*.ts       │ 存储/IPC/确定性算法           │ ~300
UI         │ components/*.tsx    │ 渲染 + 事件委托               │ ~200
```

**记住**: 任何超过 300 行的 TS 文件都可能是该被 skill+script 替代的信号。

### §7 严禁残留第三方项目命名空间（2026-06-13 起强制）

> **目标**：ClawDao 是独立产品。代码、注释、SKILL.md、IPC 命令、UI 文本、API 路径、配置键中**禁止**出现任何参考实现、移植来源、开源 fork、协作品牌的字样。
> 这条规范由 AI 编码助手在**生成代码与提交前**主动扫描、拦截、处理。

#### 7.1 禁止出现的命名（白名单 = ClawDao 自己的命名空间）

| 类别 | 禁止出现 | 替代 |
|------|----------|------|
| **产品/平台名** | `openakita`、`OpenAkita`、`OPENAKITA`、`LobsterAI`、`Lobster Ai`、`lobsterai`、`lobster`（含小写/驼峰/连字符） | 一律改写为 `ClawDao`、`CLAWDAO`、`clawdao` |
| **技能 ID 命名空间** | `openakita/skills@xxx`、`OPENAKITA_SKILLS`、`buildOpenakitaCatalog` | 改写为 `clawdao/skills@xxx`，catalog 函数命名为 `buildSkillCatalog` |
| **IM 渠道 type** | `lobster-mail`、`/assets/icons/im/lobster-*.svg` | 改写为 `imap-mail` / `clawdao-*.svg` |
| **前端模块名** | `lobsteraiAdapter.ts`、`openakitaSkills.ts` | 改写为 `services/imChannel/port.ts`、`services/skills/scannedCatalog.ts`（或更准确的业务名） |
| **环境变量** | `OPENAKITA`、`OPENAKITA_*` | 改写为 `CLAWDAO`、`CLAWDAO_*` |
| **配置/产物路径** | `.openakita-origin.json`、`openakita-*` | 改写为 `.clawdao-origin.json`、`clawdao-*` |
| **技能 frontmatter** | `name: openakita/skills@xxx`、`author: openakita` | 改写为 `name: clawdao/skills@xxx`、`author: ClawDao` |
| **函数/变量/类型** | `openakita*`、`lobster*`（出现在业务命名而非第三方 dist 内部） | 重命名为 `clawdao*` / 业务语义名 |
| **生成器正则字面量** | `generate-skill-catalog.ts` 内的 `/^openakita\/skills@/` 等用于**反向拦截**的模式 | ✅ 允许，作为 §7 的反规范化机制 |

> 上面正则字面量是**主动防御**用的：只要出现就会被脚本拦截改写。删除它会让 §7 失效。

#### 7.2 例外清单（明确允许保留的来源标识）

| 位置 | 允许保留 | 原因 |
|------|---------|------|
| `apps/desktop/src-tauri/$HOME/.daoclaw/runtimes/openclaw/openclaw/` | 第三方 runtime 自带 dist 源码 | 由 OpenClaw 项目编译产出，不可改 |
| `apps/desktop/src-tauri/$HOME/.daoclaw/runtimes/openclaw/openclaw/CHANGELOG.md` | 第三方 changelog | 上游项目历史，不修改 |
| `apps/desktop/src-tauri/$HOME/.daoclaw/runtimes/openclaw/openclaw/dist/*.js` | 第三方 runtime 编译产物 | 同上 |
| `package.json` 中依赖包名 `openclaw` / `opencode` 等 | 包管理器按名解析需要 | 仅限包名/版本号，不出现在业务代码 |
| `docs/plans/v{N}/*` 中**解释移植史**的旧 ADR | 历史决策记录 | 在文档 ADR 标题中保留以追溯，但不得影响运行时产物 |

> 上述例外是**只读**的：禁止修改这些文件以"清理字样"。它们是上游项目产物，不属于 ClawDao 代码。

#### 7.3 主动检查清单（生成/修改代码后必跑）

执行命令：

```bash
# 1. 业务代码范围（apps/desktop/src + apps/desktop/scripts + apps/desktop/src-tauri/src）
grep -rEn "openakita|LobsterAI|lobsterai|OPENAKITA" \
  apps/desktop/src apps/desktop/scripts apps/desktop/src-tauri/src 2>/dev/null

# 2. SKILL.md frontmatter 与正文
find packages/web/src/skills -name SKILL.md -print0 | \
  xargs -0 grep -inE "openakita|OpenAkita|OPENAKITA" 2>/dev/null

# 3. skills 脚本（python/sh/mjs）
find packages/web/src/skills -path '*scripts*' \( -name '*.py' -o -name '*.sh' -o -name '*.mjs' \) -print0 | \
  xargs -0 grep -iE "openakita" 2>/dev/null

# 4. 自动生成的 scannedSkills.ts
grep -E "openakita" packages/web/src/services/skills/scannedSkills.ts
```

> 任一命令有非空输出 → 立刻修复后再提交。

#### 7.4 修复策略（不要只替换个别字符串）

1. **重命名模块文件**（不是只改 import 路径）
   - `lobsteraiAdapter.ts` → `services/imChannel/port.ts`
   - `openakitaSkills.ts` → `services/skills/scannedCatalog.ts`（或具体业务名）
   - 旧文件用 `git rm` 删除

2. **批量改写 SKILL.md**
   - frontmatter `name`: `openakita/skills@` → `clawdao/skills@`
   - frontmatter `author`: `openakita` → `ClawDao`
   - 正文中所有大小写 `openakita`/`OpenAkita` → `clawdao`/`ClawDao`
   - 环境变量名 `OPENAKITA` → `CLAWDAO`
   - 配置文件名 `.openakita-origin.json` → `.clawdao-origin.json`

3. **更新生成器**（`scripts/generate-skill-catalog.ts`）
   - 在 `parseFrontmatter()` 内对 `name` 做 `replace(/^openakita\/skills@/, 'clawdao/skills@/')` 兜底
   - 防止后续误植第三方命名空间

4. **重新生成扫描表**
   ```bash
   cd apps/desktop
   npx tsc --target es2022 --module commonjs --esModuleInterop --skipLibCheck \
     --outDir /tmp/skill-gen scripts/generate-skill-catalog.ts
   node /tmp/skill-gen/generate-skill-catalog.js
   ```

5. **类型检查**
   ```bash
   cd apps/desktop && npx tsc --noEmit
   ```

#### 7.5 提交前 Checklist

- [ ] 7.3 的 4 个 grep 命令输出全部为空
- [ ] 旧文件已 `git rm`（不是仅 git mv 后留空文件）
- [ ] `scannedSkills.ts` 重新生成且 `grep openakita` 为空
- [ ] 类型检查无新错误
- [ ] 受影响组件（`DingTalkQrPanel` / `FeishuQrPanel` / `WecomQrPanel` / `PopoQrPanel` / `NimQrPanel` / `WechatyQrPanel` / `ImSettingsTab` / `SkillsTab`）UI 行为未变

#### 7.6 适用范围

- ✅ 本规范适用于 `apps/desktop/src`、`apps/desktop/scripts`、`apps/desktop/src-tauri/src`
- ✅ 适用于 `packages/web/src/skills/**` 下的所有 `SKILL.md` 与脚本
- ❌ 不适用于第三方 runtime 的 `dist/` 与 `CHANGELOG.md`（见 7.2 例外）
- ❌ 不适用于历史 ADR（`docs/plans/**`），但新 ADR 一律使用 ClawDao 命名

---

### §8 本地模型桥接通信：始终使用 Tauri HTTP Proxy（禁止浏览器 fetch）

> **规则**：前端到本地模型 bridge 的所有 HTTP 请求，必须通过 Tauri 的 `invoke('proxy_http_request')` 走 Rust HTTP proxy，禁止使用浏览器 `fetch()`。
>
> 新增本地模型 bridge 或为已有 bridge 增加新端点时，AI 编码助手必须主动应用此规则。

#### 8.1 为什么

本地模型 bridge（Wav2Lip、MuseTalk、FlashHead 等）由模型启动器（EasyServerRuntime）管理，运行在**动态端口**（如 40007）。这些 bridge 是 Python 子进程，**不发送 `Access-Control-Allow-Origin` 头**。Vite 开发服务器（端口 6001）发出的浏览器 `fetch()` 会被 CORS 策略拦截。

#### 8.2 可用封装

`packages/web/src/services/talkingHead.ts` 已封装通用工具函数，直接复用：

```typescript
// CORS-free GET via Tauri Rust HTTP proxy
export async function proxyHttpGet<T = any>(
  url: string
): Promise<{ ok: boolean; data?: T; error?: string }> {
  try {
    const result = await invoke<ProxyHttpResponse>('proxy_http_request', {
      req: { url, method: 'GET' } satisfies ProxyHttpRequest,
    });
    if (result.status >= 200 && result.status < 300) {
      return { ok: true, data: JSON.parse(result.body) as T };
    }
    return { ok: false, error: `HTTP ${result.status}: ${result.body?.slice(0, 200)}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
```

POST 请求（含文件上传）直接使用 `invoke('proxy_http_request')`，传入 `fileField` 和 `formFields` 参数——Rust 端负责从磁盘读取文件，避免大二进制数据经过 JSON 序列化。

#### 8.3 适用范围

| 场景 | 正确做法 | 文件参考 |
|------|---------|---------|
| 模型主调用（POST multipart） | `invoke('proxy_http_request')` | `talkingHead.ts` → `callVideoModel()` |
| 进度轮询（GET /progress） | `proxyHttpGet()` | `videoGenExecutor.ts` → `pollBridgeProgress()` |
| 云端 API 调用（MiniMax-hailuo） | `invoke('proxy_http_request')`（非 CORS 原因，而是复用 Tauri 的 HTTP client 统一管理超时/重试） | `talkingHead.ts` → `callHailuoVideoModel()` |
| 新增 bridge 端点 | 同模式：`proxyHttpGet()`（GET）或 `invoke('proxy_http_request')`（POST） | — |

#### 8.4 与 §4（Bun 优先原则）的关系

两者正交，不冲突：

- **§4** 定义的是业务逻辑层归属决策：跨平台共享逻辑 → Pi Gateway（Bun）；原生能力 → Rust/Tauri
- **§8** 定义的是通信方式决策：浏览器到本地进程的 HTTP 请求 → 必须走 Tauri proxy

Pi Gateway（Bun sidecar 端口 5291）本身也通过 Tauri IPC 与前端通信——前端调 `invoke()`，Rust 端 `proxy_http_request` 再转发给 Pi Gateway。这同样是 CORS-safe 的。**整个前端不直接 `fetch()` 任何非浏览器自身端口。**

#### 8.5 扩展新 bridge 时的操作步骤

当新增一个本地模型 bridge 类型时：

1. 在 `services/xxx.ts` 中创建服务文件
2. 所有 HTTP 请求使用 `invoke('proxy_http_request', { req: { url, method, headers, bodyJson, formFields, fileField } })`
3. 如果有 GET 轮询需求，直接从 `talkingHead.ts` import `proxyHttpGet`
4. 检查是否有浏览器直接 `fetch()` 存在——如有，替换为 proxy 调用
5. 不要假设 bridge 会被配置 CORS 头（Python 子进程不会）

#### 8.6 检查清单

新增或修改本地模型 bridge 通信代码时：

- [ ] 所有请求使用 `invoke('proxy_http_request')` 或 `proxyHttpGet()`，无浏览器 `fetch()` 调用
- [ ] GET 轮询复用 `proxyHttpGet()`（从 `talkingHead.ts` import）
- [ ] POST 文件上传使用 `fileField` + `formFields` 参数（Rust 读磁盘，不传二进制 IPC）
- [ ] 新增的 bridge 服务文件导出了类型安全的请求函数
- [ ] 类型检查通过（`yarn typecheck`）

---

### §9 需求深度理解与不跑偏规范（2026-08-25 起生效）

> **核心原则**：做任何事都必须**深度理解用户需求**，建立在**了解现有功能和代码**的基础上；**只做用户要求的事**，不擅自扩大、缩小或改写 scope。

#### 9.1 行为约束（6 个"不"）

| 约束 | 含义 |
|------|------|
| **不重复** | 同一项改动在一次会话中只做一次；不在多处重复执行同一修改 |
| **不增加** | 不主动添加用户没有要求的内容（新文件 / 新依赖 / 顺手重构 / 补充 doc） |
| **不减少** | 用户要求清单中的每一项都要覆盖，不因为"看起来琐碎"就跳过 |
| **不遗漏** | 把请求拆成可验证子项，逐一交付并报告；完成后回放检查清单 |
| **不跑偏** | 不做与当前需求无关的动作；发现 pre-existing 问题 / 顺手重构机会时，**单列报告**由用户决定 |
| **不擅改**（2026-11-17 增补） | 不擅自改动周边无关内容，**也不擅自改动原有格式与备注**（注释、doc 措辞、缩进风格、导入顺序）；发现别的问题**文字提醒即可，不要顺手改** |

> ⭐ **为什么增补「不擅改」**：行业通用纪律「只改该改的内容」里，前半句（不碰无关内容）已由
> 「不跑偏」覆盖，**后半句（不擅改格式与备注）此前无对应条文** ⇒ 实测中容易出现
> 「顺手把邻近代码重排了 / 把注释删了 / 把 doc 措辞统一了」这类**未授权改动**，
> 它们会污染 review、掩盖真实 diff ⇒ 补成独立一条。


#### 9.2 遇到歧义时的处理

- 优先完成**不依赖答案**的部分
- 只问真正影响结果、或让继续推进**不安全**的歧义
- 把"超出 scope 但显然应该做"的事单列在报告里，等用户拍板——**不要让用户替你判断"要不要顺便修"**
- 不要把"我先猜你可能想要"包装成主动行为；如果不确定，就问

#### 9.3 需要用户确认才执行的动作

以下动作有破坏性、不可逆、或会改变用户可见行为，**必须先问**：

- 改 4 份根本文档（AGENTS.md / STRATEGY.md / coding-standards.md / entity-naming-dictionary.md）
- 改 CI / build pipeline / release 脚本 / 签名 / 校验逻辑
- `git commit` / `git push` / 开 / 删 / 合并远端分支
- 删除文件 / `git rm` / 大段文件改写 / 改 `yarn.lock` / `Cargo.lock`
- 引入新依赖 / 改 `package.json` / 改 `tsconfig.json`
- 改公共接口（store action / IPC command / exported type / event 协议）
- 任何 pre-existing 的 scope 外修复（不论多小，不论看起来多"显然应该顺手"）

#### 9.4 反面教材

**场景 A**：用户说"修一下 usePerformance 的 N/A bug"
- ❌ AI 顺手改了 redux selector、写了一条新规范、清理 3 个无关 warning、commit 并 push
- ✅ AI 只动 `usePerformance.ts`，报告里说"另发现 redux selector warning / 3 个 pre-existing 失败，要修吗？"

**场景 B**：用户说"加一个按钮"
- ❌ AI 把整个页面重构成新组件、调整样式 token、改了 store 结构
- ✅ AI 加按钮 + 必需的 handler；报告里说"此按钮复用现有 store，若要拆组件化请确认"

> **心法**：用户的安全感来自 "agent 按要求精确交付、发现问题清单让我决定"，**不是** "agent 主动扩大 scope、commit 一堆没要求的东西"。
>
> 主动扩大 scope 的破坏：commit 历史被污染 / 回滚成本高 / PR review 噪音大 / 下次会议要花时间解释"为什么我改了一堆没要求的东西"。**只做要求的事，列出发现，由用户决定。**

#### 9.5 与现有纪律的关系

本段是**AI 行为纪律**（agent 如何与用户协作），与下面三段互补：

- **§Cross-Platform Compatibility Requirements**：**代码审查**纪律（代码本身跨平台兼容性）
- **§Development Workflow**：**工作流程**纪律（branch / commit / push / 不散落）
- **§1 ~ §8 全局开发规范**：**代码 / 架构**纪律（硬编码 / 技能优先 / Pi-AI / Bun sidecar / 记忆 / bridge 通信等）

三条合起来保证：
- §1-§8 决定**进 dev 的代码长什么样**
- §Cross-Platform 决定**进 dev 的代码跨平台不出问题**
- §Development Workflow 决定**所有改动都在 dev 上、可追溯**
- **§9 决定 agent 不会把用户没要求的东西塞进 dev**

**强制落地**：本规范为 AI agent 在 ClawDao 工作时的硬约束，违反者（不论有意无意）的产出视为需要返工。如发现 agent 主动扩大 scope，第一时间指出并要求撤回相关改动。
