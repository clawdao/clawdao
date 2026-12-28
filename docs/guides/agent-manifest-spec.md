# Agent Manifest 规范 v2

> 本文档定义 ClawDao 平台接入新 Agent 的标准方式。遵循此规范，第三方开发者或用户只需提供一份 YAML/JSON Manifest，即可实现 Agent 的自动发现、安装、启动和通信，无需编写任何 TypeScript 适配器代码。

---

## 设计目标

1. **零代码接入**：填写 Manifest 即可上架新 Agent，类似 Docker Hub 或 Ollama Library
2. **多协议支持**：REST API、CLI、SSE、WebSocket、MCP 等通信方式统一抽象
3. **配置即代码**：运行时行为（安装、启动、健康检查、消息格式）全部通过声明式配置表达
4. **向后兼容**：v1 Manifest（OpenCode / OpenClaw）继续受支持，v2 是其超集

---

## 规范总览

```yaml
apiVersion: v2
kind: Agent
metadata:
  name: my-agent           # 唯一标识（kebab-case）
  displayName: My Agent    # 展示名称
  description: "..."
  version: "1.0.0"
  author: "Author Name"
  icon: "https://..."      # 可选
  tags: ["coding", "cli"]
spec:
  type: "generic-rest"     # 决定使用哪个 Generic Adapter
  detect: { ... }          # 如何检测 Agent 是否已安装
  install: { ... }         # 各平台安装命令
  runtime: { ... }         # 启动、停止、健康检查
  communication: { ... }   # 消息收发协议与格式
  providerSync: { ... }    # 可选：如何同步 LLM Provider 配置
```

---

## 字段详解

### `metadata`

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `name` | string | ✅ | 唯一 ID，kebab-case，如 `my-agent` |
| `displayName` | string | ✅ | 用户界面展示名称 |
| `description` | string | ✅ | 一句话描述 |
| `version` | string | ✅ | SemVer，如 `1.0.0` |
| `author` | string | ✅ | 作者或组织 |
| `icon` | string | ❌ | 图标 URL，支持 `https://` 或 `data:image/...` |
| `tags` | string[] | ❌ | 分类标签，如 `["coding", "automation"]` |

### `spec.type` — Adapter 类型

决定系统使用哪个内置 Adapter 来驱动该 Agent：

| 类型值 | 说明 | 适用场景 |
|--------|------|----------|
| `generic-rest` | 通用 REST API + SSE 适配器 | Agent 提供 HTTP REST API（如 OpenCode） |
| `generic-cli` | 通用 CLI 调用适配器 | Agent 通过命令行接收输入（如 OpenClaw） |
| `mcp` | Model Context Protocol 适配器 | 兼容 MCP stdio/HTTP 的 Agent |
| `opencode` | 内置 OpenCode 专用适配器 | 保留，用于特殊定制 |
| `openclaw` | 内置 OpenClaw 专用适配器 | 保留，用于特殊定制 |

> **未来目标**：当 `type` 为 `generic-*` 时，系统根据 `communication` 自动生成适配器行为，无需手写 `opencode.ts`。

### `spec.detect` — 安装检测

```yaml
detect:
  commands:               # 检测命令列表，任一成功即认为已安装
    - ["my-agent", "--version"]
    - ["which", "my-agent"]
  paths:                  # 检查文件是否存在
    - "/usr/local/bin/my-agent"
    - "/opt/homebrew/bin/my-agent"
  envVars:                # 检查环境变量是否存在
    - "MY_AGENT_API_KEY"
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `commands` | string[][] | ❌ | 检测命令，返回 exit 0 即成功 |
| `paths` | string[] | ❌ | 检查文件/目录是否存在 |
| `envVars` | string[] | ❌ | 检查环境变量是否存在 |

### `spec.install` — 安装命令

```yaml
install:
  macos: "brew install my-agent"
  linux: "curl -fsSL https://example.com/install.sh | sh"
  windows: "winget install MyAgent"
  universal: "npm install -g my-agent"   # 全平台通用 fallback
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `macos` | string | ❌ | macOS 安装命令 |
| `linux` | string | ❌ | Linux 安装命令 |
| `windows` | string | ❌ | Windows 安装命令 |
| `universal` | string | ❌ | 全平台通用命令，当无平台匹配时使用 |

### `spec.runtime` — 运行时配置

```yaml
runtime:
  startCommand: "my-agent serve --port {{PORT}}"
  stopCommand: "my-agent stop"           # 可选，优雅停止命令
  healthCheck:
    http: "http://localhost:{{PORT}}/health"
    interval: "5s"
    timeout: "3s"
    maxRetries: 5
  env:
    - name: API_KEY
      valueFrom: "provider_api_key"      # 从 ClawDao 全局 Provider 读取 API Key
    - name: MODEL
      value: "gpt-4o"                    # 固定值
  cwd: "{{AGENT_DIR}}"                   # 工作目录
  autoRestart: true                      # 崩溃后是否自动重启
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `startCommand` | string | ✅ | 启动命令，支持模板变量 |
| `stopCommand` | string | ❌ | 优雅停止命令，不提供则使用 `kill` |
| `healthCheck` | object | ❌ | 健康检查配置 |
| `healthCheck.http` | string | ❌ | HTTP 健康检查 URL |
| `healthCheck.interval` | string | ❌ | 检查间隔，如 `5s` |
| `healthCheck.timeout` | string | ❌ | 单次超时，如 `3s` |
| `healthCheck.maxRetries` | number | ❌ | 最大重试次数 |
| `env` | EnvVar[] | ❌ | 环境变量列表 |
| `cwd` | string | ❌ | 工作目录，支持模板变量 |
| `autoRestart` | boolean | ❌ | 崩溃后自动重启，默认 `false` |

**模板变量**：

| 变量 | 说明 | 示例值 |
|------|------|--------|
| `{{PORT}}` | 动态分配的端口号 | `60019` |
| `{{CLAWDAO_PORT}}` | ClawDao 前端端口 | `6001` |
| `{{CLAWDAO_ORIGIN}}` | ClawDao 前端 Origin | `http://localhost:6001` |
| `{{AGENT_DIR}}` | Agent 数据目录 | `~/.clawdao/agents/my-agent` |
| `{{HOME}}` | 用户主目录 | `/Users/devuser` |

**EnvVar 配置**：

```yaml
env:
  - name: API_KEY
    valueFrom: "provider_api_key"     # 从 ClawDao 全局 Provider 配置读取
  - name: BASE_URL
    valueFrom: "provider_base_url"    # 从 ClawDao 全局 Provider 配置读取
  - name: MODEL
    valueFrom: "provider_model"       # 从 ClawDao 全局 Provider 配置读取
  - name: CUSTOM_VAR
    value: "fixed-value"              # 固定字符串值
```

### `spec.communication` — 通信协议与消息格式

这是 `generic-rest` 和 `generic-cli` 的核心配置，定义了 Agent 如何接收输入和返回输出。

#### REST API 协议（`type: generic-rest`）

```yaml
communication:
  protocol: "rest-api"
  baseUrl: "http://localhost:{{PORT}}"
  endpoints:
    session: "/session"                           # POST 创建会话
    message: "/session/{{SESSION_ID}}/message"   # POST 发送消息
    events: "/event"                              # SSE 事件流端点
  messageFormat:
    contentType: "application/json"
    bodyTemplate: |
      {
        "parts": [{ "type": "text", "text": "{{MESSAGE}}" }]
      }
  responseFormat:
    type: "sse"                # 响应方式: sse | websocket | polling | direct
    eventTypes:                # 关注的 SSE event 类型
      - "message.part.updated"
    textPath: "properties.part.text"   # 从 event data 提取文本的 JSON Path
    errorPath: "error.message"         # 从 event data 提取错误的 JSON Path
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `protocol` | string | ✅ | `"rest-api"` |
| `baseUrl` | string | ✅ | Agent 服务基础 URL，支持模板变量 |
| `endpoints` | object | ✅ | API 端点配置 |
| `endpoints.session` | string | ❌ | 创建会话端点，不提供则不复用 session |
| `endpoints.message` | string | ✅ | 发送消息端点 |
| `endpoints.events` | string | ❌ | SSE 事件端点 |
| `messageFormat` | object | ✅ | 请求体格式 |
| `messageFormat.contentType` | string | ✅ | 如 `application/json` |
| `messageFormat.bodyTemplate` | string | ✅ | 消息模板，支持 `{{MESSAGE}}` 和 `{{SESSION_ID}}` |
| `responseFormat` | object | ✅ | 响应解析配置 |
| `responseFormat.type` | string | ✅ | `sse` / `websocket` / `polling` / `direct` |
| `responseFormat.eventTypes` | string[] | ❌ | SSE 事件类型过滤 |
| `responseFormat.textPath` | string | ❌ | 从 event data 提取文本的路径（支持简单嵌套，如 `a.b.c`） |
| `responseFormat.errorPath` | string | ❌ | 从 event data 提取错误的路径 |

#### CLI 协议（`type: generic-cli`）

```yaml
communication:
  protocol: "cli"
  executeCommand: "my-agent run --message {{MESSAGE}} --json"
  workingDir: "{{AGENT_DIR}}"
  timeoutSecs: 60
  responseFormat:
    type: "direct"
    textPath: "result.text"
    errorPath: "error.message"
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `protocol` | string | ✅ | `"cli"` |
| `executeCommand` | string | ✅ | CLI 命令模板，支持 `{{MESSAGE}}` |
| `workingDir` | string | ❌ | 执行命令的工作目录 |
| `timeoutSecs` | number | ❌ | 命令超时秒数，默认 `60` |
| `responseFormat` | object | ✅ | 响应解析配置 |

#### MCP 协议（`type: mcp`）

```yaml
communication:
  protocol: "mcp"
  transport: "stdio"           # stdio | http
  command: "my-agent"
  args: ["mcp"]
  tools:
    - name: "search_code"
      description: "Search code in repository"
```

MCP 协议遵循 [Model Context Protocol](https://modelcontextprotocol.io/) 标准，ClawDao 内置 `MCPAdapter` 处理连接和 tool-call 事件。

### `spec.providerSync` — Provider 配置同步（可选）

对于需要调用 LLM 的 Agent，可配置如何从 ClawDao 的全局 Provider 设置同步到 Agent 的配置文件。

```yaml
providerSync:
  configFile: "{{HOME}}/.config/my-agent/config.json"
  format: "json"
  mapping:
    providerName:
      source: "provider_id"
      map:
        openai: "openai"
        anthropic: "anthropic"
        gemini: "google"
        deepseek: "openai-compatible"
    apiKey:
      source: "provider_api_key"
      target: "apiKey"
    baseUrl:
      source: "provider_base_url"
      target: "baseURL"
    model:
      source: "provider_model"
      target: "model"
```

> 当前 OpenClaw 的 `openclawConfigManager` 即为此机制的具体实现。

---

## 完整示例：OpenCode（v2 化）

```yaml
apiVersion: v2
kind: Agent
metadata:
  name: opencode
  displayName: OpenCode
  description: "AI coding agent with multi-client support. Runs as a local server with OpenAPI-compatible REST API."
  version: "1.14.49"
  author: "OpenCode Team"
  icon: "https://opencode.ai/favicon.ico"
  tags: ["coding", "cli", "open-source"]
spec:
  type: "generic-rest"
  detect:
    commands:
      - ["opencode", "--version"]
    paths:
      - "/usr/local/bin/opencode"
      - "/opt/homebrew/bin/opencode"
  install:
    macos: "brew install opencode"
    linux: "curl -fsSL https://opencode.ai/install.sh | sh"
    windows: "winget install OpenCode"
  runtime:
    startCommand: "opencode serve --port {{PORT}} --cors {{CLAWDAO_ORIGIN}}"
    healthCheck:
      http: "http://localhost:{{PORT}}/health"
      interval: "5s"
      maxRetries: 10
  communication:
    protocol: "rest-api"
    baseUrl: "http://localhost:{{PORT}}"
    endpoints:
      session: "/session"
      message: "/session/{{SESSION_ID}}/message"
      events: "/event"
    messageFormat:
      contentType: "application/json"
      bodyTemplate: |
        {"parts": [{"type": "text", "text": "{{MESSAGE}}" }]}
    responseFormat:
      type: "sse"
      eventTypes:
        - "message.part.updated"
      textPath: "properties.part.text"
  providerSync:
    configFile: "{{HOME}}/.config/opencode/opencode.json"
    format: "json"
    mapping:
      providerName:
        source: "provider_id"
        map:
          openai: "openai"
          anthropic: "anthropic"
          gemini: "google"
          deepseek: "openai-compatible"
          qwen: "openai-compatible"
          moonshot: "openai-compatible"
      apiKey:
        source: "provider_api_key"
        target: "provider.options.apiKey"
      baseUrl:
        source: "provider_base_url"
        target: "provider.options.baseURL"
      model:
        source: "provider_model"
        target: "provider.models.default"
```

---

## 完整示例：OpenClaw（v2 化）

```yaml
apiVersion: v2
kind: Agent
metadata:
  name: openclaw
  displayName: OpenClaw
  description: "Autonomous AI agent platform with gateway, skills, and multi-channel support."
  version: "1.0.0"
  author: "OpenClaw Team"
  tags: ["automation", "agent", "open-source"]
spec:
  type: "generic-cli"
  detect:
    commands:
      - ["openclaw", "--version"]
    paths:
      - "/usr/local/bin/openclaw"
      - "/opt/homebrew/bin/openclaw"
    envVars:
      - "OPENCLAW_API_KEY"
  install:
    macos: "npm install -g openclaw"
    linux: "npm install -g openclaw"
    windows: "npm install -g openclaw"
  runtime:
    startCommand: "openclaw gateway run --port {{PORT}} --allow-unconfigured"
    stopCommand: "openclaw gateway stop"
    healthCheck:
      http: "http://localhost:{{PORT}}/api/status"
      interval: "5s"
  communication:
    protocol: "cli"
    executeCommand: "openclaw agent --agent main --message {{MESSAGE}} --json --local"
    timeoutSecs: 60
    responseFormat:
      type: "direct"
      textPath: "payloads.0.text"
  providerSync:
    configFile: "{{HOME}}/.openclaw/agents/main/agent/models.json"
    format: "json"
    mapping:
      apiKey:
        source: "provider_api_key"
        target: "apiKey"
      model:
        source: "provider_model"
        target: "model"
      baseUrl:
        source: "provider_base_url"
        target: "baseUrl"
```

---

## 上架流程

```
1. 开发者填写 Manifest YAML → 提交到 Registry 仓库或本地目录
2. ClawDao 启动时扫描 registry/agents/*.yml
3. AgentHub 展示新 Agent 卡片
4. 用户点击「安装」→ 执行 detect → install → start
5. Agent 自动注册到 Module Bus，参与多 Agent 协作
```

---

## 未来演进

| 阶段 | 目标 |
|------|------|
| **v2.1** | 实现 `GenericRestApiAdapter` 和 `GenericCliAdapter`，支持零代码接入 |
| **v2.2** | Rust bridge 支持 adapter 代理注册，前端不再需要独立 WebSocket |
| **v2.3** | 引入 Agent Registry 市场，支持从远程 URL 动态加载 Manifest |
| **v2.4** | 支持 Agent 沙箱化运行（容器化隔离） |
