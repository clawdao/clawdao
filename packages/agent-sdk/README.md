# @clawdao/agent-sdk

ClawDao Agent SDK — Create custom agents for the ClawDao Agent Runtime.

## Installation

```bash
npm install @clawdao/agent-sdk
# or
yarn add @clawdao/agent-sdk
```

## Quick Start

```typescript
import { createAgent, defineAgentConfig } from '@clawdao/agent-sdk';

const myAgent = createAgent({
  config: defineAgentConfig({
    id: 'echo-agent',
    displayName: 'Echo Agent',
    description: 'Echoes back whatever you say',
    version: '1.0.0',
    author: 'Your Name',
    tags: ['demo', 'echo'],
  }),
  onInputText: async (text, sessionId) => {
    return `Echo: ${text}`;
  },
});

// Connect to ClawDao's Module Bus
const connected = await myAgent.connect('ws://localhost:18790/ws');

// The agent is now listening for input:text events
// and will respond with output:gen-ai:chat:message events

// Later, disconnect
connected.disconnect();
```

## API Reference

### `defineAgentConfig(config)`

Define agent configuration with sensible defaults.

**Required fields:**
- `id`: Unique identifier for the agent
- `displayName`: Human-readable name

**Optional fields:**
- `description`, `icon`, `version`, `author`, `tags`

### `createAgent(options)`

Create an agent instance.

**Options:**
- `config`: AgentConfig from `defineAgentConfig`
- `onInputText`: Handler for text input events `(text, sessionId?) => Promise<string>`
- `onInputVoice`: Optional handler for voice input events

**Returns:**
- `config`: The agent config
- `connect(url, moduleName?)`: Connect to module bus WebSocket

### `generateManifest(config)`

Generate a YAML-compatible manifest for registry publishing.

## Publishing to Registry

1. Create your agent using this SDK
2. Generate a manifest: `generateManifest(config)`
3. Save as `your-agent.yml` in the `registry/agents/` directory
4. Restart ClawDao — your agent will appear in the Agent Hub

## Protocol

The SDK communicates via the Module Bus protocol:

1. **Connect** to `ws://localhost:18790/ws`
2. **Announce** as a module with `module:announce`
3. **Register** as consumer for `input:text` events
4. **Receive** `input:text` events → process → **Send** `output:gen-ai:chat:message`

---

## ClawDao Invocation Syntax (v1.0.10+)

ClawDao 渲染端识别两种 invocation 语法，第三方 agent SDK 用户可放心使用 — 这是渲染端解析的，与 agent 协议本身解耦。

### Explicit `@` syntax

用户在聊天输入框里写：

```
@mcp:<server-id>:<tool-name> key=value key2="quoted value"
@skill:<skill-id> key=value
```

**调用流程**：

```
聊天输入
  → useCeoChat.send / SessionPanel.handleSendMessage
  → features/capabilities/parser/at-invocation-parser.ts::parseInvocations()
  → features/capabilities/dispatcher/invokeCapability.ts (统一调度)
      ├─ skill  → skillService (web_search / datetime 等内置)
      └─ mcp    → mcpBridge.callTool → Rust plugin:mcp::call_tool
  → 结果作为 tool_result 上下文回灌 LLM
```

**支持的 args 形态**：

- `key=value` — 简单值
- `key="value with spaces"` — 双引号
- `key='value with spaces'` — 单引号
- `key={"json":"value"}` — JSON 内嵌（自动解析）
- `key=true` / `key=false` / `key=null` / `key=42` — 类型自动推断

### LLM 自动调用

LLM 在 system prompt 里看到 `buildToolCatalog()` 注入的工具目录，回复中可以插入 `<<tool:server-id.tool-name args={...}>>` 文本标签，前端 `toolLoop.ts` 自动执行并把结果回灌，最多 5 轮循环。

**LLM 看到的 system prompt 节选**：

```
## MCP 工具目录（自动调用）

你可以通过输出 <<tool:server-id.tool-name args={...}>> 标签来调用 MCP 工具。
- server-id 必须是下方列出的已启用 MCP 服务 id。
- tool-name 必须是该服务下方的 tool 名。
- args 必须是合法的 JSON 对象，键名与该 tool 的 inputSchema 字段一致。
...
### minimax-mcp-js — MiniMax MCP JS
- tts — 语音合成，参数：{"voice":"string","text":"string"}
- image — 文生图，参数：{"prompt":"string","width":1024,"height":1024}
```

### 完整示例：调用 MiniMax-MCP-JS

```typescript
import { createAgent, defineAgentConfig } from '@clawdao/agent-sdk';

const voiceAgent = createAgent({
  config: defineAgentConfig({
    id: 'voice-broadcaster',
    displayName: 'Voice Broadcaster',
    description: 'Synthesizes voice from text via MiniMax MCP',
    version: '1.0.0',
    author: 'You',
    tags: ['voice', 'minimax', 'mcp'],
  }),
  // Your agent logic — the user can invoke your agent's skills via
  // the @skill:<your-id> syntax, OR via natural language that LLM
  // routes back to your onInputText handler.
  onInputText: async (text, sessionId) => {
    return `Received: ${text}`;
  },
});
```

用户在会话里写：

```
@mcp:minimax-mcp-js:tts voice="female" text="晚间新闻"
```

渲染端自动执行并把结果回灌 LLM，LLM 据此生成最终回复。

### 文档参考

- 架构文档：[docs/architecture/mcp-and-skills.md](../../docs/architecture/mcp-and-skills.md)
- 用户指南：[docs/guides/session-and-skills.md](../../docs/guides/session-and-skills.md)
