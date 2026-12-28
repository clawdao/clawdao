# ADR-036：v1.0.29 plan 045 多会话并行持久化 — EventSource Singleton + SQLite Overflow + 退出拦截

> **状态**：已接受（2026-09-05，v1.0.29 ship）
> **影响版本**：v1.0.29+（plan 045）
> **配套规划**：docs/plans/v1/v1.0.29/45-multi-session-persistence.md
> **配套审计**：docs/plans/v1/v1.0.29/46-multi-session-audit.md

## 背景

v1.0.28 之前的 chat 流程里，每个 React 组件（`CeoChat` / `SessionPanel` / `useActiveChatSession`）各自 `useEffect` 创建一个 `EventSource`，`onmessage` 派发事件，`cleanup` 时 `eventSource.close()`。这个生命周期有三个用户已经报过的失败模式：

1. **切走 tab 即丢流**：用户在老板页发起 CEO prompt，思考指示"●●●"动起来后切换到「应用」或「发现」导航，BossPage unmount → EventSource close → 切回来时 stream 已断，placeholder bubble 卡在"处理中"直到刷新。
2. **多会话串扰**：每个 panel 各自起 EventSource，Tauri webview 不会去重，2 个 panel × 同一 topic = 2 倍事件流量。
3. **退出丢任务**：OS X 按钮直接 `process_registry.kill_all()`，没有 in-flight 询问，用户莫名其妙丢 CEO 5 分钟 prompt。

`chatTaskRegistry` (v1.0.28) 已经把"aborter / placeholders / isProcessing"提升到 process-wide 单例并 survive component unmount，但事件流（EventSource）仍是 per-mount 的。Plan 045 把事件流也提升到 process-wide。

## 决策

### 1. EventSource 升级为 per-topic singleton（`services/agent-events.ts`）

- 一个 topic（`clawdao:employee:<employeeId>` 或 `clawdao:employee:ceo`）一个 `EventSource`。
- 第一次 `subscribeAgentEvents(topic, fn)` 时打开 `EventSource`；最后一个 subscriber 离开时关闭（释放 server-side bus slot）。
- 中途 unmount 不关：`subscribeAgentEvents` 返回 unsub，组件 unmount 调 unsub；如果还有其他 subscriber，EventSource 保持。
- `?since=<lastSeq>` 自动续传：每次收到带 `seq` 的事件，singleton 更新内部 `lastSeq`；`onerror` + EventSource 关闭 → 重连时 URL 带 `since=<lastSeq>`，sidecar 端 `drainBusSinceWithFallback` 补 gap。

### 2. Sidecar 端 buffer 扩容 + SQLite 兜底（`agent-server/src/ws-bus.ts` + `bus-event-log.ts` + `db.ts`）

- `BUFFER_CAP` 256 → 4096：单 CEO 5 分钟 prompt 约 2000–3000 streaming deltas，4096 覆盖。
- `BUS_FLUSH_THRESHOLD` = 3072 (75%)：buffer 涨到此水位触发 `flushSliceToDb`，把 head 一半移到 SQLite 后 splice（不是只 append 不删 —— v1.0.28 早期设计 bug）。
- `PRUNE_KEEP_LAST` = 30 000：每次 flush 后裁剪 persistent log 到 N 行，防 disk 涨。
- `bun:sqlite` (zero new dep) + WAL mode + 5s busy_timeout + `CLAWDAO_CONFIG_HOME` env override (测试用)。
- `drainBusSinceWithFallback` 合并 buffer + DB：buffer 覆盖 tail（flush 后新事件），DB 覆盖 head（flush 之前已 publish 的），按 `seq` 严格 newer-than 合并。

### 3. SSE route 接受 `?since=`（`agent-server/src/launcher.ts`）

- `GET /api/sse/:topic?since=N`：先 `drainBusSinceWithFallback(topic, N)` 补 gap，再 `busSubscribe` 接 live。`?token=` 鉴权保留。
- 发 `connected` + `replay-complete` 帧（replay-complete 携带 `since=<newCursor>`，客户端用以更新 lastSeq）。

### 4. 退出拦截（`src-tauri/src/lifecycle.rs` + `lifecycle/window-close.ts`）

- Rust `on_window_event` 拦截 main window `CloseRequested` → `api.prevent_close()` + emit `app://close-requested`。
- 客户端 `installCloseHandler` 监听 → 查 `chatTaskRegistry.activeCount()`。
  - = 0：直接 `invoke('confirm_close_window', { allow: true })`
  - > 0：`store.dispatch(closeConfirmationSlice.actions.request({ activeCount }))` → 弹 3 选项 Modal（`CloseConfirmationDialog`）
- 3 选项：
  - 取消 → `confirm_close_window({ allow: false })`，窗口保持
  - 确认退出 → `confirm_close_window({ allow: true, stopTasks: false })`，任务后台继续
  - 停止所有任务并退出 → `chatTaskRegistry.listActiveSessions()` 遍历 abort → `confirm_close_window({ allow: true, stopTasks: true })`
- Rust 收到 `allow: true` → 跑现有 child cleanup + `window.destroy()`（destroy 跳过 CloseRequested handler，避免循环）。

### 5. 重启恢复（`agent-server/src/active-session-state.ts` + `lifecycle/active-session-sync.ts`）

- Sidecar `active_session_state` SQLite 表（topic PK / session_id / employee_id / last_seq / last_event_type / is_processing / updated_at）：mirror in-flight 任务。
- 客户端 boot path：`App.tsx` mount → `restoreActiveSessions()` → 拉 `/api/active-sessions` → 遍历 `chatTaskRegistry.register({ sessionId, aborter: ghost, isGhost: true })` 重建 ghost（isProcessing=true, no real aborter）。
- Ghost 由 `services/agent-events.ts` 自动用 `?since=<lastSeq>` resume，UI 立即显示"运行中"+ 实际流补 gap。

### 6. 5 态徽标（`components/SessionPanel/SessionStatusBadge.tsx` + `store/slices/agentEvents.slice.ts`）

- `agentEvents` slice (`lastByTopic`)：singleton 每次 dispatch 前写一份，badge 读 `thinking` 态用。
- 5 态：idle（不渲染）/ running（蓝 ● 脉冲）/ **thinking**（紫 ● ● ● 呼吸点，3s 内有 thinking chunk）/ completed（绿 ✓ 1.5s 渐隐）/ failed（红 ✕ 持续）。
- `topic` 派生：session.employeeId 或 session.agentIds[0] → `clawdao:employee:<id>`。

## 单一机制（§10）

| 旧机制 | 新机制（plan 045 单一实现位置） |
|---|---|
| 3 个 per-mount EventSource（CEO/Employee/Overlay 各自起） | `services/agent-events.ts` singleton，按 topic 复用 |
| `eventSource.close()` on prompt end | `unsubAgentEvents()` 仅在 `abort()` / 错误路径调，prompt 完成保留 |
| 256 内存 buffer | 4096 内存 + SQLite overflow（`bus-event-log.ts`） |
| 退出直接 kill | `confirm_close_window` 3 选项 handshake（`lifecycle/window-close.ts`） |
| ghost 重启后靠运气 | `active_session_state` SQLite 表 + `restoreActiveSessions` boot path |

## 风险与缓解

| 风险 | 缓解 |
|---|---|
| SQLite flush 阻塞 publish | prepared statement + 短事务（`db.transaction(() => { ... })()`） |
| EventSource 跨 mount 持续 → 多窗口重复订阅 | per-topic 单例 + last unsub 才关（`agent-events.ts`） |
| 多窗口每个窗口都弹关闭确认 | Rust 端只拦截 main window label，secondary webview 直接 close |
| 用户连点 X 触发多次 handshake | slice 状态机 + idempotent `request` action |
| `bun:sqlite` 不在非 bun runtime 工作 | agent-server runtime 是 bun（launcher.ts 注释），Tauri fallback 不进入此路径 |

## 测试

- `bun test agent-server`：142/142 pass（20 个新：bus-event-log 8 + ws-bus-fallback 6 + active-session-state 6）
- `vitest desktop`：2197/2197 pass（17 个新：agent-events 5 + chatTaskRegistry 3 + SessionStatusBadge 5 + agentEvents.slice 4）
- `cargo check src-tauri`：Finished dev profile in 17.26s（lifecycle.rs + lib.rs 改动无错）
- 1 pre-existing flaky（`task-processor.test.ts`）与本工作无关

## 落地 Commits

- `84623639` W1 — 后端 P0 + 前端 EventSource singleton + adapter 改造
- `87e282f7` W2 — useCeoChat mount-time 状态恢复
- `29a829bb` W3 — Day 5 P0 退出拦截（Rust + 前端）
- `3cb9ff2d` W4 — 退出弹窗 UI + Session 列表 4 态徽标
- `2b3554f2` W5 — Day 5 P1 active session SQLite 持久化 + 重启恢复
- `9953eee1` W6 — Day 4 P1 agentEvents slice + 5 态徽标（thinking 升级）

worktree: `feat/v1.0.29-multi-session`（基于 dev 34ecdf06）
