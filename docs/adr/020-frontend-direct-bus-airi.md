---
title: "ADR-020: 事件总线热路径重构 — React 前端直连 AIRI server-runtime（v1.0.x）"
type: adr
status: proposed
date: 2026-06-30
last_updated: 2026-06-30
author: Codex
parent: docs/plans/v1/01-core-convergence.md
decides: v1.0.x 数据路径收敛（5 跳 → 1 跳）
audience: 维护者 / 贡献者 / AI 编码助手
related: ADR-018（root document 例外条款先例）/ v1.0.2 单一 Rust 桥 / v1.0.6 内嵌 Node.js sidecar
---

# ADR-020: 事件总线热路径重构 — React 前端直连 AIRI server-runtime

## 0. 状态

**提议** — 2026-06-30，等待用户与核心维护者评审。

**关联决策**：

- v1.0.2 单一 Rust 桥收敛（`docs/plans/v1/01-core-convergence.md` v1.0.2 子阶段）— **不替代，是其热路径版本**
- v1.0.6 内嵌 Node.js sidecar（`docs/archive/v1/v1.0.6-embedded-nodejs-sidecar.md`）— **不重开**
- ADR-018 root document 例外条款先例 — 本 ADR 复用其「经 ADR 授权修改 root document」机制

> **superseded by ADR-034（2026-09-02）**：本 ADR 关于"前端直连 AIRI 总线"的设想在落地时发现工具调用链路无 Rust 桥可达 UI（`app.emit("dao:bus:event", …)` 始终未实现）。ADR-034 改走更窄路径：(a) 工具调用走 Redux `pushToolCall`/`pushToolResult`（Plan 25），(b) bus 收敛到只剩"模块发现 + IM 出口"两类事件。`input:text` / `output:gen-ai:chat:message` 仍按本 ADR 走 AIRI（因为它们真正跨进程），但其它"看起来像总线事件"的事件已清出。本 ADR `decides` 中的 "5 跳 → 1 跳" 被替换为 "5 跳 → 2 跳（仅 tool-call 路径）"，详见 [ADR-034](034-airi-bus-bounded-responsibility.md) + [coding-standards §10.7](../coding-standards.md#107-模块总线职责边界adr-034-衍生)。

## 1. 背景

### 1.1 现状（v1.0.22）

事件驱动数据路径 5 跳（用户输入 → Agent → 输出回写）：

```
[1] React invoke('send_module_event', {eventType, data})
        ↓
[2] commands/bus.rs::send_module_event (Rust IPC handler)
        ↓
[3] dao_bus.rs::send_event() (Rust WebSocket client)
        ↓
[4] ws://127.0.0.1:18790/ws (TCP loopback)
        ↓
[5] AIRI server-runtime (Node.js / TypeScript)
        ↑
[6] lib.rs:222 app_handle.emit("dao:bus:event", event)
        ↑
[7] React listen("dao:bus:event", ...) (Tauri event system)
        ↓
[8] Redux daoBusSlice 派发 + reducer 更新
```

**当前代码位置**：

- 入口：`apps/desktop/src-tauri/src/commands/bus.rs:33-43`（`send_module_event` command）
- Rust 桥：`apps/desktop/src-tauri/src/dao_bus.rs`（642 行）
- 启动 + emit 链路：`apps/desktop/src-tauri/src/lib.rs:209-260`
- Redux 状态：`packages/web/src/store/slices/unified/daoBusSlice.ts`

### 1.2 用户在 v1.0.22 报告的问题

| 问题 | 根因 | 本 ADR 解决 |
|---|---|---|
| 页面兼容性 | WKWebView / WebKitGTK / WebView2 渲染差异 | **不解决**（独立审计项，§6.1） |
| 前后端调用稳定性 | 5 跳数据路径 × 4 个序列化点 × 4 个异步调度点 × 3 个重连机制 | **解决** |
| 性能 | 每次事件 ≥ 2 次 JSON 序列化 + 2 次 IPC 调度 + 1 次 Tauri emit/listen 包装 | **解决** |

### 1.3 为什么 v1.0.2 的「单一 Rust 桥」不够

v1.0.2 子阶段（`docs/plans/v1/01-core-convergence.md`）解决了"Adapter 各自开 WebSocket"的 N+1 问题：3 个 Adapter 不再各自连 18790，全部事件汇聚到单一 Rust 桥 `dao_bus.rs`。

但这次收敛**没有**解决"前端 ↔ AIRI 通信也要绕 Rust 一圈"的 5 跳问题。Rust 桥是单点（好），但它把**所有事件**都强制走 Tauri IPC ↔ WebSocket 双向转换（差）。

**类比**：v1.0.2 把"3 条小路"收成"1 条大路"，但这条大路要绕一个收费站（Tauri IPC）。本 ADR 把"收费站"前置到"系统能力"（窗口 / tray / shortcut）通道，让热数据直通。

## 2. 决策

### 2.1 热路径：React ↔ AIRI 直连 WebSocket

**主路径**：

- React 前端使用浏览器原生 `WebSocket` 直连 `ws://127.0.0.1:18790/ws`
- 绕过 `invoke('send_module_event', ...)` 与 `listen("dao:bus:event", ...)` 通道
- Redux `daoBusSlice` 改造为支持双源（直连 WS 主 + Rust 桥 emit 兜底），event id 去重

**前置条件**（已具备，无需额外变更）：

- ✅ Tauri CSP `connect-src` 已包含 `ws://localhost:* http://localhost:* http://127.0.0.1:*`（`tauri.conf.json`），无需改 CSP
- ✅ AIRI server-runtime 监听 `0.0.0.0:18790`（`lib.rs:209`），`127.0.0.1` 是 loopback，安全
- ✅ AIRI WebSocket 端点路径为 `/ws`（`lib.rs:218`）
- ✅ 浏览器原生 `WebSocket` 在 WKWebView / WebKitGTK / WebView2 都受支持

### 2.2 冷路径：Rust 桥降级为系统能力

Tauri Rust 桥保留如下职责（不删）：

| 职责 | 代码位置 | 保留原因 |
|---|---|---|
| 启动握手 | `get_module_bus_status` | 前端确认 AIRI 已就绪 |
| 进程监督 | `bus_monitor` 协程（`lib.rs:239`） | 18790 端口存活检测 + 自动重启 |
| 系统级事件转发 | `app_handle.emit("dao:bus:event", ...)` | Tauri 原生窗口 / tray / shortcut 触发 |
| 第三方 / 远程 Adapter 接入 | `route_input_text` / `register_module_consumer` | 外部进程连入 AIRI（向后兼容） |
| SSR / 调试模式 | `VITE_DIRECT_BUS=0` 降级开关 | 老路径仍可工作 |

**保留的 IPC 命令**（`commands/bus.rs`，7 个保留 5 个）：

- `get_module_bus_status` ✅
- `module_bus_reconnect` ✅
- `get_bus_health` ✅
- `get_registered_modules` ✅
- `route_input_text` ✅（远程 / 第三方 Adapter 路径）
- `send_module_event` ⚠️ Phase 3 弃用（由直连 WS 替代）
- `register_module_consumer` ⚠️ Phase 3 弃用（由直连 WS 替代）

### 2.3 切流策略（3 阶段 / 1+1+0.5 周）

**Phase 1 — 双源并行（1 周）**

- 新增 `packages/web/src/services/directBus.ts`：浏览器 `WebSocket` 直连 18790，含重连 / 心跳 / 鉴权
- `daoBusSlice` 改造为支持双源；event id 用 `(timestamp, type, source)` 哈希去重
- Feature flag `VITE_DIRECT_BUS`（默认 0）；先开 dev build 验证
- 行为契约：`@clawdao/shared-types` 中 `ModuleBusEvent` 类型保持不变

**Phase 2 — 默认切流（1 周）**

- `VITE_DIRECT_BUS=1` 默认开启；保留 0 作为紧急降级
- Playwright e2e 跑通主流程（SessionPanel.send → 流式输出）
- 跨平台 e2e：macOS / Linux / Windows 三平台全过
- 性能基线采集：1000 条事件 P50 / P95 / P99 延迟

**Phase 3 — 收尾（3-5 天）**

- `dao_bus.rs` 移除"转发前端 WS 事件"循环（仅保留启动握手 / 进程监督）
- `commands/bus.rs` 的 7 个命令减为 5 个
- `app_handle.emit("dao:bus:event", ...)` 链路移除
- 文档同步（§6.2）

### 2.4 单一机制原则保持

§10 单一机制原则（`docs/coding-standards.md` §10）的关键点：

| 维度 | 现状 | 本 ADR 后 |
|---|---|---|
| 事件广播的真实来源 | AIRI server-runtime | **不变** — 仍是 AIRI |
| Adapter 注册 / 模块发现 | AIRI | **不变** |
| 事件类型定义 | `@clawdao/shared-types` | **不变** |
| **传输路径** | Rust 桥（5 跳） | 直连 WS（1 跳） |
| 行为契约 | `ModuleBusEvent` | **不变** |

**结论**：本 ADR 不引入第二套事件机制，只是把"前端 ↔ AIRI"的传输路径缩短。`@clawdao/shared-types` 仍然是规范唯一来源。

## 3. 备选方案（已否决）

### 3.1 迁移到 Electron

- **否决理由**：
  - 用户原始顾虑「Electron 升级维护经常出现插件不兼容」未变
  - bundle 从 3-10MB 涨到 120-200MB；内存 +100-300MB
  - 三个用户痛点中只有"页面兼容性"能被 Electron 部分解决
  - 前后端稳定性和性能两个痛点的根因（5 跳数据路径）Electron 也会遇到同样的 bridge 问题
- **历史决议**：`docs/archive/v1/v1.0.6-embedded-nodejs-sidecar.md` 已对比 LobsterAI (Electron) vs ClawDao (Tauri)，结论是"保留 Tauri + 内嵌 Node.js sidecar"。本 ADR 不重开该决议。
- **触发重审条件**：详见 §5。

### 3.2 改造成全 Rust 后端

- **否决理由**：
  - 违反用户明确约束「维持 TypeScript 后端服务」
  - AIRI server-runtime 是 TypeScript / Node.js，重写 = 12+ 个月
  - 违反 v1.0「禁止修改 agent-sdk 协议 / AIRI server-runtime 接口」规则
  - 战略错误：ClawDao 的核心资产是"集成 AIRI"而非"再造 AIRI"

### 3.3 不动数据路径，只优化 Rust 桥内部

- **否决理由**：
  - 5 跳链路的 4 个序列化点 / 4 个异步调度点无法通过"优化 Rust 桥"消除
  - 瓶颈在"跨语言 IPC"本身（Tauri invoke ↔ emit），不在 Rust 桥的内部实现
  - v1.0.2 子阶段已对 Rust 桥做过收敛（本 ADR 是其逻辑延续，不是替代）

### 3.4 在 React ↔ AIRI 之间加 HTTP/2 中间层

- **否决理由**：
  - WebSocket 已经是最适合本地 loopback 的协议（低延迟 / 全双工 / 帧级流式）
  - HTTP/2 增加头部解析开销、连接复用更复杂、调试更不直观
  - AIRI 已有 WS 端点（`lib.rs:218`），无 HTTP 端点

## 4. 验收与回滚

### 4.1 验收标准

| 阶段 | 验证 | 通过条件 |
|---|---|---|
| Phase 1 | dev build 双源并行 | 发送 100 条事件无丢失；event id 去重无重复派发 |
| Phase 1 | 单元测试 | `directBus.ts` ≥ 80% 覆盖；`daoBusSlice` 双源合并分支覆盖 |
| Phase 2 | Playwright e2e | SessionPanel.send → 流式输出 < 500ms（vs v1.0.22 baseline） |
| Phase 2 | 跨平台 e2e | macOS / Linux / Windows 三平台全过 |
| Phase 3 | 性能基线 | 1000 条事件 P95 延迟 < 50ms（vs v1.0.22 baseline） |
| Phase 3 | 内存基线 | 持续运行 30min，无明显增长（< 50MB） |

### 4.2 回滚计划

- **Feature flag 开关**：`VITE_DIRECT_BUS=0` 立即退回 Rust 桥主路径，**无需重新构建**（前端运行时切换）
- **代码保留**：Phase 3 删的代码在 git 历史中可恢复
- **配置回退**：`tauri.conf.json` 的 CSP 不需要改（已有 `ws://localhost:*`）
- **数据兼容**：直连 WS 与 Rust 桥 emit 走同一事件格式（`@clawdao/shared-types::ModuleBusEvent`），切换无 schema 变更

## 5. 触发迁移到 Electron 的临界条件

只有当以下**三条同时**满足时，才回看 Electron 路径：

- (a) **跨平台 webview 兼容性审计** 显示 ≥ 20% 关键 UI 不可用（macOS WKWebView / Linux WebKitGTK / Windows WebView2 上）
- (b) **直连数据路径后** 前后端稳定性 / 性能仍未达标
- (c) **Tauri 2 主线版本** 在 macOS / Windows 出现阻塞性 bug 且无 fix 路线图

三条不同时满足，不动架构。

Webview 兼容性是独立审计项（§6.1），不阻塞本 ADR 落地。

## 6. 影响范围

### 6.1 不在本 ADR 范围

- **Webview 跨平台兼容性**（用户报告的"页面兼容性"问题）：需要专项审计 + Playwright 跨平台截图对比，是独立的 task（建议在 v1.0.x 起一个子阶段）
- **Tauri 2 → Tauri 3 升级路径**：本 ADR 不引入 Tauri 主线升级议题
- **AIRI server-runtime 接口变更**：本 ADR 不修改 AIRI 接口

### 6.2 需同步的文档

| 文档 | 变更 | 类型 |
|---|---|---|
| `docs/STRATEGY.md` §3.2 A2 | 「单一机制原则」加注解："**事件总线热路径：React ↔ AIRI 直连 WS（v1.0.x+ 落地），Tauri 桥降级为冷路径 / 兜底**" | minor bump（注解添加） |
| `docs/AGENTS.md` "Architecture (v1.0.x)" | 加一张「热路径 vs 冷路径」图；数据流章节刷新 | minor bump |
| `docs/architecture/overview.md` | "单桥" 描述改为"热路径直连 + 冷路径桥" | minor bump |
| `docs/architecture/data-flow.md` §2 | 改写「用户输入流」为 1 跳；新增「冷路径」段落 | minor bump |
| `docs/coding-standards.md` §10 | 新增 §10.7："**直连 WS 例外（ADR-020 授权）**"——只允许前端直连已存在的 AIRI 端点（`ws://127.0.0.1:18790/ws`），不豁免 §10 其他条款 | 例外条款（参见 ADR-018 §1.2 / §10.6 先例） |
| `docs/plans/v1/01-core-convergence.md` | v1.0.2 子阶段标记「数据路径优化（v1.0.x）」作为补充阶段 | 子阶段增补 |

### 6.3 不动的文档

- `docs/conventions/entity-naming-dictionary.md`（无新增 / 重命名实体）
- `docs/STRATEGY.md` 业务方向 / 5 年定位（不变）

## 7. 关联文档

- `docs/plans/v1/01-core-convergence.md` v1.0.2 单一 Rust 桥收敛（本 ADR 的逻辑前置）
- `docs/archive/v1/v1.0.6-embedded-nodejs-sidecar.md` Electron vs Tauri 历史对比（不重开）
- `docs/coding-standards.md` §10 单一机制原则（一致性约束）
- `docs/adr/018-minimax-mcp-stdout-relaxation.md` root document 例外条款先例
- `apps/desktop/src-tauri/src/dao_bus.rs:1-642` 单一 Rust WebSocket 桥
- `apps/desktop/src-tauri/src/commands/bus.rs` 7 个 bus IPC 命令
- `apps/desktop/src-tauri/src/lib.rs:209-260` 启动 + WS 连接 + emit 链路
- `packages/web/src/store/slices/unified/daoBusSlice.ts` Redux state
- `apps/desktop/src-tauri/tauri.conf.json` CSP 配置（已有 `ws://localhost:*`）
- `docs/architecture/overview.md` / `data-flow.md` 待同步

## 8. 后续

1. 本 ADR 通过后，列入 `docs/plans/v1/01-core-convergence.md` v1.0.2 子阶段的"补充阶段"段落
2. Phase 1-3 实施完成后，更新 `docs/architecture/overview.md` 与 `data-flow.md`
3. v1.1 / v1.2 阶段回顾时，把本 ADR 的实施结果写进 `docs/solutions/` 沉淀为「数据路径优化案例」
4. Webview 跨平台兼容性审计单独立项（独立 ADR 提议）
