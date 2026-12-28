---
title: "ClawDao 模块映射"
type: architecture
status: drafting (v1.0.8 阶段 C)
date: 2026-06-24
parent: docs/architecture/ground-truth.md
related: overview.md / data-flow.md
---

# ClawDao 模块映射

> **本文件列出每个模块的一行职责 + 关键依赖。** 详细职责见 `ground-truth.md`。

---

## 1. Rust 模块（src-tauri/src/）

### 1.1 顶层模块（lib.rs:8-27）

| 模块 | 一行职责 |
|---|---|
| `core` | 核心抽象：bus / policy |
| `database` | SQLite 持久化（v1.0.3 拆为 schema + mod） |
| `dao_bus` | 单一 WebSocket 桥（→ 总线）|
| `task` | 任务调度（2s 轮询）+ 执行 |
| `agent_runtime` | Agent 进程管理（legacy）|
| `server_runtime` | 总线子进程管理 |
| `aigc` | AIGC 任务执行（语音克隆 / 视频数字人）|
| `voice` | 唤醒词 + STT/TTS 桥 |
| `commands` | 28 个 Tauri command 文件（见 §1.2）|
| `services` | 嵌入式服务管理（agent-server）|
| `plugins` | Tauri 插件（mcp / fs / symlink / updater）|
| `windows` | 窗口管理（Overlay / 主窗口）|
| `im_gateway` | 多平台 IM 网关 |
| `remote_proxy` | 远程代理（DDN Hub）|
| `docker` / `ffmpeg` / `virtual_camera` | 业务扩展 |
| `port_allocator` / `tray` / `shortcut` / `capture` | 基础设施 |

### 1.2 commands/（28 个 Tauri command 文件）

| 文件 | 职责 |
|---|---|
| `bus.rs` | module_bus 状态 / 路由 |
| `db.rs` | 通用 DB 操作 |
| `scheduled_task.rs` | 调度任务 CRUD（含 cron 解析）|
| `agent.rs` / `agent_preset.rs` | Agent 管理 |
| `employee.rs` / `org.rs` / `org_canvas.rs` / `org_editor.rs` | 数字员工 + 组织架构 |
| `scene.rs` / `stage.rs` / `real_avatar.rs` | 形象 + 舞台 |
| `memory.rs` / `knowledge_base.rs` | 记忆 + 知识库 |
| `gateway.rs` | 本地 gateway 服务 |
| `services.rs` / `updater.rs` | 嵌入式服务 + 自动更新 |
| `im.rs` / `voice.rs` / `fs.rs` / `gpu.rs` | IM / 语音 / 文件 / GPU |
| `skills.rs` / `watcher.rs` | 技能 + 文件监视 |
| `mod.rs` / `app.rs` / `system.rs` | 命令注册 + 通用 |

### 1.3 database/（v1.0.3 拆分）

| 文件 | 行数 | 职责 |
|---|---|---|
| `schema.rs` | 538 | 28 个 struct 定义 + 5 个 import |
| `mod.rs` | 4116 | 5 个 `impl Database` + 16 个 `impl FromRow` |

后续可拆 mod.rs（4116 → 8 子文件）：
`init.rs` / `agent_repo.rs` / `session_repo.rs` / `employee_repo.rs` / `org_repo.rs` / `telemetry_repo.rs` / `memory_repo.rs`

---

## 2. TypeScript 模块（packages/web/src/）

### 2.1 services/（业务服务层）

| 子目录/文件 | 职责 |
|---|---|
| `adapters/` | Agent Adapter 抽象 + 4 实现（pi / openclaw / opencode / mcp）|
| `memory/` | 记忆系统（manager / storage / types / workspace）|
| `cron/` | Cron 服务（V1 自演化）|
| `http/` | HTTP 客户端 |
| `llm/` | LLM Provider 抽象 |
| `avatar/` | 形象渲染（快照时为 VRM / Live2D / Real Avatar；**v1.0.27 起 VRM / Live2D 路径已移除**，真实视频输出改由 clawdao-live-studio 提供）|
| `imChannel/` | IM 渠道实现 |
| `executors/` / `aigcStageExecutors.ts` | AIGC 任务执行器 |
| `agentRouter.ts` | Agent 路由（中央）|
| `pipeline.ts` | 事件驱动管道 |
| `modelRegistry.ts` / `modelCatalog.ts` | 模型注册（Provider 注入统一源）|
| `providerFactory.ts` / `providerResolver.ts` | Provider 抽象（已统一）|
| `registryLoader.ts` | YAML 动态加载 |
| `cronRegistrationService.ts` | Cron 注册 |
| `piRuntimeManager.ts` | Pi 运行时管理（中央）|
| `daoBusSlice.ts` (在 slices/unified/) | 单一 bus Redux slice（v1.0.2 替代 moduleBus）|

### 2.2 components/（UI 组件）

| 子目录 | 职责 |
|---|---|
| `SessionPanel/` | 多 Agent 会话面板（中央）|
| `AvatarPanel/` | 形象渲染面板 |
| `SettingsPanel/` | 设置（20+ tabs，ModelTab 2106 行待拆）|
| `VideoPanel/` | 视频 / 任务中心 |
| `AgentHub/` | Agent 中心（选择 / 详情）|
| `Overlay/` / `Screenshot/` | 桌面浮层 + 截图 |
| `KnowledgeBase/` / `Marketplace/` / `FileManager/` | 知识 / 市场 / 文件 |
| `PackageManager/` / `RichEditor/` / `FireworksGame/` | 包 / 富文本 / 游戏 |
| `about/` / `account/` / `avatar/` / `common/` / `cowork/` / `settings/` / `shared/` / `task/` / `update/` | 业务组件 |
| `AppContextMenu.tsx` / `ErrorBoundary/` / `OnboardingWizard.tsx` / `LanguageSelector.tsx` | 顶层组件 |

### 2.3 features/（v2.x 自演化功能模块）

| 模块 | 职责 |
|---|---|
| `agent-manager/` | Agent 生命周期管理 |
| `employee-tab/` | 员工 Tab 入口 |
| `org-editor/` | 组织架构编辑器 |
| `role-settings/` | 角色设置 |
| `task-center/` | 任务中心（已统一 dashboard）|
| `team-runtime/` | 团队运行时 |
| `delegation-chain/` | 委派链 |
| `preset-library/` | 预设库 |

### 2.4 store/（Redux 状态）

| 顶层 slice | 职责 |
|---|---|
| `agentHubSlice.ts` | Agent 注册表 + installed |
| `agentRuntimeSlice.ts` | Agent 实例运行时 |
| `pipelineSlice.ts` | 事件管道状态 |
| `settingsSlice.ts` | 全局设置 |
| `sessionSlice.ts` | 会话 |
| `modelSlice.ts` | Provider 统一源（v1.0.7 收敛）|
| `aigcSlice.ts` / `marketplaceSlice.ts` | AIGC / 市场 |
| `imGatewaySlice.ts` / `knowledgeBaseSlice.ts` | IM / 知识库 |
| `realAvatarSlice.ts` / `taskSlice.ts` | 形象 / 任务 |

| slices/（细分） | 职责 |
|---|---|
| `daoBusSlice.ts` (unified/) | **单一 bus slice**（v1.0.2 替代 airiBusSlice）|
| `employee.slice.ts` / `org.slice.ts` / `stage.slice.ts` / `turn.slice.ts` | 数字员工 / 组织 / 舞台 / 轮次 |
| `capability.slice.ts` / `ceoChat.slice.ts` / `taskQueue.slice.ts` | 能力 / CEO / 任务队列 |
| `taskHistory.slice.ts` / `scene.slice.ts` / `stageEntity.slice.ts` | 任务历史 / 场景 / 舞台实体 |
| `file.slice.ts` / `artifact.slice.ts` | 文件 / 制品 |
| `ttsHistory.slice.ts` / `agentPreset.slice.ts` / `orgEditor.slice.ts` | TTS / 预设 / 组织编辑 |
| `voiceLibrary.slice.ts` / `teamRuntime.slice.ts` | 语音库 / 团队运行时 |

| middleware/ | 职责 |
|---|---|
| `teamRuntime.middleware.ts` | 团队运行时中间件 |

---

## 3. packages/（monorepo 共享包）

| 包 | 职责 |
|---|---|
| `shared-types/` | 跨包类型定义（AgentConfig / AgentInstance / Task 等）|
| `shared-utils/` | 共享工具（logger / ws-connection / v1.0.4 已落）|
| `agent-sdk/` | 第三方 Agent SDK（外部进程接入）|
| `im-gateway-generic/` | 通用 IM 网关（**已归档到 docs/archive/v2/**，v1 cleanup 删除）|
| `ddn-client-hub/` | DDN Hub 客户端 |

---

## 4. registry/（Agent 清单）

| 文件 | spec 完整度 |
|---|---|
| `opencode.yml` | ✅ 完整（detect / install / runtime 全填）|
| `openclaw.yml` | ✅ 完整 |
| `pi.yml` | ⚠️ 空 spec（intentional — Pi 是 TS SDK，不是 subprocess）|
| `index.json` | 入口（4 个 agent 列表）|

---

## 5. 跨模块依赖图（核心）

```
app/ (React) ←── store/ (Redux) ←── services/ (TS business) ←── services/tauri.ts (IPC) ←── commands/ (Tauri Rust) ←── database/ (SQLite) + dao_bus/ (WebSocket) → 总线
                                                                                                                              ↑
                                                                                                                       agent-server (Bun)
```

读法：UI 触发 Redux action → business service 处理 → invoke Tauri IPC → Rust command → DB 写入 / 总线调用 → 事件回流 → 业务订阅 → Redux 更新 → UI 渲染。

---

> 详细数据流（7 个：启动 / 用户输入 / Agent 执行 / 语音 / Avatar / 本地模型 / 持久化）见 `data-flow.md`。
