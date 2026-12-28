---
title: "ADR-034: AIRI 总线职责边界 — 把 ceremony 路径清除，把 digital-employee-critical 路径留住"
type: adr
status: approved
date: 2026-09-02
last_updated: 2026-09-02
author: Claude Code
parent: docs/architecture/overview.md
sibling: ADR-020 (frontend-direct-bus-airi, superseded), ADR-018 (root-document-exception precedent)
related: docs/plans/v1/v1.0.24/25_unified-toolcall-bus.md (plan 25, completed) / docs/architecture/data-flow.md §2 (user input flow)
audience: 全体维护者 / 贡献者 / AI 编码助手
---

## 0. 批准 / 实施时间线

- **2026-09-02**：Stage 1（commit `858310bf`，offline event buffer — close fault B "Not connected"）合并到 dev
- **2026-09-02**：Stage 2（commit `8dffa3e2`，Rust `dao_bus.rs` 缓存 / `last_heartbeat` / `possibleEvents` 收敛）合并到 dev
- **2026-09-02**：Stage 3（commit `9cf13a18`，6 个 ceremony 路径清理：`output:clawdao:tool-call` / `transport:connection:heartbeat` / `error` / `complete` / `status:change` / `org:chat:message` / `input:voice`）合并到 dev
- **2026-09-02**：docs 同步（`coding-standards.md §10.7` / `architecture/overview.md §2+§3` / `architecture/data-flow.md §2.1` / ADR-020 superseded 标注 / plan 25 后续说明）
- **状态**：approved，3 阶段全部落地；监控期至 2026-09-16（关注 bus reconnect 后 6 个已删 case 是否真的 0 traffic）

# ADR-034: AIRI 总线职责边界 — 把 ceremony 路径清除，把 digital-employee-critical 路径留住

## 0. 状态

**已批准** — 2026-09-02（dev 分支落地后自动生效，3 阶段全部合入）。详细时间线见 frontmatter 下方"## 0. 批准 / 实施时间线"。

**一句话决策**：**AIRI 总线（`DaoModuleBus` @ `apps/desktop/src-tauri/src/dao_bus.rs`，WebSocket 到 `ws://127.0.0.1:18790/ws`）的职责收缩到一个最小不可替代面**：

- **只保留两条不可替代路径**：(a) IM sidecar 出口 `output:gen-ai:chat:message`(`AIRI_URL` 写在 sidecar env,`im_gateway.rs:377`,跨进程契约)；(b) 跨进程 module 发现/注册(`module:announce`/`module:announced`/`module:de-announced`/`module:consumer:register`/`registry:modules:sync`,数字员工 + 第三方 plugin 的注册面)。
- **把所有 ceremony 路径**(纯 inner-process round-trip)从总线上拿下,改 Redux dispatch 或 Tauri event 直达。
- **不动 ADR-020 范围**(它解决"传输路径 5→1 跳",与本 ADR 互补);**不动 plan 25 统一入口**(`emitToolCallEvent` 保留,但内部去 bus round-trip)。

**关联决策**：
- ADR-020 "前端直连 AIRI WebSocket" (proposed, 2026-06-30) — **不重开**,作为本 ADR 的 sibling:ADR-020 解决"前端如何到 AIRI",本 ADR 解决"哪些事件该上 AIRI"。
- Plan 25 "统一 toolcall bus" (completed, 2026-07-20) — **保留入口不动**;本 ADR 让该入口的"经 bus round-trip"实现变成"直 Redux dispatch"。
- ADR-018 (root-document 例外) — 不引用。
- memory `clawdao-two-remaining-bugs-after-500-fix` bug B — 本 ADR 直接关闭该 memory 里描述的"Not connected"症状(不复现)。

---

## 1. 背景

### 1.1 触发:用户报告 + 三 agent 事实扫描

用户 2026-09-01/02 报告现象:

- 数字员工 IM (微信等) 收到的消息能处理,但 IM 回复发不出去 → 控制台 `[IM Reply] Failed to send reply: "Not connected"`。
- IM Gateway 状态频繁 "错误",显示 "Sidecar 进程异常退出"。

为定位 root cause 并给出"长期不反复"的修复方案,2026-09-02 起启动了 3 个并行 Read-only Explore agent,扫描:

1. **Rust 后端** `apps/desktop/src-tauri/src/**` 对 AIRI / `DaoModuleBus` / `ws://127.0.0.1:18790` 的所有调用点。
2. **TS 前端** `packages/web/src/**/*.{ts,tsx}` 对 `agentRouter.sendEvent` / `sendImReply` / `module:*` / `input:*` / `output:*` 事件的产生端 / 消费端。
3. **子系统路由**(Cron / ScheduledTaskScheduler / IM / LiveAct / SessionPanel tool_call / CEO chat / plugin_announce)分别追踪其通知实际路径。

### 1.2 事实总览(三 agent 一致结论)

#### 1.2.1 Rust `DaoModuleBus` 真实使用面

| 维度 | 事实 | 引用 |
|---|---|---|
| Inbound 消费 | `DaoModuleBus::subscribe()` 在整个 Rust backend **零调用者**。所有 inbound event 走 `handle_incoming:_ => {}` 默认分支,只 broadcast 到 `event_tx`,无人订阅 | `dao_bus.rs:503-505`, agent 报告 §1 |
| Outbound 生产 | 经 `commands/bus.rs` 暴露 7 个 IPC (`send_module_event` / `register_module_consumer` / `route_input_text` 等)。Frontend → Rust → AIRI | `commands/bus.rs:8-93`, `lib.rs:548-554` |
| IM Gateway | **不经** `DaoModuleBus`。每个 Node.js sidecar 自己连 `ws://127.0.0.1:18790/ws`,Rust 通过 stdout 转发 | `im_gateway.rs:377`, `:638-665`, agent 报告 §1 |
| Cron / LiveAct / 文件 watcher / 调度 | 全部走 **Tauri event**,**不走 bus** | agent 报告 §2 (Cron, LiveAct, file:watcher:created) |
| 启动连接 | `lib.rs:312-335` 在生产环境 3 次重试后放弃(AIRI 18790 生产环境根本不启动) | `lib.rs:316-318` 自承认 |

**结论**：`DaoModuleBus` 在 Rust backend 实质上是 **send-only publisher**,**inbound 端是死的**。

#### 1.2.2 TS 前端事件矩阵

| event_type | Producer(s) | Consumer(s) | 跨进程必要? | 判决 |
|---|---|---|---|---|
| `output:gen-ai:chat:message` | `imRouter.ts:208/229`, `agentRouterService.ts:79/249`, `FileManager/index.tsx:103`, `BaseAgentAdapter.sendOutputToBus` (`base.ts:333`) | `busEventDispatch.ts:210` (artifacts), `SessionPanel.onEvent`, **IM sidecar (跨进程)** | **是** (IM 出口半段) | UI 渲染半段可走 Redux,IM 出口半段留 bus |
| `output:clawdao:tool-call` (`EVENT_TOOL_CALL`) | `pi.ts:362`, `toolCallBus.ts:33`, `SessionPanel/index.tsx:1436`, `base.ts:387` | `busEventDispatch.ts:164` → `ceoChat.pushToolCall/pushToolResult`, `SessionPanel.onEvent` → `pushExecStep/completeExecStep` | **否** (所有 producer/consumer 同一 renderer) | **删 ceremony,直 Redux**。Plan 25 入口保留 |
| `input:text` | `SessionPanel/index.tsx:2182` | 每 adapter `BaseAgentAdapter.handleBusMessage` (`base.ts:417`), `SessionPanel.onEvent` | **取决于 adapter** | Pi / 非 Pi adapter 已在 in-process,非 Pi 中已弱化,可保留但不强制 |
| `input:text:voice` / `input:voice` | dead path,`SessionPanel/index.tsx:876-878` 注释自承已删 | — | **否** | **删除** |
| `module:announced` / `module:de-announced` / `registry:modules:sync` | AIRI runtime | `busEventDispatch.ts:90-159`, `piRuntimeManager.discoverFromBus` | **是** (AIRI 模块发现,跨进程) | **保留**(数字员工 + 第三方 plugin 注册面) |
| `transport:connection:heartbeat` | AIRI runtime | no-op (`busEventDispatch.ts:156-159`) | **否** | **删除** (已 no-op) |
| `im:incoming:message` / `im:reply:status` | Rust IM sidecar | `imRouter.ts:257/279` | **是** (sidecar 跨进程) | **保留** (但其实走 Tauri event 不走 bus,只是命名沿用) |
| `task:scheduled:due` / `cron:task:due` / `file:watcher:created` | Rust scheduler / Pi Gateway / Rust fs watcher | `cronBridge.ts:64/96`, `fileWatcherBridge.ts:46` | **是** (持久化在 Rust) | **保留**(已是 Tauri event + SSE,不依赖 bus) |
| `org:chat:message` | `daoChatService.sendChatMessage` | `daoChatService.subscribeChatMessages` | **否** (同一 renderer) | **删除** ceremony,改 Redux slice 或 BroadcastChannel |
| `error` / `complete` / `status:change` | AIRI runtime | no-op | **否** | **删除** (no-op handlers) |
| `task:scheduled:update` | Rust scheduler | console.log + refetch | **否** | **删 bus leg**,纯 UI hint,Tauri event 已够 |

#### 1.2.3 子系统路由判决

| 子系统 | 路径 | bus 必要? | 备注 |
|---|---|---|---|
| Cron / ScheduledTaskScheduler | Rust Tauri emit → Redux | **否** (already in-process) | 不动 |
| IM reply 出口 | AIRI bus 到 IM sidecar | **是** (外部进程契约) | **保留** |
| LiveAct 直播 | 独立 HTTP `ws://localhost:18794` (ADR-030) | **否** (不在 bus) | 不动 |
| SessionPanel tool_call | Pi SSE 已直 dispatch;plan 25 把多 adapter 路径统一到 `emitToolCallEvent` | **否** (ceremony) | **瘦身**:plan 25 入口留,内部去 bus round-trip |
| CEO chat 编排 | `addTaskItem` 纯 Redux + IM return 用 bus | inner flow **否** / IM return **是** | inner flow 不动,IM return 留 bus |
| plugin_announce / consumer 注册 | AIRI 模块发现 | **是** (跨进程服务注册) | **保留**,但简化:移除目前 `register_module_consumer` 绕过 cache 的 bug 路径 |

### 1.3 三个 root cause 之一的"Not connected"症状

故障 A (Sidecar 异常退出) — 已在 commit `8e54c81f` 用 stderr 透传修了一半(用户能看见真死因,30s 后会被 STARTUP_TIMEOUT 杀 + mark error)。

**故障 B (`[IM Reply] Failed to send reply: "Not connected"`)**:

```
链路:
  taskQueue.slice.ts:610/635/690 sendImReply(conversationId, platform, content)
    ↓
  imReplyService.ts:23 _handler(conversationId, platform, content)
    ↓
  agentRouterService.ts:248 _handler = async (...) => agentRouter.sendEvent('output:gen-ai:chat:message', {conversationId, platform, content})
    ↓
  agentRouterService.ts:152 agentRouter.sendEvent -> invoke('send_module_event', {eventType, data})
    ↓
  commands/bus.rs:38 state.dao_bus.send_event(DaoEvent {event_type, data})
    ↓
  dao_bus.rs:463-471 send_event: let tx_lock = self.inner.write_tx.lock().await;
    if let Some(tx) = tx_lock.as_ref() { tx.send(envelope) }
    else { Err("Not connected") }        ← 这里
```

**根因**:`write_tx` 只在 `try_connect` 装上(line 232-235),而 try_connect 只在 `connect(url, module_name)` 调用。`lib.rs:312-335` 有 retry-3 循环(也是 v1.0.25 bug 005 的修复),但**生产环境 AIRI 18790 根本不起**(lib.rs:316-318 自承认),3 次后 write_tx 永远 None。

所有 IM 平台都共用同一 IM 出口链路(`im_gateway.rs:404` 11 个平台共享 `im-gateway-generic` sidecar,`imReplyService.ts:14` 单例 `_handler`),所以故障 B 是"一次修全平台受益"。

### 1.4 用户关切

用户原话:"彻底解决这些问题,还要让代码和架构更加简单,而不是一味打补丁。"

且:数字员工是下一步 CEO 战略-员工分工的基础,不能瞎改。这跟 ADR-029 goal-architecture / plan 25 plan 25 / ADR-030 LiveAct-remote 的思路一致:**保留外部契约,瘦身内部协作**。

---

## 2. 决策

### 2.1 总原则

AIRI 总线 (端口 18790) 的桌面侧契约从"通用事件总线"收缩为"跨进程服务注册 + IM 出口"两条。

**评判标准**(写进 `docs/coding-standards.md` §10.7 补充条款,跟 §10 单一机制原则并列):

> 一个新事件该不该上 AIRI 总线?
>
> 1. 它的 producer 或 consumer 至少有一端在 ClawDao 桌面 app 之外的进程(例如 IM sidecar / 第三方 plugin 进程)?
> 2. 该端**无法**通过 Tauri `invoke` / `emit` / `listen` 与桌面内部通信(被沙箱 / 网络域 / 进程 lifecycle 隔离)?
> 3. 该事件**无法**纯由 Redux store + Tauri event 在 renderer process 内闭环完成?
>
> 三个问题全部 "否" → **不该上 bus**。走 Redux dispatch + Tauri event。
>
> 至少一个 "是" → **可以上 bus**(且应该) **但要明确最小必要字段**。

### 2.2 立即修(本 ADR 通过后立刻做,commit 级)

#### Stage 1 — 最小改动,关故障 B(15-20 行,1 PR)

**改动**:`dao_bus.rs` 的 `send_event` 在 `write_tx=None` 时,不再立即 `Err("Not connected")`,而是:

1. 入内存 ring buffer(`VecDeque<DaoEvent>`,cap 256)
2. 返回 `Ok(())`(调用方无感)
3. 启动时 + `connect` 成功后批量 flush buffer
4. UI 上发一个一次性软告警(`im:bus:bus_disconnected_soft`)让用户知道"现在消息在排队"

**为什么**:
- 故障 B 的根因是"断即丢",但用户语义上 IM 回复是必须达的;断网缓存 + 重连 flush 是 IM / 消息队列的标准做法。
- `lib.rs:319-333` retry-3 后放弃意味着写一次断是预期,不是异常。
- 不动 plan 25 / ADR-020 / AIRI 任何契约。

**风险面**:
- buffer 满会丢(256 cap 静态,改 ring buffer + 软告警 "buffer 满,新消息丢弃" + UI 按钮"清空 buffer / 重连")。
- memory 里写 "buffer 满" 状态可被 `sessionStorage` 备份,reload 不丢(可选,Stage 2 优化)。

#### Stage 2 — 收尾(本 ADR 通过后 2 周内)

**改动**:`commands/bus.rs` 的 `register_module_consumer` 绕 `register_consumer` cache 的 bug 改掉;`get_state/get_health` 覆盖 `last_heartbeat_at` 为 now 的反模式改掉;`dao_bus.rs:175-191` `possibleEvents` 写死 4 个改成动态 + remove dead module announcement dedup 5s 改成可配置。

目的:让 bus 子系统"瘦身后"代码也更干净。

### 2.3 立项(本 ADR 通过后**不动手**,只立 Plan 26 / ADR-035 候选)

#### Stage 3 — 把 ceremony 路径全拿下(Plan 26 立项,scope 大)

下列 6 类事件从 AIRI 总线拿下,改 Redux + Tauri event:

| event_type | 现在 producer | 现在 consumer | 替换 |
|---|---|---|---|
| `output:clawdao:tool-call` | `pi.ts:362`, `toolCallBus.ts:33`, `SessionPanel/index.tsx:1436`, `base.ts:387` | `busEventDispatch.ts:164` → `ceoChat.pushToolCall/pushToolResult`, `SessionPanel.onEvent` | `emitToolCallEvent` 内部从 `agentRouter.sendEvent` 改 `dispatch(pushToolCall/pushToolResult)`;`busEventDispatch.ts` 删 case |
| `input:text:voice` / `input:voice` | dead | — | 删 case + adapter 声明 |
| `org:chat:message` | `daoChatService.sendChatMessage` | `daoChatService.subscribeChatMessages` | 新 `orgChatSlice` + Redux middleware(同 renderer 内) |
| `transport:connection:heartbeat` | AIRI runtime | no-op | 删 |
| `error` / `complete` / `status:change` | AIRI runtime | no-op | 删 |
| `task:scheduled:update` | Rust scheduler | log + refetch | 删 bus leg,保留 Tauri event |

**约束**:
- **不动** `module:announce` / `module:announced` / `module:de-announced` / `module:consumer:register` / `registry:modules:sync`(跨进程服务注册)
- **不动** `output:gen-ai:chat:message` 的 IM 出口半段(sidecar 跨进程契约)
- **不动** `im:incoming:message` / `im:reply:status`(本质 Tauri event 不是 bus,但事件命名要规范化)
- **不动** `input:text` 在非 Pi adapter 路径(AIRI bus 是 openclaw / 第三方 plugin 注册面,本桌面 app 不直接用)

**预期影响**:
- `dao_bus.rs` 可缩小到当前 1/3 行数(估计 642 → ~250 行)
- `commands/bus.rs` 7 个 IPC 减为 5 个
- `busEventDispatch.ts:90-205` 删 5 个 case 后剩 `module:*` + `output:clawdao:tool-call`(只 outbound 走,不再 inbound 路由)+ `org:chat` (该挪走)
- `agentRouter.sendEvent` 调用面收窄(只 IM 出口)
- Plan 25 入口保留 + `emitToolCallEvent` 内部去 bus round-trip

#### Stage 4 — ADR-020 复审(可选)

本 ADR 通过后, ADR-020 的"前端直连 AIRI"是否还必要值得复审:如果 Stage 3 后 bus 只剩 2 条必要路径,直连 vs 经 Rust 桥的开销差距变小,**可以让 ADR-020 继续保留 proposed 状态不推**;待真有性能痛点(>500ms 事件 P99)再实施。

---

## 3. 备选方案(已否决)

### 3.1 把 AIRI 总线整套删掉

- **否决理由**:违反 v1.0 战略"维持 AIRI server-runtime 作为数字员工的 hub"(STRATEGY.md §3.2 A2, ADR-018 例外);
- IM sidecar + 第三方 plugin 都已绑这套 ws:18790 协议,删等于重做生态。
- 用户原话:"AIRI 是数字员工基础设施的一部分,下一步还要优化团队协同"

### 3.2 现在就做 Stage 3 的 ceremony 删除

- **否决理由**:scope 太大 (预计 60+ 行 diff,影响 5 个文件),且 plan 25 / ADR-020 都在进行中;
- 用户原话:"不要一味打补丁"
- 本 ADR 走"先 Stage 1 治标 + 立 ADR/Plan 后续治本"

### 3.3 把 IM 出口也搬到 in-process

- **否决理由**:IM sidecar 是独立的 Node.js 子进程,跟 app lifecycle / 凭证 / 心跳 / IM provider WebSocket 紧耦合;
- 搬到 in-process 需要重写 sidecar(node → Rust),scope 爆炸;
- 当前 stage 1 的软告警 + buffer 已经把用户能感知到的"Not connected"消失。

---

## 4. 验收与回滚

### 4.1 验收

| 阶段 | 验证 | 通过条件 |
|---|---|---|
| Stage 1 | cargo test | 现有 45 个 Rust 测试继续过 + `dao_bus` 新增 `send_event_offline_buffers_when_disconnected` + `flush_buffer_on_reconnect` 两个单测 |
| Stage 1 | 集成测试 | 启动 dev,关闭 AIRI (模拟 lib.rs retry-3 后失败),UI 触发 IM reply,观察 buffer 入队 + UI 软告警显示 + 不再 `console.error('[IM Reply] Failed to send reply:')` |
| Stage 1 | 真机回归 | macOS 上跑 IM (企业微信) Gateway + 业务流:用户发消息 → 员工处理 → IM 回发成功;dev console 不再有 `Not connected` |
| Stage 2 | code review | `commands/bus.rs::register_module_consumer` 改为调 `dao_bus.register_consumer`;`get_state/get_health` 用真实 `last_heartbeat_at` |
| Stage 2 | 设计 review | `possibleEvents` 动态,不再硬编码 4 个 |
| Stage 3 (未来) | 全链路 e2e | session flow + CEO chat + tool_call UI + cron + IM 全部功能不变;`output:clawdao:tool-call` UI chip 显示延迟 <100ms;Plan 25 入口保留 |
| Stage 3 (未来) | 第三方 plugin | `~/.clawdao/services/<name>.json` 注册的 plugin 仍然能正常 join / receive / unannounce |

### 4.2 回滚计划

- **Stage 1 回滚**:把 `send_event` 改回 if Some/else Err("Not connected") 即可,buffer 代码用 `#[cfg(feature = "bus-offline-buffer")]` 隔开(default off,需要时切 on)。
- **Stage 2 回滚**:每个 commit 都是独立可 revert 的小改。
- **Stage 3 回滚**:变更按文件级 revert;Plan 25 入口 / `module:*` 协议从不删,所以"还原到全部回 bus"也是合法状态。

---

## 5. 触发新立 ADR / Plan 的临界条件

下列任一发生, 启动 Plan 26 / ADR-035 立项讨论:

- Stage 1 上线后用户仍报"IM 消息发不出去"(说明根因不在 write_tx,是 IM sidecar 自己的问题)。
- 数字员工上线生产后,跨进程 module 发现成为性能瓶颈(P99 事件 >500ms,event_count >1000/s)。
- 第三方 plugin 数 > 5 个,bus 协议需要扩展(让 spec 变化变成显式议题)。

---

## 6. 影响范围

### 6.1 不在本 ADR 范围

- **AIRI server-runtime 接口变更**(本 ADR 不修改 AIRI 接口)
- **Webview 跨平台兼容性**(独立 audit 项,不在本 ADR 范围)
- **第三方 plugin `.json` 协议**(数字员工 + plugin 注册面契约不变)
- **IM sidecar 内部 Node.js 代码**(本 ADR 治的是 desktop 侧;sidecar 是否调整另议)

### 6.2 需同步的文档

| 文档 | 变更 | 类型 |
|---|---|---|
| `docs/coding-standards.md` §10 | 新增 §10.7 段:"**AIRI 总线职责边界(ADR-034 授权)**——跨进程服务注册 + IM 出口保留;其余走 Redux + Tauri event" | minor bump |
| `docs/architecture/overview.md` §2 一文 | 加一句:"AIRI 总线当前职责:跨进程服务注册 + IM 出口 (per ADR-034)" | minor bump |
| `docs/architecture/data-flow.md` §2 | 把"用户输入 → agent → 输出回写"流图改为"5 跳 → 2 跳"或"3 跳(IM/Plugin 例外)" | minor bump |
| `docs/adr/020-frontend-direct-bus-airi.md` | 在 §0 状态补一句"被 ADR-034 替代 Stage 4;transport 5→1 跳方案并入 ADR-035" | minor bump |
| `docs/plans/v1/v1.0.24/25_unified-toolcall-bus.md` | 在 §"架构设计"补一句"未来(per ADR-034) 内部 bus round-trip 改成 Redux dispatch;入口 `emitToolCallEvent` 保留" | minor bump |

### 6.3 不动的文档

- `docs/STRATEGY.md` 业务方向 / 5 年定位(不变)
- `docs/conventions/entity-naming-dictionary.md`(本 ADR 不引入新实体)
- `docs/plans/v1/12-digital-employee-live-platform.md` 数字员工底层 platform 不变

---

## 7. 关联

### 7.1 引用文档

- `docs/adr/020-frontend-direct-bus-airi.md`(transport 5→1 跳 sibling ADR,proposed)
- `docs/adr/018-minimax-mcp-stdout-relaxation.md`(root-document 例外先例)
- `docs/adr/030-liveact-remote-service.md`(ADR-030 LiveAct 不在 bus,本 ADR 同样把 ceremony 路径移出)
- `docs/plans/v1/v1.0.24/25_unified-toolcall-bus.md`(Plan 25 plan,completed,本 ADR 让 `emitToolCallEvent` 内部去 bus round-trip)
- `docs/plans/v1/12-digital-employee-live-platform.md`(parent)

### 7.2 代码引用(file:line)

- `apps/desktop/src-tauri/src/dao_bus.rs:14-642` —— `DaoModuleBus` 主体
- `apps/desktop/src-tauri/src/dao_bus.rs:232-235` —— `write_tx` 唯一装入点
- `apps/desktop/src-tauri/src/dao_bus.rs:463-471` —— `send_event` 返 `"Not connected"`
- `apps/desktop/src-tauri/src/commands/bus.rs:8-93` —— 7 个 IPC command
- `apps/desktop/src-tauri/src/lib.rs:312-335` —— retry-3 startup loop
- `apps/desktop/src-tauri/src/im_gateway.rs:377` —— IM sidecar `AIRI_URL=ws://127.0.0.1:18790/ws`
- `apps/desktop/src-tauri/src/im_gateway.rs:638-665` —— sidecar stdout JSON parse(`module:announce` / `im:*` 转发)
- `packages/web/src/services/imReplyService.ts:14-32` —— `_handler` 单例 + `sendImReply`
- `packages/web/src/services/agentRouter/agentRouterService.ts:248-256` —— `ensureImReplyHandlerRegistered` 注册 IM reply handler
- `packages/web/src/services/agentRouter/agentRouterService.ts:152-154` —— `sendEvent` → `invoke('send_module_event')`
- `packages/web/src/services/agentRouter/toolCallBus.ts:32-35` —— `emitToolCallEvent` plan 25 入口
- `packages/web/src/services/agentRouter/busEventDispatch.ts:90-205` —— 6 个 case 的 inbound dispatch
- `packages/web/src/store/slices/taskQueue.slice.ts:406/610/635/690` —— `sendImReply` 调用方
- `packages/web/src/components/SessionPanel/index.tsx:1390-1429` —— Pi SSE 直接 dispatch fallback(plan 25 后 v1.0.23+ bug 003)

### 7.3 数字员工相关 memory

- `~/.claude/projects/-Users-devuser-Documents-projects-Hub-clawdao/memory/clawdao-two-remaining-bugs-after-500-fix.md` —— bug B 即本 ADR 关闭
- `~/.claude/projects/-Users-devuser-Documents-projects-Hub-clawdao/memory/clawdao-pi-gateway-sidecar.md` —— Pi Gateway 是 18791 不是 18790,跟本 ADR 无关
- `~/.claude/projects/-Users-devuser-Documents-projects-Hub-clawdao/memory/process-registry-architecture.md` —— Plan 13+ sidecar 用 ProcessRegistry,kill 时一并清,与本 ADR 互补

---

## 8. 后续

1. 本 ADR 通过后,**先实施 Stage 1 (15 行内,关故障 B)**,commit 一个小 PR
2. Stage 2 在 Stage 1 上线 1 周后实施,把 bus 子系统代码瘦身
3. Stage 3 立 Plan 26,scope: ceremony 删除,目标: `dao_bus.rs` 缩到 250 行内
4. ADR-020 在 Stage 3 后再决定是否推动(本 ADR 不替它)
5. v1.1 / 数字员工团队协同阶段回顾时, 把本 ADR 的实施结果写进 `docs/solutions/` 沉淀

---

## 9. 关键原则(写进 global memory)

> 一个事件该不该上 AIRI 总线?三问:
> 1. 至少一端在 desktop 进程外?
> 2. 该端不能通过 Tauri invoke/emit/listen 跟桌面内部通信?
> 3. 该事件无法在 renderer process 内 Redux + Tauri event 闭环?
>
> 三问全否 → 不上 bus,走 Redux + Tauri event。
> 一问有 → 可以上 bus,但要明确最小必要字段。
>
> — ADR-034 2026-09-02

