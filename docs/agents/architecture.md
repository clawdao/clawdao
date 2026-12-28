# ClawDao 架构与运行时（分册）

> ⭐ 从 `AGENTS.md` 拆出（2026-11-17）。**常驻层在 `AGENTS.md`；本册按需读。**
>
> ## 为什么拆
>
> `AGENTS.md` 曾膨胀到 **366KB / 232,801 字符**，而 Pi SDK 会把项目上下文文件
> **全文**注入 `system.sections.project_context`（`resource-loader.js` 的
> `loadContextFileFromDir()` 是 `readFileSync` 全文，**无任何长度上限**）
> ⇒ **每个新会话一开门就自带约 11 万 token 的固定前缀**
> ⇒ 真机实测（2026-11-17）：全新员工会话（仅 1 条 user 消息）首轮
> `usage.input = 114,893` tokens ⇒ 一次性占满 128k 窗口的 89.8%
> ⇒ 用户报「我这是开启的新会话，怎么出现上下文达到上限？」。
>
> ⭐ 压缩救不了：SDK 压缩排除 system 消息（`compaction.js:51`）、压缩条目把
> `systemMessage` 原样复制回去（`session-manager.js:895`）、ClawDao 护栏把前缀当
> `protectedPrefix` 永不裁剪（`sdk-context-budget.ts:383`）
> ⇒ 「新建会话 / 点压缩」只是重新灌一遍同样的前缀 ⇒ 必然重现。

> ## 何时读本册
>
> - 改架构 / 动模块总线 / 写 Agent manifest 前
> - 要查「某个模块归谁管」「事件怎么流」时
>
> ## 与既有机制的关系
>
> - **编码规范不在本册**（模块化 / 依赖方向 / 测试 / 命名）⇒
>   [`docs/coding-standards.md`](../../docs/coding-standards.md)（单一机制原则只保留一份真值）。
> - 协议细节在 [`docs/architecture/`](../../docs/architecture/)。

---

## Architecture (v1.0.22+，v1.0.25 后 LiveAct 远程服务加入)

ClawDao v1.0.22 uses Tauri 2.0 with the bus server-runtime as its agent engine, connected via WebSocket through a Rust IPC bridge. Overlay is bound to the active Session as its visualization layer.

**v1.0.25 后**（B2 真实视频输出）：
- **LiveAct 真实视频**：通过 gRPC 调远程 `liveact-server`（用户自托管 Docker），不在 ClawDao 进程内嵌 Python
- **StagePanel**：替代 v1.0.22 AvatarPanel（VRM/Live2D）作为唯一主路径
- **lipSync 抽象保留**：audio → viseme 驱动 B2 视频中的嘴型同步
- **v1.0.27 后**：VRM/Live2D 一次性 git rm，B2 成为唯一路径；B2 不可达时显示引导页

```
┌──────────────────────────────────────────────────────────┐
│   Tauri 2.0 Shell (Rust)                                 │
│   - airi_bus: WebSocket ↔ IPC bridge                     │
│   - agent_runtime: process mgmt (legacy)                 │
│   - commands: IPC handlers                               │
├──────────────────────────────────────────────────────────┤
│   React 19 Frontend (TypeScript)                         │
│   - SessionPanel: multi-agent chat via bus               │
│   - AvatarPanel: VRM / Live2D renderer                   │
│   - VoiceTab / CharacterTab / MCPTab: settings           │
│   - Pipeline: event-driven agent orchestration           │
├──────────────────────────────────────────────────────────┤
│   Services & Store (TypeScript)                          │
│   - moduleBus: bus event routing (Tauri listen/invoke)  │
│   - adapters: BaseAgentAdapter → MCP / OpenClaw / etc.   │
│   - stt / tts / vad: voice stack                         │
│   - lipSync: audio → viseme for avatar                   │
│   - providerCatalog / providerSlice: LLM config          │
│   - registryLoader: YAML agent manifest parser           │
├──────────────────────────────────────────────────────────┤
│   bus server-runtime (Node.js child process, port 18790) │
│   - Module registry & WebSocket hub                      │
│   - Event broadcast (input:text → output:gen-ai:chat)    │
├──────────────────────────────────────────────────────────┤
│   Agent Adapters (TypeScript / External via SDK)         │
│   - OpenClaw Adapter (WS/HTTP)                           │
│   - Generic MCP Adapter (stdio / HTTP)                   │
│   - Third-party agents via @clawdao/agent-sdk            │
└──────────────────────────────────────────────────────────┘
```

### Key Rust Modules

| Module | Responsibility |
|--------|---------------|
| `airi_bus` | WebSocket client for bus server-runtime. Manages connection lifecycle (connect, heartbeat, auto-reconnect), routes events between frontend and AIRI bus via Tauri IPC. Emits `airi:bus:event` / `airi:bus:state`. |
| `agent_runtime` | Process lifecycle manager: spawn, kill, health-check, status tracking. State machine: installed → stopped → starting → running / error. |
| `project_runtime` | 应用 Project 进程生命周期：跨平台 spawn（`sh -c` / `cmd /c`）、真实 pid、sysinfo 进程树 kill、监听端口自动探测（`lsof`/`netstat` + stdout 模式）、`project:runtime:state` 事件。前端经 `project_status` 在卡片重挂载时恢复运行状态。 |
| `commands` | Tauri IPC command handlers bridging frontend requests to Rust backend. |

### Key Frontend Modules

| Module | Responsibility |
|--------|---------------|
| `moduleBus` | Bridges Rust `airi_bus` to Redux. Pure event-driven via `listen('airi:bus:event')` — no polling. Routes `input:text` to agents and dispatches output events to Redux. |
| `BaseAgentAdapter` | Abstract base for all agent adapters. Event-driven: `registerWithBus()` announces as a bus module, `onInputText()` subclasses implement execution, `sendOutputToBus()` emits standardized `output:gen-ai:chat:message`. |
| `pipeline` | Event-driven pipeline runner. `executeAgentViaBus()` sends `input:text` and resolves Promise when matching output event arrives. |
| `stt / tts / vad` | Voice stack. STT: Web Speech API + OpenAI Whisper. TTS: Web Speech API + OpenAI TTS. VAD: Web Audio API volume-threshold detection. |
| `lipSync` | Audio buffer analysis → RMS energy per chunk → viseme weights (A/E/I/O/U/sil) with smoothing. |
| `providerCatalog` + `providerSlice` | 7-provider LLM config catalog. Redux-managed CRUD with JSON import/export. |
| `modelCatalog` + `modelSlice` | Unified model management (cloud + local). Local models support AIGCPanel-style `config.json` discovery, validation, and lifecycle integration with `aigcSlice`. |
| `localModelConfig` | Parses and validates AIGCPanel-style `config.json` for local models: field validation, platform/arch compatibility check, semver version matching, function-to-model-type mapping. |
| `registryLoader` | Runtime YAML agent manifest parser (`js-yaml`). Reads `registry/agents/*.yml`, validates, populates Redux. |
| `projectInspector` | 应用 Project 自我探查唯一实现（§10）：`inspectProject()` 输出能力画像（lifecycle declared/detected/none、HTTP 端口、CLI 判定、启动命令）。卡片按钮矩阵（运行/主页/终端/会话调用）由它驱动。 |
| `useProjectRuntime` | 订阅 Rust `project_runtime` 的 hook：恢复 + 事件驱动更新运行状态（真实 pid / entryUrl），供 ProjectCard 使用。 |
| `useWakeWord` | Frontend hook for wake word detection. Listens to `voice:wake-word-detected` events, triggers Overlay show + STT start. Auto-stops TTS on barge-in. |

### Data Flow

1. **Initialization**: `main()` → `setup()` → starts bus server-runtime child process → Rust `airi_bus` connects WebSocket → frontend `moduleBus` listens to Tauri events.
2. **User Input**: `SessionPanel.sendMessagesViaBus()` → `moduleBus.routeInputText()` → Rust IPC `route_input_text` → `airi_bus.rs` WebSocket → bus server-runtime → broadcast to registered agent modules.
3. **Agent Execution**: Agent adapter receives `input:text` → `onInputText()` → agent executes → `sendOutputToBus()` → `output:gen-ai:chat:message` → bus broadcast → Rust WebSocket → Tauri `airi:bus:event` → Redux `airiBusSlice` → `updateMessage()` → UI.
4. **Voice Integration**: 🎤 Mic button → `useVAD` + `useSTT` → speech transcribed → auto-send as `input:text`. Agent reply → if `autoTTS` enabled → `useTTS.speak()` triggers audio output.
5. **Avatar Integration (B2 真实视频)**: 🎭 舞台形象只有一条路径 —— B2 真实视频输出（`StagePanel` / `RealAvatarPlayer` ↔ liveact-server，见 §12 of `docs/architecture/data-flow.md`）。
   - ⚠️ **VRM / Live2D 渲染器已于 v1.0.27 删除（ADR-023），残留的 stub 组件、preset 模型、`pixi-live2d-display` 依赖与随包分发的 `live2dcubismcore.min.js`（Live2D 专有许可）已于 v1.0.39 / P0-1 清零。
   - `avatarType` 只有 `'real' | 'none'`；历史值（`'vrm'` / `'live2d'`）在读取时由 `normalizeAvatarType()` 降级为 `'none'`。
6. **Overlay as Session Visualization (v1.0.4)**: Overlay window renders the **active Session's avatar** and can trigger voice input directly via `useSTT`. Overlay is not an independent avatar player — it is the visualization layer of the current Session. See `docs/guides/session-and-avatar.md`.
7. **Voice Wake Word (v1.0.5)**: Rust backend (`voice/wakeword.rs`) uses `cpal` + `tract-onnx` for continuous wake word detection. Microphone → VAD gate → ONNX inference → `voice:wake-word-detected` event → Overlay shows + STT starts. Simulation mode (volume gate) works without ONNX models.
8. **Local Model Management**: ModelTab supports adding local models via AIGCPanel-style `config.json` selection. Flow: user picks `config.json` → `localModelConfig.parse()` validates fields → platform/arch/version checks → model info preview → confirm → `modelSlice.addModel()` persists config → `aigcSlice.launchModel()` manages service lifecycle (start/stop).
9. **Persistence**: Agent configs, provider settings, character cards, and session history survive app restart via SQLite.

## Architecture Notes

- **Local-first**: All data stored locally in SQLite; cloud sync is optional
- **AIRI Integration**: bus server-runtime (`@proj-airi/server-runtime` 0.9.0) runs as Node.js child process on port 18790. Rust `airi_bus.rs` connects via WebSocket and bridges to Tauri IPC. The frontend never connects directly to AIRI.
- **Event-driven**: All agent communication flows through the module bus. Adapters no longer call `agentRuntime.execute()` directly; they receive `input:text` events and emit `output:gen-ai:chat:message` events.
- **Code splitting**: 重型渲染组件（如 `RealAvatarPlayer` / `FireworksGame`）用 `React.lazy()` + `Suspense` 惰性加载，只有真正展示时才拉取对应 chunk。
- **Adapter pattern**: Each agent type implements `BaseAgentAdapter`. Subclasses override `onInputText()` for execution logic and call `sendOutputToBus()` to return results.
- **Security**: Never pass user input directly to shell commands; use structured args arrays
- **Agent SDK**: `packages/agent-sdk/` provides `createAgent()` + `connect()` + `generateManifest()` for third-party developers to integrate with the ClawDao module bus.

## Agent Manifest Format

Agents are defined by YAML manifests in `registry/agents/`:

```yaml
apiVersion: v1
kind: Agent
metadata:
  name: opencode
  displayName: OpenCode
  description: "AI coding agent"
  version: "1.0.0"
  author: "OpenCode Team"
  tags: ["coding"]
spec:
  type: "opencode"
  detect:
    commands: ["opencode", "--version"]
  install:
    macos: "brew install opencode"
  runtime:
    startCommand: "opencode serve --port {{PORT}}"
```

## Module Bus Event Handling Conventions

### Module Announcement Deduplication

The `module:announced` event is broadcast by the bus server-runtime whenever a module registers. Due to auto-reconnect logic, the same module may announce multiple times within a short window.

**Rule**: Both Rust backend and frontend MUST deduplicate `module:announced` events.

- **Rust (`airi_bus.rs`)**: Maintain `last_announce_times: Mutex<HashMap<String, Instant>>` in `BusInner`. Skip processing if the same module name announced within **5 seconds**.
- **Frontend (`moduleBus.ts`)**: Maintain `lastAnnounceTimes` Map. Skip Redux dispatch if the same module announced within **2 seconds**.

**Rationale**: Prevents log spam, redundant state updates, and unnecessary re-registration of consumers.

### Reconnect Race Condition Prevention

When the reconnect monitor spawns a new connection, old read/heartbeat loops may still be running. They must NOT overwrite the state of the newer connection.

**Rule**: Use a connection-generation counter (`AtomicUsize`) in `BusInner`. Each `connect()` increments it. Old loops check the counter before modifying `BusState`; if mismatched, they exit silently.

**Never** reset `reconnect_attempts` to 0 on successful connect without ensuring old loops have terminated.

## Agent Adapter Architecture Notes

### Current State: Independent WebSocket per Adapter

Each agent adapter (`OpenCodeAdapter`, `OpenClawAdapter`, etc.) creates its **own independent WebSocket connection** to the module bus (`ws://127.0.0.1:18790/ws`) via `BaseAgentAdapter.registerWithBus()`. This is required because the bus's module model treats each WebSocket connection as a distinct module identity.

**Key files:**
- `packages/web/src/services/adapters/base.ts` — `BaseAgentAdapter` with WebSocket registration
- `packages/web/src/services/adapters/opencode.ts` — OpenCode REST API + SSE adapter
- `packages/web/src/services/adapters/openclaw.ts` — OpenClaw CLI adapter

### Bus Registration Retry Logic

`BaseAgentAdapter.registerWithBus()` implements exponential backoff retry (max 3 attempts, 1s interval). Adapters MUST NOT silently swallow registration failures — if the bus connection fails, the adapter should mark the instance status as `'error'` and surface the error to the user.

### OpenCode Adapter Specifics

- **Provider Config Sync**: OpenCode requires valid `~/.config/opencode/opencode.json` provider configuration. The adapter cannot auto-sync provider config yet (unlike OpenClaw's `openclawConfigManager`). When `ProviderModelNotFoundError` occurs, the adapter returns a friendly Chinese error message directing the user to configure their provider.
- **Session Reuse**: The adapter caches `sessionId` per instance in `sessionIds` Map to avoid creating a new session for every message.
- **API Format**: OpenCode's `POST /session/{id}/message` expects `{ parts: [{ type: "text", text: "..." }] }` — this format is correct. A 400 response typically indicates a provider configuration error, not a payload format error.

### SessionPanel Agent Status Check

Before sending a message to an agent, `SessionPanel.sendMessagesViaBus()` MUST check `agentRuntimeSlice` for a `status === 'running'` instance. If the agent is not running, it immediately updates the placeholder with a clear error message (e.g., "❌ OpenCode 未启动。请先在 Agent Hub 中启动该 Agent..."), preventing meaningless fallback messages or 60-second timeouts.

### Future: Unified Bus Architecture (v2.2+)

The long-term goal is to eliminate per-adapter WebSockets and route all adapter events through `moduleBus` (Rust IPC). This requires modifying `airi_bus.rs` to support **proxy module registration** — allowing the `clawdao-bridge` to announce and consume events on behalf of adapters. See `docs/guides/agent-manifest-spec.md` for the architecture roadmap.

## Agent Manifest v2 & Generic Adapter Roadmap

ClawDao aims to support **zero-code agent onboarding** via declarative YAML manifests. The v2 manifest spec defines:

- `spec.type`: `generic-rest`, `generic-cli`, `mcp`
- `spec.communication`: REST API endpoints, message format templates, SSE/WS response parsing
- `spec.providerSync`: Auto-mapping ClawDao LLM provider config to agent config files
- `spec.runtime`: Template-based start/stop commands with health checks

**Full spec**: [`docs/guides/agent-manifest-spec.md`](../../docs/guides/agent-manifest-spec.md)

**Current registry examples**:
- `registry/agents/opencode.yml` — v1 format (metadata only, runtime hard-coded)
- `registry/agents/openclaw.yml` — v1 format

**Migration plan**:
1. Complete `GenericRestApiAdapter` and `GenericCliAdapter` implementations
2. Migrate `opencode.yml` and `openclaw.yml` to v2 format
3. Update `registryLoader.ts` to parse and validate v2 manifests
4. Build AgentHub UI for one-click install from manifest
