# 嵌入式服务后端总览

> 版本：v1.1.1（plan 006 之后）  
> 配套字典：[docs/conventions/entity-naming-dictionary.md §3.41–3.46](../conventions/entity-naming-dictionary.md)  
> 配套计划：`docs/plans/v2/2.16-self-evolution/2026-06-22-006-embedded-services-architecture.md`

本文档回答两个常见问题：

1. `setup-embedded-services` 这个名字直义是什么？
2. ClawDao 后端到底要启动哪些服务、它们叫什么？

---

## 0. 一句话总结

| 阶段 | 启动的事 | 数量 |
|---|---|---|
| 构建期 | `setup-embedded-services`（脚本） | 1 |
| AppState 内存中持有、自动 `.start()` | `taskScheduler` + （已 stub 的）`serverRuntime` | 1 真服务 |
| 渲染端按需拉起 | `agentServer`（Bun 侧 Pi Agent，:18790） + `agentRuntime`（外部 agent 进程） + `aigcRuntime`（本地模型） + `imGateway`（IM 网关） | 4 类 |
| 持续存活但无 `.start()` 的桥接器/状态机 | `db` / `daoBus` / `employeeChannel` / `policyEngine` / `remoteProxy` | 5 个 |
| Tauri 插件 | shell / opener / store / dialog / fs / autostart / updater / global-shortcut | 8 个 |

整个后端的核心只有 **两个名字**：

- 构建：`setup-embedded-services`（"准备 embeddedService 的脚本"）
- 运行：`agentServer`（"唯一一个 embeddedService 实例本身"）

---

## 1. `setup-embedded-services` 的名字直义

文件名是动词短语，逐词拆开就是 **"setup (the) embedded services"** —— 把"嵌入式服务"准备好的脚本。

| 词 | 直接语义 |
|---|---|
| `setup` | **build-time provisioning**（构建期供应/装配），**不是**运行期启动。干的事：下载运行时二进制、装 npm 依赖、把 vendor 包物化到正确路径 |
| `embedded` | **embedded into the .app**（嵌入到 .app 里），跟 bundled 同义。指 `apps/desktop/src-tauri/resources/embedded/<name>/` 这棵资源树 |
| `services` | 复数。目录里可能挂多个 sidecar 进程（Bun 跑的 Hono + Pi runtime 等）。**当前只有一个实例：`agent-server`** |

### 1.1 它跑在什么时候

```
┌──────────────┐      ┌────────────────────────┐      ┌──────────┐
│  CI / dev    │ ──▶  │ setup-embedded-services │ ──▶  │ tauri     │
│  yarn build  │      │ (beforeBuildCommand)    │      │ build     │
└──────────────┘      └────────────────────────┘      └──────────┘
       │                         │                          │
       │  builds the bundle      │  populates:              │  copies:
       │  resources/embedded/    │  - bin/bun(.exe)         │  <resource>/embedded/...
       │  agent-server/{bin,      │  - deps/node_modules/    │  into
       │  deps,vendors,src,      │  - vendors/openclaw/     │  .app/Contents/Resources/
       │  manifest.json}          │    node_modules/         │  embedded/agent-server/
       │                         │                          │
       │                         ▼                          ▼
       │              resources/embedded/agent-server/  .app/Contents/Resources/...
```

输出路径是构建机的 `packages/clawdao/`。

**关键区分**：这个脚本**不是运行期 starter**。真正的运行期启动是后面 Rust 调 `services::embedded::AgentServerService::start()` 干的事。

### 1.2 字典语境

按 [§3.42 `embeddedService`](../conventions/entity-naming-dictionary.md) 规范：

- 它**服务的对象** = `embeddedService`（一个 `resources/embedded/<name>/manifest.json` 描述的进程）
- 它**消费的运行时** = `embeddedRuntime`（Bun，§3.46）
- 它**为 vendor 物化** = `vendor`（§3.43，如 `vendors/openclaw/`）

所以 "setup embedded services" 放回字典语境 = **"准备 embeddedService 的 Bun 运行时 + 自身依赖 + vendor 包"**。

---

## 2. 后端服务清单

分四组，按"被谁拉起 / 何时拉起"切分。

### 2.A 构建期（CI / dev 跑 `yarn build` 之前）— 1 个

| 规范名 | 入口 | 触发 | 作用 |
|---|---|---|---|
| `setup-embedded-services`（脚本名） | `apps/desktop/scripts/ci/setup-embedded-services.cjs` | `tauri.conf.json` 的 `beforeBuildCommand` | 物化 `resources/embedded/agent-server/{bin,deps,vendors}/`；TIMEOUT + RETRY + npmmirror fallback；清错平台二进制 |

**添加第二个服务（如 `vision-worker`）只需**：
1. `mkdir resources/embedded/vision-worker`
2. 写 `manifest.json`
3. 提交。**零 Rust / 配置改动**。

### 2.B 运行期 AppState 持有的服务 — 12 个

定义在 `apps/desktop/src-tauri/src/lib.rs` 的 `AppState` 结构体里，全部在 `setup` 阶段 `new()` / `manage`。**几乎都不"启动进程"**，是状态机/管理器/桥接器本身。

| 规范名（字典） | AppState 字段 | 类型 | 是否自动 `.start()` | 备注 |
|---|---|---|---|---|
| — | `db` | `Database` | 否（`Database::new` 初始化 SQLite） | 持久层 |
| — | `dao_bus` | `DaoModuleBus` | 由 server-runtime 起来后再 `connect()` | 模块总线客户端，连到 agent-server WebSocket |
| §3.2 `agent` | `agent_runtime` | `AgentRuntime` | **on demand**（`spawn_agent` / `start_local_service`） | 外部 agent 进程生命周期 |
| — | `aigc_runtime` | `aigc::easy_server::EasyServerRuntime` | **on demand**（`start_local_service`） | 本地模型管理 |
| §3.23 `scheduledTask` | `task_runner` | `TaskRunner` | 否（被 `task_scheduler` 调） | 任务执行器 |
| §3.23 `scheduledTask` | `task_scheduler` | `ScheduledTaskScheduler` | **✅ `task_scheduler.start()` 自动启动** | Rust 调度器，cron/interval/once |
| — | `wake_word` | `voice::WakeWordService` | 内部自启（构造函数） | 唤醒词监听 |
| §3.10 `employee` | `employee_channel` | `EmployeeChannel` | 否 | Employee 消息通道 |
| — | `policy_engine` | `core::security::PolicyEngine` | 否 | 安全策略 |
| §3.39 `imGateway` | `im_gateway` | `IMGatewayManager` | **on demand**（`start_gateway`） | 飞书/钉钉/微信 |
| — | `remote_proxy` | `RemoteProxyState` | 否（按需转发） | 远程代理 |
| §3.41 `agentServer` | `gateway` | `GatewayService`（= `AgentServerService` 别名） | **on demand**（渲染端调 `gateway_start`） | **唯一真正的嵌入式 sidecar** |

**自动启动的只有 1 个**（在 `lib.rs:201-210`）：

- `taskScheduler` — Rust 调度器，**不**依赖外部 sidecar 进程，保证 cron/interval/once 在桌面应用里能可靠触发
- `serverRuntime`（plan 006 起是 stub）：调用 `start()` 会返回 `Err("ServerRuntimeService is superseded by AgentServerService...")`，让 `match` 走 `Err` 分支打一行 warning 继续。`dao_bus.connect()` 那一坨也在 Err 分支里，所以现在 dao_bus 在 app 启动时**不会**自动连 WebSocket — 这部分功能未来要从 agent-server 端拿出来（plan 006 Phase 1 的内容）

### 2.C 运行期实际起的进程 — 1 个

| 规范名 | 资源路径 | 端口 | 何时启动 | 谁负责 |
|---|---|---|---|---|
| **`agentServer`** | `packages/clawdao/` | **18790** | 渲染端首次调 `gateway_start` / `gatewayService.startGateway()` | `services::embedded::AgentServerService::start()` |

它内部通过 Hono + Pi runtime 暴露：

| HTTP 路径 | 来源模块 | 用途 |
|---|---|---|
| `GET /api/health` | `src/launcher.ts` | 健康检查（无 auth） |
| `POST /api/ceo/prompt` | `src/launcher.ts` | 驱动 CEO 会话 |
| `POST /api/employee/:id/prompt` | `src/launcher.ts` | 驱动 Employee 会话 |
| `GET /api/sessions` | `src/launcher.ts` | 列出会话 |
| `POST /api/llm/chat` | `src/launcher.ts` | 直接 LLM 调用 |
| `GET /api/llm/providers` | `src/launcher.ts` | 列出 Pi 已注册的 provider |
| `POST /api/scripts/run` | `src/script-runner.ts` | 调注册脚本 |
| `GET /api/scripts/list` | `src/script-runner.ts` | 列注册脚本 |
| `GET /api/memory/cron/list` | `src/memory-cron.ts` | 记忆定时任务 |
| `POST /api/memory/cron/run` | `src/memory-cron.ts` | 触发记忆定时任务 |
| `GET /api/cron/pending` | `src/cron-service.ts` | 排空到期任务队列（前端 250ms 轮询） |

### 2.D Tauri 插件 — 8 个

不直接是 service，但跟"后端"相关。在 `lib.rs:78-115` 一次性 `plugin(...)` 初始化，没有独立 `start()`。

| 插件 | 作用 |
|---|---|
| `tauri-plugin-shell` | 调外部 shell 命令（受限） |
| `tauri-plugin-opener` | 打开 URL/文件 |
| `tauri-plugin-store` | 持久化 KV 存储 |
| `tauri-plugin-dialog` | 文件/消息对话框 |
| `tauri-plugin-fs` | 沙箱内文件 I/O |
| `tauri-plugin-autostart` | 开机自启（macOS LaunchAgent / Windows 注册表） |
| `tauri-plugin-updater` | 自动更新（v1.1+ 已硬化） |
| `tauri-plugin-global-shortcut` | 全局快捷键（Cmd+Shift+A/S/O/C） |

---

## 3. 调用图（文字版）

```
Tauri 2.0 shell (Rust)
│
├─ [build-time] setup-embedded-services.cjs
│   └─ outputs resources/embedded/agent-server/{bin,deps,vendors,src,manifest.json}
│       └─ bundled into .app/Contents/Resources/embedded/agent-server/ by tauri build
│
└─ [run-time] lib.rs : .setup()
    │
    ├─ AppState = {
    │     db, daoBus, agentRuntime, aigcRuntime,
    │     taskRunner, taskScheduler,           ──▶ taskScheduler.start() ✅
    │     wakeWord, employeeChannel, policyEngine,
    │     imGateway, remoteProxy, piGateway    ◀── piGateway = AgentServerService alias
    │   }
    │
    ├─ (deprecated) serverRuntime.start()   ◀── returns Err in plan 006; just logs
    │
    ├─ tray::init_tray() + global_shortcut.register()
    │
    └─ [on demand] renderer's gatewayService.startGateway()
        └─ invoke('gateway_start')
            └─ services::embedded::AgentServerService::start()
                ├─ load_manifest()  (resources/embedded/agent-server/manifest.json)
                ├─ resolve_bin()    (bin/bun or bin/bun.exe by host)
                ├─ deps check       (deps/node_modules/)
                ├─ spawn Command::new(bin).arg(entry)
                └─ wait_for_health(:18790, /api/health, 5s)
                    └─ [Bun process alive] → ServiceInfo { status: Running }
```

---

## 4. 常见误区

| 误区 | 实际 |
|---|---|
| "`setup-embedded-services` 是启动服务的脚本" | 它是**构建期 provisioning**，运行期启动是 Rust 调 `AgentServerService::start()` |
| "Pi Gateway 是独立服务" | plan 006 之后已合并到 `agentServer`，旧名 `piGateway` 与 `pi_gateway_*` 命令名**已在 v1.0.33 fix-21 全部作废**（现为 `gateway_*`） |
| "有多个 sidecar 在跑" | 当前只有 `agentServer` 一个 embedded sidecar；`serverRuntime` 是 stub；未来加 `vision-worker` 才会有第二个 |
| "Bun / Node 都行" | plan 006 "Bun only — no Node"。`embeddedRuntime` 条目里 `node` / `nodeRuntime` 标 ❌ |
| "agent-server 启动时 dao_bus 自动连" | plan 006 起 dao_bus 不再自动连，serverRuntime 是 stub，bus 连接那块代码在 `Err` 分支里，bus 状态管理需要 Phase 1 重新设计 |
| "Tauri 插件算服务" | 插件是 `.plugin(...)` 一次性初始化的，没有 `.start()` 生命周期；`AppState` 之外的 8 个"非 service" |

---

## 5. 关联文档

- [adding-third-party-services.md](./adding-third-party-services.md) — 怎么加第二个 embeddedService
- [agent-manifest-spec.md](./agent-manifest-spec.md) — `manifest.json` 字段详解
- [adapter-development.md](./adapter-development.md) — `BaseAgentAdapter` 接口（TS 侧）
- [self-evolution.md](./self-evolution.md) — `taskScheduler` 调度的 cron/interval/once 任务
- [rust-ts-boundary-gotchas.md](./rust-ts-boundary-gotchas.md) — IPC 边界踩坑
- [entity-naming-dictionary §3.41–3.46](../conventions/entity-naming-dictionary.md) — 命名规范
- plan 006 embedded-services-architecture — 重构计划
