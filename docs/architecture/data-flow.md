---
title: "ClawDao 数据流（7 个核心数据流）"
type: architecture
status: drafting (v1.0.8 阶段 D)
date: 2026-06-24
last_updated: 2026-06-24
phase: v1.0.8
parent: docs/architecture/ground-truth.md
related: overview.md / module-map.md
---

# ClawDao 数据流（7 个核心数据流）

> **本文档是从代码读出来的真实数据流，不是规划。** 每条流附 `file:line` 引用。
> v1.0.8 阶段 D 产出。配套：`ground-truth.md`（事实表）/ `overview.md`（一图一文）/ `module-map.md`（模块映射）。

---

## 1. 启动序列（从 main() 到 端到端就绪）

```
Tauri 启动 → main.rs → lib.rs → setup() → 13 State 初始化
  ↓
server_runtime 启动 总线子进程 (port 18790)
  ↓
dao_bus 启动 WebSocket 客户端 → 连接总线
  ↓
React main.tsx → 激活 bus discovery → 注册 adapters
  ↓
agentHub slice load → registryLoader 加载 YAML manifest
  ↓
持久化恢复 (DB → Redux state)
```

**关键 file:line**：

| 步骤 | 代码 | 位置 |
|---|---|---|
| 入口 | `main.rs` → `clawdao_lib::run()` | `apps/desktop/src-tauri/src/main.rs:1-10` |
| Tauri builder | `tauri::Builder::default()` | `apps/desktop/src-tauri/src/lib.rs:34-176` |
| 13 State 注册 | `.manage(...)` × 13 | `apps/desktop/src-tauri/src/lib.rs:62-86` |
| 总线子进程启动 | `ServerRuntimeService::start()` | `apps/desktop/src-tauri/src/server_runtime.rs:1-80` |
| WebSocket 客户端 | `DaoModuleBus::start_connection_loop()` | `apps/desktop/src-tauri/src/dao_bus.rs:120-180` |
| React 入口 | `main.tsx` → `setupApp()` | `packages/web/src/main.tsx:1-50` |
| 激活 bus discovery | `activateBusDiscovery()` | `packages/web/src/main.tsx:31` |
| 注册 adapter | `registerWithBus()` | `packages/web/src/services/adapters/base.ts:1-200` |
| YAML 加载 | `registryLoader.loadRegistry()` | `packages/web/src/services/registryLoader.ts:1-150` |

**预计耗时**：1.5-3 秒（总线子进程启动 + WebSocket 握手占大头）。

---

## 2. 用户输入（SessionPanel → Agent → 输出回写）

**这是核心事件驱动流。所有 agent 通信都走这条路径。**

```
用户键盘输入 (SessionPanel.input)
  ↓ dispatch
sendMessagesViaBus() → moduleBus.routeInputText()  [已删，v1.0.2 后由 daoBusSlice.sendBusEvent 替代]
  ↓ Redux thunk
daoBusSlice.sendBusEvent({ type: 'input:text', data: {...} })
  ↓ Tauri invoke
Tauri command: 'send_module_event'  [apps/desktop/src-tauri/src/commands/bus.rs]
  ↓ Rust
dao_bus.send_event() → WebSocket.send()
  ↓ WebSocket (port 18790)
Bus server-runtime broadcast 到所有 registered module
  ↓ 注册的 adapter 接收
adapter.onInputText(event)  [pi / openclaw / opencode / mcp]
  ↓ 处理
adapter.sendOutputToBus({ type: 'output:gen-ai:chat:message', data: {...} })
  ↓
（同上路径反向）WebSocket → Rust → Tauri emit('dao:bus:event') → daoBusSlice 监听
  ↓ dispatch
daoBusSlice 接收到 output 事件 → 更新 agentHub / session slice
  ↓
SessionPanel 重渲染
```

**关键 file:line**：

| 步骤 | 代码 | 位置 |
|---|---|---|
| UI 输入 | `SessionPanel.onSend()` | `packages/web/src/components/SessionPanel/index.tsx` |
| send thunks | `sendBusEvent` | `packages/web/src/store/slices/unified/daoBusSlice.ts:84-93` |
| Tauri command | `send_module_event` | `apps/desktop/src-tauri/src/commands/bus.rs:1-100` |
| Rust 发送 | `DaoModuleBus::send_event()` | `apps/desktop/src-tauri/src/dao_bus.rs:200-300` |
| Adapter 接收 | `BaseAgentAdapter.onInputText` | `packages/web/src/services/adapters/base.ts:200-344` |
| Adapter 输出 | `sendBusEvent` (Redux) → `send_module_event` | 同上 |
| 监听 | `daoBusSlice` listener | `packages/web/src/store/slices/unified/daoBusSlice.ts:120-180` |

**事件类型**：

- `input:text` — 用户输入文本
- `output:gen-ai:chat:message` — Agent 输出
- ~~`output:gen-ai:chat:complete`~~ — 已删除（ADR-034 Stage 3：ceremony，仅 console.log，无消费方）
- ~~`output:gen-ai:tool:call` / `output:clawdao:tool:call`~~ — 已删除（ADR-034 Stage 3a：Plan 25 统一入口 `emitToolCallEvent` → Redux `pushToolCall`/`pushToolResult` 直送 session；不再走 bus 5 跳还原）

---

### 2.1 ADR-034 简化说明（2026-09-02 实施）

工具调用路径从 **5 跳还原（bus 往返）→ 2 跳（Redux 直送）**：

```
旧路径（已删，bus 5 跳）
─────────────────────────
Agent SDK
  ↓ callback
adapter.sendToolCallToBus()
  ↓ Redux thunk + Tauri invoke
dao_bus.send_event() → WebSocket → 总线
  ↓ broadcast
adapter self + WebSocket → Rust (该桥实际从未实现)
  ↓
（dead end：bus 上无消费者，总线无 outbound emit）

新路径（ADR-034，2 跳）
─────────────────────────
Agent SDK
  ↓ callback
adapter → emitToolCallEvent()
  ↓ Redux dispatch（不跨进程）
store.dispatch(pushToolCall({...}))
  ↓
SessionPanel ExecBlock 重渲染
```

详见 [ADR-034](../adr/034-airi-bus-bounded-responsibility.md) + [coding-standards §10.7](../coding-standards.md#107-模块总线职责边界adr-034-衍生)。

---

## 3. 调度系统（Rust 2s 轮询 → 执行任务）

```
ScheduledTaskScheduler (2s 轮询线程)
  ↓ SQL: SELECT * FROM scheduled_tasks WHERE next_run_at <= NOW() AND status='pending'
查询出待执行任务
  ↓
for each task: TaskRunner.execute_task(task)
  ↓
task_runner 调 TaskExecutorRegistry.get_executor(task.executor_type)
  ↓
executor.execute(task.config)
  ↓
executor 写结果到 DB
  ↓
更新 task.status = 'completed' / 'failed'
```

**关键 file:line**：

| 步骤 | 代码 | 位置 |
|---|---|---|
| 调度器入口 | `ScheduledTaskScheduler::start()` | `apps/desktop/src-tauri/src/task/scheduler.rs:1-239` |
| 2s 轮询 | `tokio::time::interval(Duration::from_secs(2))` | `apps/desktop/src-tauri/src/task/scheduler.rs:50` |
| SQL 查询 | `db.list_pending_scheduled_tasks()` | `apps/desktop/src-tauri/src/database/scheduled_task_repo.rs:1-198` |
| 执行 | `TaskRunner::execute_task()` | `apps/desktop/src-tauri/src/task/runner.rs:1-200` |
| 任务注册表 | `TaskExecutorRegistry` | `packages/web/src/services/taskExecutorRegistry.ts:1-200` |

**前端交互**：

- 创建任务：`taskQueue.scheduleTask` thunk → `scheduled_task_create` IPC
- 列表/编辑：`taskQueue.fetchTasks` → `scheduled_task_list`
- 删除：`taskQueue.deleteTask` → `scheduled_task_delete`

**唯一调度源**：v1.0.1 收敛后，TS 30s 轮询 + localStorage + Redux middleware 3 套已删。

---

## 4. 语音输入（mic → STT → input:text 复用 #2 链路）

```
mic 音频流 (useMic 钩子)
  ↓ AudioContext
Web Audio API → VAD (useVAD)
  ↓ 触发 STT (音量过阈值)
useSTT.start()  [Web Speech API / OpenAI Whisper]
  ↓ 流式识别
STT result → 自动 dispatch input:text 事件
  ↓ 复用 #2 链路
（同 #2 "用户输入"）
```

**关键 file:line**：

| 步骤 | 代码 | 位置 |
|---|---|---|
| Mic 采集 | `useMic()` | `packages/web/src/hooks/useMic.ts` |
| VAD 检测 | `useVAD()` | `packages/web/src/hooks/useVAD.ts` |
| STT 引擎 | `useSTT()` | `packages/web/src/hooks/useSTT.ts` |
| Whisper 备选 | `whisperProvider.transcribe()` | `packages/web/src/services/stt/whisperProvider.ts` |
| 发送文本 | 自动 → `sendBusEvent({ type: 'input:text' })` | （同 #2） |

**唤醒词分支**（v1.0.5）：

- 持续 mic 监听（cpal + tract-onnx，Rust 端）
- 检测到唤醒词 → `voice:wake-word-detected` 事件 → 显示 Overlay + 启动 STT

**位置**：`apps/desktop/src-tauri/src/voice/wakeword.rs`

---

## 5. Avatar 渲染（已删除 —— 见 §12）

> **v1.0.39 / P0-1 现状（2026-12-13）**：VRM / Live2D 渲染链路已彻底删除
> （ADR-023），本节原描述的 `AvatarPanel/VRMStage.tsx` / `Live2DStage.tsx` /
> `live2dZipLoader.ts` / 4 个 preset 模型、以及随包分发的 `live2dcubismcore.min.js`
> （Live2D 专有许可）**都已从仓库移除**。形象渲染的唯一路径见
> **§12 舞台 B2 端到端（LiveAct 远程服务）**；`avatarType` 现在只有
> `'real'` / `'none'` 两个值，历史值在读取时降级为 `'none'`。

---

## 6. 本地模型（AIGCPanel config.json → 启动 AIGC 服务）

```
用户在 ModelTab 选择本地模型 config.json
  ↓ File picker
localModelConfig.parse(filePath)
  ↓ JSON.parse + field validation
LocalModelInfo = { id, name, platform, arch, version, ... }
  ↓ 校验 platform/arch 兼容
localModelConfig.validate(info, currentOs, currentArch)
  ↓
modelSlice.addModel(info)
  ↓ 持久化到 Redux + DB
db.insert_model(model_info)
  ↓
用户在 ModelTab 启动该模型
  ↓ dispatch
aigcSlice.launchModel(modelId)
  ↓ Tauri invoke
AIGC service start  [aigc_runtime state]
  ↓
subprocess spawn (EasyServerRuntime)
  ↓ 健康检查
GET http://localhost:{port}/health
  ↓
status = 'running'
  ↓
**— 以下为模型启动后的通信阶段 —**
  ↓
前端通过 Tauri Rust HTTP proxy 与模型 bridge 通信
（浏览器 fetch() 被 CORS 拦截，必须走 Tauri proxy）
  ↓ invoke('proxy_http_request')
Rust HTTP 客户端（非浏览器环境，无 CORS 限制）
  ↓
模型 bridge API（POST /video_generate, GET /progress, GET /health）
  ↓
结果经 Tauri IPC 返回前端
```

**通信阶段的 CORS 约束**：

本地模型 bridge 运行在动态端口（如 40007），不发送 `Access-Control-Allow-Origin` 头。因此**禁止**使用浏览器 `fetch()` 直接请求本地模型。所有通信必须通过 `invoke('proxy_http_request')` 走 Tauri Rust HTTP proxy。

已封装的工具函数：
- `proxyHttpGet<T>()` — CORS-free GET 请求（`services/talkingHead.ts`）
- `invoke('proxy_http_request', { req })` — 通用 POST/PUT 请求，支持 multipart 文件上传

详细规范见 AGENTS.md §8。

**关键 file:line**：

| 步骤 | 代码 | 位置 |
|---|---|---|
| 解析 | `localModelConfig.parse()` | `packages/web/src/services/localModelConfig.ts:1-300` |
| 校验 | `localModelConfig.validate()` | `packages/web/src/services/localModelConfig.ts:300-450` |
| 持久化 | `modelSlice.addModel` | `packages/web/src/store/slices/modelSlice.ts:1-200` |
| 启动 | `aigcSlice.launchModel` | `packages/web/src/store/slices/aigcSlice.ts:1-300` |
| 运行时 | `EasyServerRuntime::start()` | `apps/desktop/src-tauri/src/aigc/easy_server.rs:1-200` |
| CORS-free GET | `proxyHttpGet()` | `packages/web/src/services/talkingHead.ts:64-82` |
| CORS-free POST（multipart） | `invoke('proxy_http_request')` | `packages/web/src/services/talkingHead.ts:162-163` |
| 进度轮询 | `pollBridgeProgress()` | `packages/web/src/services/videoGenExecutor.ts:54-61` |

**schema 校验**：

- 必填字段：id / name / platform / arch / version
- 平台兼容：当前 OS 与 config 的 platform 字段匹配
- 架构兼容：x86_64 / arm64 匹配
- 版本语义：semver

---

## 7. 持久化（DB 写入 + 启动恢复）

```
任意 dispatch 触发的 state 变更
  ↓ 持久化中间件 / thunk
对应 repo.insert / update / delete
  ↓ SQLx
SQLite 持久化
  ↓ WAL
data/wal-{n}.log
  ↓
checkpoint 周期合并到主 DB

启动时：
  ↓ main.rs → setup()
Database::new(app_dir)  → migrations::run_migrations(&pool)
  ↓ schema 同步
每个 slice 启动时 fetch 自己的数据
  ↓ dispatch
Redux state 填充
```

**关键 file:line**：

| 步骤 | 代码 | 位置 |
|---|---|---|
| DB 初始化 | `Database::new()` | `apps/desktop/src-tauri/src/database/mod.rs:35-58` |
| 迁移 | `migrations::run_migrations()` | `apps/desktop/src-tauri/src/database/migrations.rs:1-1165` |
| Schema 定义 | `database/schema.rs` | `apps/desktop/src-tauri/src/database/schema.rs:1-538` |
| Repo 抽象 | `core_repo / employee_repo / ...` | `apps/desktop/src-tauri/src/database/*_repo.rs` |
| 启动恢复 | `store.init()` | 各 slice 自带 `init` thunk |

**schema 当前表数**（28 个）：

- agent / instance / scheduled_task / log / telemetry / memory / real_avatar_model
- knowledge_base / knowledge_document / knowledge_chunk / knowledge_chunk_meta
- employee / org / org_canvas / org_member
- session / message / turn
- provider / model
- cron / cron_log
- character / character_card
- skill / skill_history
- task / aigc_task
- file_metadata / voice_clip
- 等等

**当前 WAL 大小**（生产）：约 50-200 MB（依使用频率）。

---

## 8. v1.0.3 拆分时如何保持数据流不变

v1.0.3 拆分超长文件是**物理拆分**（纯 move），不修改业务逻辑。拆分原则：

1. **schema.rs**：仅 struct 定义，不允许 impl。`mod.rs` 仅实现。
2. **每个 `*_repo.rs`**：仅包含一个 `impl Database { ... }` 块 + 相关 `impl FromRow`。与 `mod.rs` 共享 `super::Database`。
3. **mod.rs**：保留 `Database::new()` + 跨 repo 共享的 helpers（`cosine_similarity` / `parse_embedding_json` / `tokenize_for_fts`）。
4. **零行为变化**：所有 28 个表的 CRUD 调用方式不变；外部 `commands/db.rs` 调 `db.method()` 路径不变。

**校验方法**：

- `cargo expand` 对比拆分前后 AST
- DB dump diff：拆分前后 import 同一 dump 验证
- 13 个 integration test 跑通（`cargo test --test database_test`）

---

## 9. 与 v1 战略的对应

| 数据流 | 战略目标 |
|---|---|
| #1 启动 | P0 单一入口（13 State 注册） |
| #2 用户输入 | P1 Agent 调度 + P2 统一对话 |
| #3 调度 | P1 Agent 调度（5 层自演化基础） |
| #4 语音 | P4 语音（唤醒词 + STT/TTS） |
| #5 Avatar | **v1.0.0 ~ v1.0.22**：VRM / Live2D（**v1.0.27 删**）<br>**v1.0.25 ~ v1.0.27+**：B2 真实视频输出（见 #12） |
| #6 本地模型 | P5 AIGC（语音克隆 / 视频数字人） |
| #7 持久化 | P10 第三方扩展（数据可移植） |
| **#10 Capability 路由（v1.0.23）** | **5 维 capability 路由 + Qwen 一次配齐** |
| **#11 A4 attempt 4 步流程（v1.0.24）** | **员工自演化 + 老板页 review** |
| **#12 B2 真实视频端到端（v1.0.25）** | **LiveAct 远程服务 + lipSync 复用** |
| **#13 C3 录播时序（v1.0.26）** | **mp4 + srt + json 三件套 + workspace** |

---

---

## 10. Capability 路由（v1.0.23 Provider 4 能力）

> **v1.0.23 新增。** 把 `providerCatalog` 从 LLM-only 扩展到 5 capability（llm / omni / embedding / tts / asr）。

### 10.1 5 维 selection

```typescript
interface ProviderSelection { llm; omni; embedding; tts; asr; }

const selectProviderFor = (state, cap) => {
  const id = state.selection[cap]
  return CATALOG.find(p => p.id === id && p.capabilities.includes(cap))
      ?? CATALOG.find(p => p.capabilities.includes(cap))!
}
```

### 10.2 时序：用户配置 Qwen (DashScope)

```
用户打开 Settings → Providers
  ↓
providerSlice 扫描 .env 检测 DASHSCOPE_API_KEY
  ↓
用户点击「推荐配置」按钮
  ↓
setSelection({ llm: 'qwen', omni: 'qwen', tts: 'qwen', asr: 'qwen', embedding: 'qwen' })
  ↓
ProviderCatalog 验证：Qwen supports 5 capabilities ✓
  ↓
5 个 capability tab 全部 ✅
```

### 10.3 时序：TTS 调用时路由

```
UI 调用 voice/ttsProvider.synthesize("hello", { voice: 'Cherry' })
  ↓
selectProviderFor(state, 'tts') → Provider(id='qwen', capabilities=[..., 'tts', ...])
  ↓
new QwenTtsProvider(provider).synthesize(...) → AudioBuffer
  ↓
UI 播放音频

Fallback path:
  selectProviderFor(state, 'tts') → Provider(id='web-speech', capabilities=[])
  ↓
  WebSpeechTtsProvider.synthesize(...) → window.speechSynthesis
```

### 10.4 涉及文件

- `packages/shared-utils/src/providerCatalog.ts`（schema + CATALOG）
- `packages/web/src/store/providerSlice.ts`（selection + selectProviderFor）
- `packages/web/src/services/voice/ttsProvider.ts`
- `packages/web/src/services/voice/asrProvider.ts`
- `packages/web/src/services/lipSync/embeddingProvider.ts`
- `packages/web/src/components/SettingsPanel/ProviderSettings/`

### 10.5 §10 单一机制

TTS / ASR / Embedding 三个独立 service 路由层是**唯一**实现位置。**禁止**绕过 `selectProviderFor` 直接调具体 provider 实现。

---

## 11. 员工 A4 attempt 4 步流程（v1.0.24）

> **v1.0.24 新增。** 把数字员工从「固定 prompt」演化为「基于 attemptState 引擎的可审计自演化」。

### 11.1 4 步流程

```
[1] attempt 生成
    - LLM / 用户行为触发
    - 写 attempt_states (status='pending') + attempt_events (seq=1)
    - 计算 promotion_tier (micro / minor / major) + required_approval_mode
    - 写 promotion_records (state='pending')

[2] checkpoint
    - SQLite CHECK 约束验证：3 档 tier × 3 档 mode 严格对齐
    - micro → auto / minor → user_confirm / major → admin_only

[3] user review
    - micro: 自动 review（不弹通知）
    - minor: 老板页 AttemptReview 弹 approve / reject
    - major: AdminVerifyDialog 输 owner_id 二次验证

[4] promotion 应用
    - approved → 实际修改 EmployeeRecord + audit log
    - rejected → 写 attempt_events 标记 not_promoted
    - rolled_back → 任何时刻可回滚（v1.0.24 留接口到 v1.1+）
```

### 11.2 时序：minor attempt（user_confirm）

```
LLM 触发 attempt (kind='prompt_update', tier='minor')
  ↓
AttemptEngine.generate() → INSERT attempt_states + promotion_records
  ↓
老板页 Review 面板订阅 pendingPromotions
  ↓
用户查看 diff（原 prompt / 新 prompt / 触发原因）
  ↓
用户点击「Approve」
  ↓
AttemptEngine.review(promotionId, 'approve')
  ↓
UPDATE promotion_records (state='approved', reviewer=user_id, reviewed_at=now)
  ↓
UPDATE attempt_states (status='succeeded', finished_at=now)
  ↓
UPDATE employee_records (promotion applied)
  ↓
老板页 PromotionList 显示新条目
```

### 11.3 时序：kill -9 恢复（durability）

```
进程正常运行
  ↓
attempt.create BEGIN TRANSACTION + INSERT + COMMIT
  ↓
❌ kill -9 (COMMIT 已完成)
  ↓
进程崩溃
  ↓
SQLite WAL 自动持久化（已 COMMIT 的事务）
  ↓
新进程启动
  ↓
SELECT * FROM attempt_states WHERE id=... → 完整记录
  ↓
状态正确，attempt 视为已发生过
```

### 11.4 涉及文件

- `apps/desktop/src-tauri/src/employee/attemptState.rs`（Rust 引擎）
- `apps/desktop/src-tauri/migrations/2026_07_15_attempt_state.sql`（3 张表）
- `packages/web/src/services/employee/attemptEngine.ts`
- `packages/web/src/components/BossPage/AttemptReview.tsx`
- `packages/web/src/components/BossPage/PromotionList.tsx`
- `packages/web/src/components/BossPage/AdminVerifyDialog.tsx`

### 11.5 引擎层兜底

```sql
-- AGENTS guardrails 在 SQLite CHECK 约束层强制
CHECK (
  (promotion_tier='micro' AND required_approval_mode='auto') OR
  (promotion_tier='minor' AND required_approval_mode='user_confirm') OR
  (promotion_tier='major' AND required_approval_mode='admin_only')
)
```

即使 TS / Rust 层代码 bug，DB 也拒绝违反 3 档对齐。

---

## 12. 舞台 B2 端到端（v1.0.25 LiveAct 远程服务）

> **v1.0.25 新增。** 用 LiveAct 真实视频输出替换 VRM/Live2D 主路径。

> **2026-08-13 更新（ADR-028）**：B2 实现改归属 clawdao-live-studio。本节时序中「ClawDao ↔ liveact-server」的直接链路变为「ClawDao 薄壳 → live-studio → liveact-server」；gRPC 不再强制（HTTP 起步）。

### 12.1 首次启动：连接 liveact-server

```
用户打开 Settings → Stage
  ↓
显示 LIVEACT_SERVER_URL 输入框（默认 http://localhost:50051）
  ↓
用户输入 URL + 点击「测试连接」
  ↓
Rust gRPC client → liveact_server.GetInfo()
  ↓
返回 AvatarInfo { model_name: 'liveact', output_fps: 30, ... }
  ↓
✅ 「liveact-server 已就绪」
```

### 12.2 时序：上传 1 张照片

```
用户点击「上传照片」
  ↓
photoUpload.ts 验证格式（jpeg/png）+ 大小（< 10MB）
  ↓
Tauri command liveact_set_avatar(session_id, image_data, format)
  ↓
Rust gRPC client → liveact_server.SetAvatar()
  ↓
liveact-server 检测人脸 + crop + 加载模型
  ↓
SetAvatarResponse { success: true }
  ↓
缓存 photo session_id（后续 GenerateStream 需要）
```

### 12.3 时序：实时对话（音频驱动视频流）

```
TTS 流式合成 PCM（员工说 "你好"）
  ↓
lipSync (RMS 分析 → viseme 权重 A/E/I/O/U)
  ↓
双路送入 liveact_client.generate_stream(session_id, audio, viseme)
  ↓
Rust gRPC → liveact-server GenerateStream(audio, viseme)
  ↓
LiveAct 模型推理（PyTorch + GPU）→ H264 视频帧
  ↓
VideoChunk 流式回传
  ↓
WebCodecs VideoDecoder.decode(EncodedVideoChunk)
  ↓
VideoFrame → Canvas 渲染（30fps）
  ↓
用户看到数字人实时说话
```

### 12.4 涉及文件

- `apps/desktop/src-tauri/proto/avatar.proto`
- `apps/desktop/src-tauri/src/services/liveact_client.rs`（Rust gRPC）
- `packages/web/src/services/liveact/liveactClient.ts`（TS 包装）
- `packages/web/src/services/liveact/photoUpload.ts`
- `packages/web/src/services/liveact/avatarWebCodecs.ts`
- `packages/web/src/services/liveact/gpuDetect.ts`
- `packages/web/src/components/StagePanel/`
- `infra/docker/liveact-server.Dockerfile`
- `docs/extension/liveact-server-deployment.md`

### 12.5 降级策略

| 阶段 | B2 不可用时 |
|---|---|
| v1.0.25 ~ v1.0.26 | 临时降级到 v1.0.22 AvatarPanel VRM |
| v1.0.27+ | 显示引导页（**不**回退 VRM，§10 收尾） |

---

## 13. 直播 C3 录播时序（v1.0.26 workspace + 视频合成）

> **v1.0.26 新增。** 录制 B2 视频流 + TTS 音频 + ASR 转写 = mp4 + srt + json 三件套。

> **2026-08-13 更新（ADR-028）**：C3 实现改归属 clawdao-live-studio。本节时序的执行主体从 ClawDao 变为 live-studio（ffmpeg 合成消费 video-factory）；三件套格式与 workspace 路径约定不变。

### 13.1 时序：手动录制（30 秒对话）

```
用户点击 "● REC" 按钮
  ↓
recordingService.start() → validateWorkspace + spawn ffmpeg
  ↓
ffmpeg sidecar (stdin/stdout pipes, kill_on_drop)
  ↓
INSERT recordings (status='recording')

循环（每 20ms）：
  liveact-server VideoChunk → stdin.write(video)
  TTS PCM (20ms) → stdin.write(pcm)
  ASR 转写 → INSERT recording_segments (seq, video_start_ms)
  ↓

用户点击 "■ STOP"
  ↓
stdin.close() → ffmpeg 自动 flush + exit
  ↓
INSERT recordings (status='completed', mp4_path, srt_path, json_path)
  ↓
buildSrt() + buildJson() → 写入 workspace
  ↓
老板页 RecordingsTab 显示新条目 + 播放按钮
```

### 13.2 时序：自动录制（3 条件满足）

```
autoEvaluator 累积 user_speech_duration + employee_speech_duration
  ↓
3 条件检查：
  - user_speech ≥ 30s ✓
  - employee_speech ≥ 30s ✓
  - 5s 内无 cancel ✓
  ↓
auto_start_recording(sessionId) → 同 #13.1 流程
```

### 13.3 时序：SRT 字幕生成（用 B2 视频流时间戳）

```
累积 ASR 转写事件：[{ text, timestampMs (来自 VideoChunk.timestampMs), speaker }, ...]
  ↓
buildSrt(events)：
  1\n00:00:00,500 --> 00:00:03,200\n[user] 你好
  2\n00:00:03,500 --> 00:00:06,800\n[employee] 你好
  ↓
写入 {id}.srt（用 B2 视频流时间戳，**不用本地时钟**）
```

### 13.4 失败恢复（磁盘满 / ffmpeg 崩溃）

```
ffmpeg.write failed (disk full) → UPDATE recordings (status='failed', error='disk_full')
  ↓
UI 提示「录制失败：磁盘空间不足」+ ffmpeg.kill()

SIGCHLD detected (ffmpeg crashed) → UPDATE recordings (status='corrupt', error='ffmpeg_crashed')
  ↓
UI 提示「录制损坏」+ ffmpeg.kill()
```

### 13.5 涉及文件

- `apps/desktop/src-tauri/src/recording/videoRecorder.rs`（ffmpeg sidecar）
- `apps/desktop/src-tauri/src/recording/workspace.rs`
- `apps/desktop/src-tauri/migrations/2026_08_05_recording.sql`
- `packages/web/src/services/recording/recordingService.ts`
- `packages/web/src/services/recording/autoEvaluator.ts`
- `packages/web/src/components/RecordingPanel/`
- `packages/web/src/components/BossPage/RecordingsTab.tsx`
- `docs/extension/recording-workspace.md`

### 13.6 workspace 跨平台路径

| OS | 默认 workspace |
|---|---|
| macOS | `~/Movies/clawdao/recordings/` |
| Linux | `~/Movies/clawdao/recordings/` |
| Windows | `%USERPROFILE%\\Videos\\clawdao\\recordings\\` |

用户可在 Settings → Recording 改 `recording.workspace_path`。

---

> **v1.0.8 阶段 D 产出（原始 §1-§9）。** 后续 v1.0.23+ 增量（§10-§13）随 sub-phase 落地。
> 数据流基线对齐：[docs/features/2026-07-02-provider-4-capabilities.md §端到端时序图](../features/2026-07-02-provider-4-capabilities.md) / [2026-07-09-employee-self-evolution-a4.md](../features/2026-07-09-employee-self-evolution-a4.md) / [2026-07-16-photo-driven-stage-b2.md](../features/2026-07-16-photo-driven-stage-b2.md) / [2026-07-30-recording-c3.md](../features/2026-07-30-recording-c3.md)
> 与 `ground-truth.md`（事实表）+ `overview.md`（一图一文）+ `module-map.md`（模块映射）共同构成架构基线。
> 下游 v1.0.9 文档基线、v1.2+ 功能演进均以此为事实依据。
