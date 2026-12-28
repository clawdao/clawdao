---
title: "ClawDao 架构总览"
type: architecture
status: drafting (v1.0.8 阶段 B)
date: 2026-06-24
parent: docs/architecture/ground-truth.md
related: docs/STRATEGY.md / docs/CHARTER.md
---

# ClawDao 架构总览

> **本文档基于 `ground-truth.md` 的代码事实，描述 ClawDao 当前架构。** 不是目标架构，不是规划，是 v1.0 启动时的实际状态。
> 一图一文。
>
> ⚠️ **时效说明（2026-12-28）**：本文是 v1.0.8 时点的代码考古快照。自 v1.0.33 起，产品形态已变为「一个 npm 包 + 一条命令 + 浏览器即用」（Bun gateway 为运行时核心，Tauri 退为可选壳，Rust 不再承载业务逻辑）；现行架构以仓库根 [README.md「架构」](../../README.md#架构) 与 [AGENTS.md](../../AGENTS.md) 为准，本文保留作为演进记录。

---

## 0. 一句话

> ClawDao = Tauri 2 桌面壳 + Rust IPC 中间层 + Redux 状态层 + 单一 Rust WebSocket 桥（→ 总线嵌入式服务）+ 多 adapter agent 运行时。

---

## 1. 架构图

```
┌────────────────────────────────────────────────────────────────────┐
│                    Tauri 2 Desktop Shell (Rust)                     │
│  ┌──────────────────────────────────────────────────────────────┐  │
│  │  lib.rs: 13 Tauri State fields (核心 6 + 业务 7)               │  │
│  │  - db / dao_bus / server_runtime / task_runner / task_scheduler│ │
│  │  - agent_runtime / gateway                                    │  │
│  │  - aigc_runtime / wake_word / employee_channel / policy_engine│ │
│  │  - im_gateway / remote_proxy                                 │  │
│  └──────────────────────────────────────────────────────────────┘  │
│  ┌─────────────────┐  ┌─────────────────┐  ┌──────────────────┐  │
│  │  database/      │  │  plugins/        │  │  task/             │  │
│  │  - schema.rs 538 │  │  - mcp.rs        │  │  - scheduler.rs   │  │
│  │  - mod.rs 4116   │  │  - ...           │  │  - poller.rs       │  │
│  │  (v1.0.3 拆分)  │  │  (7 MCP command) │  │  - runner.rs       │  │
│  └─────────────────┘  └─────────────────┘  └──────────────────┘  │
│  ┌─────────────────┐  ┌─────────────────┐  ┌──────────────────┐  │
│  │  core/           │  │  dao_bus.rs      │  │  services/         │  │
│  │  - bus.rs        │  │  (单一 WS 桥)    │  │  - embedded.rs     │  │
│  │  - ...           │  │  - route_event   │  │  - ...             │  │
│  └─────────────────┘  └─────────────────┘  └──────────────────┘  │
│  ┌──────────────────────────────────────────────────────────────┐  │
│  │  commands/ (26 个 Tauri command 文件)                          │  │
│  │  agent / bus / db / scheduled_task / fs / gpu / mcp / ...      │  │
│  └──────────────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────────────┘
        ↑ invoke() / emit()      ↓ listen('event', ...)
┌────────────────────────────────────────────────────────────────────┐
│                   React 19 + Redux (Renderer)                      │
│  ┌──────────────────────────────────────────────────────────────┐  │
│  │  App.tsx (1471 行, 17 useState)                               │  │
│  │  - 视图路由 + 截图 + 弹窗 + 账号 + 更新 + CEO 聊天            │  │
│  │  - 已规划拆到 app/ 子目录 (v1.0.3 阶段 2)                     │  │
│  └──────────────────────────────────────────────────────────────┘  │
│  ┌──────────────────────────────────────────────────────────────┐  │
│  │  Redux Store (32+ slices)                                     │  │
│  │  - agentHub / agentRuntime / pipeline / settings / session     │  │
│  │  - daoBus (统一 bus slice, v1.0.2 替代 airiBusSlice)         │  │
│  │  - employee / org / stage / turn / capability / ceoChat       │  │
│  │  - taskQueue / taskHistory / scene / stageEntity / file       │  │
│  │  - artifact / ttsHistory / imGateway / agentPreset           │  │
│  │  - voiceLibrary / modelSlice / aigcSlice / marketplaceSlice    │  │
│  │  - realAvatar / knowledgeBase / delegation / presetLibrary      │  │
│  │  - teamRuntime / orgEditor / taskCenter                       │  │
│  └──────────────────────────────────────────────────────────────┘  │
│  ┌─────────────────┐  ┌─────────────────┐  ┌──────────────────┐  │
│  │  services/       │  │  services/       │  │  services/         │  │
│  │  adapters/       │  │  piRuntime-      │  │  moduleBus         │  │
│  │  - base.ts 344   │  │  Manager.ts      │  │  (已替换)         │  │
│  │  - pi.ts 426     │  │  (single bus     │  │                    │  │
│  │  - openclaw 775  │  │   dispatch pt)   │  │  →  redux          │  │
│  │  - opencode 493  │  │                  │  │    daoBusSlice     │  │
│  │  - mcp.ts 312    │  │                  │  │    .recentEvents   │  │
│  │  (BaseAgent-     │  │                  │  │                    │  │
│  │   Adapter 抽象)  │  │                  │  │                    │  │
│  └─────────────────┘  └─────────────────┘  └──────────────────┘  │
└────────────────────────────────────────────────────────────────────┘
                              ↓ dispatch (Redux thunks)
┌────────────────────────────────────────────────────────────────────┐
│            bus server-runtime (Bun + Pi) - Embedded               │
│  - 模块总线 WebSocket hub (port 18790)                            │
│  - 35+ LLM Provider 集成 (26 Pi 内置 + 7 自研 + 2 第三方)        │
│  - Chat / Agent / MCP / Embeddings / Sessions                       │
└────────────────────────────────────────────────────────────────────┘
```

---

## 2. 一文（200 字）

ClawDao 是一个 Tauri 2 桌面应用，由 13 个 Tauri State fields 驱动。Rust 端有 5 大模块（database / plugins / task / dao_bus / services），其中 `database/` 在 v1.0.3 拆为 schema.rs（538 行，28 struct 定义）和 mod.rs（4116 行，5 个 impl Database）。**事件总线职责已收窄**（ADR-034）：Rust `DaoModuleBus`（`dao_bus.rs`）是**单一** WebSocket 客户端与总线 server-runtime 通信，但仅承担 (a) 模块发现（`module:announced` / `module:de-announced` / `registry:modules:sync`）与 (b) IM sidecar 出口（`output:gen-ai:chat:message`）；其它"看起来像 bus 事件"的事件一律走 Redux `dispatch` 或 Tauri `emit/invoke`/`listen`，不再绕总线。adapter 通过 `BaseAgentAdapter` 的 `registerBusConsumer` / `sendBusEvent` 方法（v1.0.2 改为 dispatch Redux thunks）发收仅限上述两类事件。React 端有 32+ Redux slices，统一了原本分散的 v2.11 阶段 16+ slice；agent 注册走 `registryLoader` 动态加载 YAML manifest，但 4 个 adapter 单例仍硬编码（v1.0.6 部分完成）。调度系统（Rust 2s 轮询 + `scheduled_task_create` IPC）是唯一调度路径，TS 端的 30s 轮询和 localStorage 调度已在 v2.10 删除。MCP 通过 7 个 Tauri command 暴露（保留 stdio transport），Provider 注入统一通过 `modelRegistry` Redux slice。

---

## 3. 核心约束

1. **Rust 是唯一 bus 客户端**：adapter 全部通过 `daoBusSlice` Redux thunks 通信，无 N+1 WebSocket
2. **bus 职责边界**（ADR-034）：bus 只服务跨进程的"模块发现 + IM 出口"；其余事件走 Redux / Tauri emit/invoke，不再上总线（详见 [coding-standards §10.7](../coding-standards.md#107-模块总线职责边界adr-034-衍生)）
3. **调度系统单一**：Rust `task/scheduler.rs` 2s 轮询是唯一调度源
4. **Provider 单一来源**：`state.model.entries`（Redux）3 个 adapter 共享
5. **结构定义 + 实现分离**：`database/schema.rs` 仅定义（不改），`database/mod.rs` 仅实现
6. **测试基线 97.7%**：1030 TS + 45 Rust = 1075/1100，25 个失败为 pre-existing

---

## 4. 与 STRATEGY.md 的关系

| STRATEGY §3.x 战略目标 | 当前架构支撑情况 |
|---|---|
| P1 Agent 调度 | ✅ Rust 2s 轮询 + 4 adapter (待完全注册驱动) |
| P2 统一对话 | ✅ pipeline.ts 事件驱动 + employee / session / ceoChat slices |
| P3 数字人 | 快照时为 VRM / Live2D / Real Avatar 3 类 + LipSync；**VRM / Live2D 已于 v1.0.27 移除（ADR-023）**，舞台与录播改由独立应用 clawdao-live-studio 提供（ADR-028），数字人出镜仍在路上 |
| P4 语音 | ✅ STT/TTS 多 Provider + VAD + 唤醒词 (wake_word state) |
| P5 AIGC | ✅ EasyServerRuntime (aigc_runtime) |
| P6 知识库 | ✅ KnowledgeBaseRecord + embedding pipeline |
| P7 多平台 IM | ✅ IMGatewayManager (im_gateway) + wechaty |
| P8 桌面能力 | ✅ Overlay / 托盘 / 快捷键 / 截图 |
| P9 嵌入式服务 | ✅ services/embedded.rs (Bun 启动) |
| P10 第三方扩展 | ✅ Agent SDK + Skills + Provider（待完全开放）|

---

## 5. v1.0 后的演进方向

详见 `docs/STRATEGY.md §6 阶段战略`：
- v1.2 数字员工自演化（5 层能力：cron / CEO / 工具调用 / 记忆 / 包管理）
- v1.3 多模态生产管线（语音克隆 / 视频数字人 / 字幕 / 一键成片）
- v1.4 Agent 生态开放（市场 v2.0 + 第三方运行时）
- v1.5 质量 + 可观测性（性能 / 错误 / 用户行为监控）

---

> 配套：v1.0.8 阶段 A `ground-truth.md`（事实表）+ 阶段 C `module-map.md`（模块映射）+ 阶段 D `data-flow.md`（7 个数据流）。
