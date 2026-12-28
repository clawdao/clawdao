---
title: "ClawDao 第三方 Agent 接入指南"
type: extension
status: drafting (v1.0.9 阶段 B)
date: 2026-06-24
last_updated: 2026-06-24
phase: v1.0.9
parent: docs/plans/v1/03-doc-baseline.md
related: packages/agent-sdk/ / docs/architecture/ground-truth.md
---

# ClawDao 第三方 Agent 接入指南

> **目标读者**：希望把自己的 AI Agent 接入 ClawDao runtime 的开发者。
> **前置**：Node.js 22+ / TypeScript 5+。能跑通 ClawDao 桌面端。

---

## 1. 概述

`@clawdao/agent-sdk` 是一个轻量级 SDK，让你能用 ~50 行代码写一个接入 ClawDao runtime 的 Agent。

**两个关键概念**：

| 概念 | 说明 |
|---|---|
| **Module Bus** | ClawDao 内部事件总线（基于 WebSocket）。所有 Agent 通过它收 `input:text` 事件并发 `output:gen-ai:chat:message` |
| **agent-sdk** | SDK 封装了 WebSocket 协议 + 事件序列化 + 错误重连，让你只关注 Agent 业务逻辑 |

**SDK vs 内置 Adapter**：

- SDK：给**第三方** Agent 开发者用。运行时通过 npm 引入 + 写自己的 onInputText 逻辑
- 内置 Adapter：ClawDao 仓库内的 Pi / OpenClaw / OpenCode / MCP 4 个 Adapter，与 SDK 协议相同但共享运行时上下文

**两者不可互换**。SDK Agent 运行在外部 Node 进程；内置 Adapter 跑在 Tauri renderer 进程。

---

## 2. 5 分钟接入

### 2.1 安装

```bash
mkdir my-clawdao-agent && cd my-clawdao-agent
yarn init -y
yarn add @clawdao/agent-sdk
yarn add -D typescript @types/node ts-node
```

### 2.2 最小 Hello World

```typescript
// src/index.ts
import { createAgent, defineAgentConfig } from '@clawdao/agent-sdk'

const agent = createAgent({
  config: defineAgentConfig({
    id: 'hello-agent',
    displayName: 'Hello Agent',
    description: 'Echoes back whatever the user says',
    version: '0.1.0',
    author: 'Your Name',
    tags: ['demo'],
  }),

  // 核心：处理用户输入
  onInputText: async (text, sessionId) => {
    return `Echo: ${text}`
  },
})

// 连接到 ClawDao runtime (默认端口 18790)
await agent.connect('ws://localhost:18790')
console.log('Agent connected and listening for input:text events')
```

### 2.3 跑起来

```bash
# Terminal 1: 启动 ClawDao 桌面端
yarn dev  # 在 ClawDao 仓库根

# Terminal 2: 启动你的 Agent
npx ts-node src/index.ts
```

打开 ClawDao SessionPanel 输入"hello" → 你的 Agent 会回复"Echo: hello"。

---

## 3. API 参考

### 3.1 `defineAgentConfig(config)`

定义 Agent 元数据。

```typescript
defineAgentConfig({
  id: 'my-agent',           // 必填，唯一标识
  displayName: 'My Agent',  // 必填，显示名
  description: '...',       // 可选
  version: '1.0.0',         // 可选，默认 '1.0.0'
  author: '...',            // 可选
  tags: ['coding'],         // 可选
  icon: '...',              // 可选，icon URL
})
```

### 3.2 `createAgent(options)`

创建 Agent 实例。

```typescript
interface AgentOptions {
  config: AgentConfig                              // Agent 元数据
  onInputText: (text: string, sessionId?: string) => Promise<string>
  onInputVoice?: (text: string, sessionId?: string) => Promise<string>
}
```

**返回值**：

```typescript
{
  config: AgentConfig
  connect: (url: string, moduleName?: string) => Promise<ConnectedAgent>
}
```

### 3.3 `connect(url, moduleName?)`

连接到 Module Bus。

| 参数 | 类型 | 说明 |
|---|---|---|
| `url` | `string` | WebSocket URL，默认 `ws://localhost:18790` |
| `moduleName` | `string?` | 在 bus 上的注册名，默认 `${id}-agent` |

**返回值**：

```typescript
interface ConnectedAgent {
  disconnect: () => void
  sendOutput: (text: string, sessionId?: string, extra?: Record<string, unknown>) => void
}
```

**错误**：

- `Connection timeout`（10 秒） — runtime 没启动
- `WebSocket error` — 端口冲突 / 协议错

### 3.4 `sendOutput(text, sessionId?, extra?)`

主动发送输出（一般在响应 `onInputText` 时由 SDK 自动调用，但你可以主动 push）。

```typescript
connectedAgent.sendOutput('Server announcement', undefined, {
  source: 'admin',
  priority: 'high',
})
```

---

## 4. 高级用法

### 4.1 工具调用（Function Calling）

```typescript
import { createAgentWithTools } from '@clawdao/agent-sdk'

const agent = createAgentWithTools({
  config: defineAgentConfig({ id: 'tool-agent', displayName: 'Tool Agent' }),
  onInputText: async (text) => {
    // 你的 LLM 调用：决定是否调用工具
    if (text.startsWith('/calc ')) {
      return `[Tool] ${eval(text.slice(6))}`  // 不要 eval 生产代码
    }
    return `Got: ${text}`
  },
  tools: [
    {
      definition: {
        name: 'get_weather',
        description: '查询某地天气',
        parameters: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
        },
      },
      handler: async ({ city }) => {
        return { city, temp: 22, condition: 'sunny' }
      },
    },
  ],
})
```

### 4.2 记忆工具集成

Agent 可以读写 ClawDao 记忆系统：

```typescript
onInputText: async (text, sessionId) => {
  // 调 ClawDao 记忆 API
  const memories = await fetch(`http://localhost:18790/api/memory/list?session=${sessionId}`)
  const facts = await memories.json()

  return `你之前提过：${facts.slice(0, 3).map(f => f.content).join('; ')}`
}
```

### 4.3 多 Agent 协同

多个 SDK Agent 可同时注册到 bus，按 `event.data.to` 字段路由：

```typescript
// Agent A: 接收所有 input:text
agentA.onInputText = (text) => handleA(text)

// Agent B: 监听 Agent A 的输出
ws.onmessage = (ev) => {
  const event = JSON.parse(ev.data).json
  if (event.type === 'output:gen-ai:chat:message' && event.data.from === 'agentA') {
    handleB(event.data.text)
  }
}
```

---

## 5. 部署

### 5.1 npm 包发布

```bash
yarn build
npm publish --access public
```

### 5.2 内部 Registry

ClawDao 有内置 agent registry（`registry/agents/*.yml`）。提交 PR 把你的 Agent 收录：

```yaml
# registry/agents/my-agent.yml
apiVersion: v1
kind: Agent
metadata:
  name: my-agent
  displayName: My Agent
  description: "..."
  version: "0.1.0"
  author: "Your Name"
  tags: ["custom"]
spec:
  type: "my-agent"
  detect:
    commands: ["my-agent-cli", "--version"]
  install:
    macos: "brew install my-agent"
  runtime:
    startCommand: "my-agent serve --port {{PORT}}"
```

### 5.3 Agent 市场（v1.4）

未来 ClawDao Agent 市场支持评分 / 评论 / 付费。当前阶段（v1.0）仅支持本地 + 内部 Registry。

---

## 6. 案例

### 6.1 Hello World（最简）

见 `packages/agent-sdk/examples/hello-world/`。

### 6.2 Self Evolution

见 `packages/agent-sdk/examples/self-evolution/`：基于 ClawDao 记忆工具的自我演化 demo。

### 6.3 Tool Calling

见 `packages/agent-sdk/examples/tool-calling/`：Function calling + 多工具路由。

### 6.4 内置 Agent

| Agent | 实现 |
|---|---|
| Pi | `packages/web/src/services/adapters/pi.ts`（不在 SDK 包内，是内置 Adapter） |
| OpenClaw | `packages/web/src/services/adapters/openclaw.ts` |
| OpenCode | `packages/web/src/services/adapters/opencode.ts` |

---

## 7. 协议事件

### 7.1 入站（runtime → Agent）

| 事件 | 字段 | 何时触发 |
|---|---|---|
| `input:text` | `text`, `sessionId` | 用户在 SessionPanel 输入文本 |
| `input:voice` | `text`, `sessionId` | STT 识别结果 |

### 7.2 出站（Agent → runtime）

| 事件 | 字段 | 何时发 |
|---|---|---|
| `output:gen-ai:chat:message` | `text`, `sessionId`, `timestamp`, `sourceModule` | Agent 回复 |
| `output:gen-ai:chat:complete` | `sessionId` | Agent 完成流式输出（多 chunk 后） |
| `tool-call` | `id`, `name`, `arguments` | 工具调用请求 |
| `tool-result` | `id`, `result` / `error` | 工具调用结果 |

### 7.3 事件格式

所有事件使用 envelope 格式：

```json
{
  "json": { "type": "input:text", "data": { "text": "hello" } },
  "meta": {}
}
```

---

## 8. 调试

### 8.1 日志

- SDK 用 `console.log` 打印连接状态（`[AgentSDK]` 前缀）
- 开启 Redux DevTools（默认在 v1.0 启动）查看 bus event 流
- Tauri DevTools（`Cmd+Alt+I` macOS）查看 invoke 链路

### 8.2 常见错误

| 错误 | 原因 | 解决 |
|---|---|---|
| `Connection timeout` | runtime 没启动 | `yarn dev` 启动 ClawDao |
| `WebSocket error` | 端口冲突 / 防火墙 | 检查 18790 端口 |
| `Module not announced` | announce 消息格式错 | 检查 SDK 版本 |
| 输出不显示 | sessionId 不匹配 | 用 `event.data.sessionId` 透传 |

---

## 9. 资源

- SDK 源码：`packages/agent-sdk/src/index.ts`
- 示例：`packages/agent-sdk/examples/`
- 协议规范：见 `docs/architecture/ground-truth.md §2`（事件总线）
- 内置 Adapter 参考：`packages/web/src/services/adapters/`

---

> **v1.0.9 阶段 B 产出。** 与 `docs/extension/{skills,embedded-services,provider-integration}.md` 共同构成扩展文档。
