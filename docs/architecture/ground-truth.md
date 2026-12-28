---
title: "ClawDao 代码事实表（ground-truth）"
type: architecture
status: drafting (v1.0.8 部分完成)
date: 2026-06-24
last_updated: 2026-06-24
phase: v1.0.8
parent: docs/plans/v1/02-code-archaeology.md
---

# ClawDao 代码事实表（ground-truth）

> **本文档是从代码读出来的事实表，不是目标架构。** 每条结论附 `file:line` 引用。
> 2026-06-24 v1.0.8 启动：分批阅读 6 个核心入口，产出事实表。
> 本文件 = 阶段 A 产出（其他 3 篇 overview.md / module-map.md / data-flow.md 待写）。

---

## 0. 核心数字

| 指标 | 数值 | 来源 |
|---|---|---|
| Tauri State 字段数 | **13**（不是 plan 估的 16）| `apps/desktop/src-tauri/src/lib.rs:62-86` |
| App.tsx 行数 | 1471 | `packages/web/src/App.tsx:1471` |
| App.tsx `useState` 数 | 17 | `packages/web/src/App.tsx` grep |
| database.rs 行数 | 4632 | `apps/desktop/src-tauri/src/database.rs:4632` |
| database.rs `struct` 数 | 28 | `apps/desktop/src-tauri/src/database.rs:1-538` |
| database.rs `impl Database` 块数 | 5（at 543, 2232, 2359, 2660, 2749, 4053）| grep |
| pipeline.ts 行数 | 248 | `packages/web/src/services/pipeline.ts:248` |
| moduleBus.ts | **不存在**（已被 `store/slices/unified/daoBusSlice.ts` 替代）| grep |
| Test 文件数 | 100 | `apps/desktop` 全部 .test.ts |
| 测试通过 | 1030 | 跑 `yarn vitest run --globals` 2026-06-24 |
| 测试失败（pre-existing）| 19 + 6 Rust | 跑 `yarn vitest run` + `cargo test --lib` |

---

## 1. lib.rs 事实表（13 Tauri State）

`apps/desktop/src-tauri/src/lib.rs:62-86`

| State 字段 | 类型 | 职责 | v3 类别 |
|---|---|---|---|
| `db` | `Arc<Mutex<Database>>` | SQLite 持久化 | 核心 |
| `server_runtime` | `ServerRuntimeService` | 总线子进程管理 | 核心 |
| `dao_bus` | `DaoModuleBus` | 单一 WebSocket 桥（→ 总线）| 核心 |
| `agent_runtime` | `AgentRuntime` | Agent 进程管理（legacy）| 核心 |
| `aigc_runtime` | `EasyServerRuntime` | AIGC 任务执行 | 业务 |
| `task_runner` | `TaskRunner` | 任务执行 | 核心 |
| `task_scheduler` | `ScheduledTaskScheduler` | 任务调度（2s 轮询）| 核心 |
| `wake_word` | `WakeWordService` | 唤醒词 | 业务 |
| `employee_channel` | `EmployeeChannel` | 数字员工通道 | 业务 |
| `policy_engine` | `PolicyEngine` | 策略引擎 | 业务 |
| `im_gateway` | `IMGatewayManager` | IM 网关 | 业务 |
| `remote_proxy` | `RemoteProxyState` | 远程代理 | 业务 |
| `gateway` | `Arc<GatewayService>` | 本地 gateway 服务 | 核心 |

**v2.11 决议"核心 vs 业务"分类**（理论）：
- 核心（6）：db / dao_bus / task_runner / task_scheduler / server_runtime / gateway / agent_runtime
- 业务（7）：aigc_runtime / wake_word / employee_channel / policy_engine / im_gateway / remote_proxy
- 待评估：agent_runtime（legend）

---

## 2. App.tsx 17 个 useState 分类

`packages/web/src/App.tsx`

| useState | 类别 | v3 目标位置 |
|---|---|---|
| `activeView` | 视图路由 | AppLayout |
| `screenshotMode` | 截图状态 | ScreenshotFlow |
| `screenshotResult` | 截图结果 | ScreenshotFlow |
| `accountSession` | 账号 | AccountBridge |
| `loginModalOpen` | 弹窗 | AccountBridge |
| `feedbackModalOpen` | 弹窗 | AccountBridge |
| `aboutModalOpen` | 弹窗 | AccountBridge |
| `updateDialogOpen` | 弹窗 | AccountBridge |
| `handoverModalOpen` | 弹窗 | AccountBridge |
| `productsModalOpen` | 弹窗 | AccountBridge |
| `accountMenuOpen` | UI 状态 | AppLayout |
| `showOnboarding` | UI 状态 | AppLayout |
| `appVersion` | 应用元数据 | AppLayout |
| `updateStatus` | 自动更新 | AccountBridge |
| `updateSettings` | 自动更新 | AccountBridge |
| `updateToastDismissed` | 通知 | AppLayout |
| (1 个遗漏未找到，可能在 `processingRef` 周围)| 内部 | — |

**v1.0.3 拆分目标**（未开始）：
- AppLayout.tsx 5-7 个 useState（activeView, screenshotMode/result, accountMenuOpen, showOnboarding, appVersion, updateToastDismissed）
- AccountBridge.tsx 5-6 个 useState（accountSession, loginModalOpen, feedbackModalOpen, aboutModalOpen, updateDialogOpen, handoverModalOpen, productsModalOpen, updateStatus, updateSettings）
- ScreenshotFlow.tsx 2 个 useState（screenshotMode, screenshotResult）
- CeoChatHandler.tsx（处理 CEO 聊天去重 + agent 切换）— 从 useState 散落中提取

---

## 3. 调度系统（已收敛）

| 系统 | 状态 | 位置 |
|---|---|---|
| Rust 2s 轮询 | ✅ active | `apps/desktop/src-tauri/src/task/scheduler.rs:1-239` |
| TS 30s 轮询 | ❌ deleted | n/a |
| localStorage 调度 | ❌ deleted | n/a |
| Redux middleware 调度 | ❌ refactored | n/a |

`scheduleTask` thunk 直接调 `scheduled_task_create` IPC。3 套系统已收敛为 1 套。

---

## 4. 事件总线（已收敛）

| 链路 | 状态 |
|---|---|
| `BaseAgentAdapter` WebSocket | ❌ deleted (commit 2404d10) |
| 4 个 adapter 内 WebSocket | ❌ deleted |
| `daoBusSlice` Redux slice | ✅ active |
| `BaseAgentAdapter.registerBusConsumer` → `registerConsumer` thunk | ✅ |
| `BaseAgentAdapter.sendBusEvent` → `sendBusEvent` thunk | ✅ |
| `daoBusSlice.recentEvents` ← Rust `app.emit('dao:bus:event')` ← 总线 WebSocket | ✅ |

**N+1 连接问题已解决**。所有 adapter 通过单一 Rust 桥发收 bus 事件。

---

## 5. MCP（已就位）

| 指标 | 数值 |
|---|---|
| Tauri commands | 7（`mcp_start_server`, `mcp_stop_server`, `mcp_list_servers`, `mcp_is_running`, `mcp_initialize_server`, `mcp_list_tools`, `mcp_call_tool`）|
| 文件位置 | `apps/desktop/src-tauri/src/plugins/mcp.rs`（不再是 `mcp_manager.rs`）|
| 前端调用 | `mcpBridge.startServer/listTools/callTool` 等 |
| 1s timeout | ✅ fixed（v2.11 审计的问题已修）|

**决策：保留 stdio MCP**（HTTP MCP 是大工程，不在 v1.0.5 范围）。

---

## 6. Provider 注入（已统一）

| Adapter | Provider 来源 |
|---|---|
| Pi | `state.model.entries`（Redux）|
| OpenClaw | `state.model.entries`（Redux）|
| OpenCode | `state.model.entries`（Redux）|
| MCP | n/a（工具协议）|

**所有 adapter 共享 `modelRegistry` + `providerFactory` + `providerResolver`**。3 套独立的"硬编码 Provider 列表"已统一为 1 套 Redux state。

---

## 7. Adapter 动态注册（partial）

| Adapter | 注册方式 | 状态 |
|---|---|---|
| Pi | `new PiEmployeeAdapter()`（硬编码 singleton）| ⚠️ |
| OpenClaw | `new OpenClawAdapter()` singleton 导出 | ⚠️ |
| OpenCode | `new OpenCodeAdapter()` singleton 导出 | ⚠️ |
| MCP | `new McpAdapter()` singleton 导出 | ⚠️ |

`registryLoader.ts` 动态加载 YAML manifest（`/registry/agents/{pi,openclaw,opencode}.yml`），但 4 个 adapter 仍是硬编码的 singleton 导入。**完全注册驱动需要把 piRuntimeManager 改为 `spec.type` → adapter class 映射**（v1.0.6 遗留）。

---

## 8. 测试基线（pre-existing 失败）

| 类别 | 通过 | 失败 | 备注 |
|---|---|---|---|
| TS（vitest）| 1030 | 19 | 集中在 talkingHead / modelRegistry / skillRegistry |
| Rust（cargo）| 45 | 6 | `commands::fs` 文件系统路径 |
| **合计** | **1075** | **25** | 与 v1.0.x 重构无关，pre-existing |

---

## 9. v3 入口：v1.0.x 解决 vs 待办

### 已完成（v1.0.x 收敛期）
- ✅ 命名清理（entity-naming-dictionary, .agents/）
- ✅ 测试基础设施（tauri-mock, websocket-mock, store-factory, Rust 集成测试模板）
- ✅ 3 套调度 → 1 套
- ✅ N+1 Bus → 单连接
- ✅ MCP IPC 暴露
- ✅ Provider 注入统一

### 待办（v1.0.x 内）
- ⏳ 6 个超长文件拆分（database.rs 4632 行最大）
- ⏳ G2: 9 P0 模块测试覆盖（71/71 已通过，3 待建 + 1 编译错）
- ⏳ Adapter 动态注册 singleton 化
- ⏳ 5 类共享代码（部分已落 shared-utils）

### v1.0 之后
- v1.2 数字员工自演化
- v1.3 多模态生产管线
- v1.4 Agent 生态开放
- v1.5 质量 + 可观测性

---

> **本文档是 v1.0.8 阶段 A 产出。** overview.md / module-map.md / data-flow.md 待续。
> 用法：所有 v3 后续决策（v1.2+ 实施、代码评审、PR 检查）都应参考此事实表。
