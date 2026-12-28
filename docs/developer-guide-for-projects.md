# ClawDao 应用开发指南

> 本文档面向**应用开发者**，说明如何创建一个可以被 ClawDao 识别、配置、调用和监控的可插拔应用。

---

## 1. 什么是 ClawDao 应用（Project）

ClawDao 中的应用（Project）是一个**独立的本地项目**，可以是：

- **HTTP 服务**：运行在某个端口上，提供 REST API（如 `clawdao-video-factory`）
- **CLI 工具**：通过命令行执行，输出 JSON 结果（如数据抓取工具、模型推理脚本）

ClawDao 通过 **Project Protocol** 与它们通信，无需代码耦合。

### 生态定位

```
用户 → ClawDao（主平台）
          ├── 管理 Project 声明周期
          ├── 统一配置管理（API Key、模型端点...）
          ├── Task Center 跨项目监控
          └── 定时任务调度
                   │
     ┌─────────────┼─────────────┐
     │              │              │
  Project A     Project B     Project C ...
  视频工厂       数据分析       语音克隆
  (HTTP 服务)    (CLI 工具)     (CLI 工具)
```

---

## 2. 快速开始

### 使用模板创建

1. 在 ClawDao → 我的应用 → 创建应用
2. 选择模板（Node / Python / ...）
3. 填写名称和路径
4. ClawDao 自动生成项目结构和 `.clawdao/project.json`

### 手动创建

```bash
mkdir my-project
cd my-project
# 创建 ClawDao 协议声明
mkdir .clawdao
touch .clawdao/project.json
```

---

## 3. Project Manifest（`.clawdao/project.json`）

每个 ClawDao 应用必须在根目录包含 `.clawdao/project.json`，其 `protocol` 区块声明了该应用的能力和通信方式。

### 完整示例

```json
{
  "schemaVersion": 1,
  "name": "my-project",
  "description": "我的 ClawDao 应用",
  "tags": ["AI", "工具"],
  "kind": "node",
  "version": "1.0.0",
  "protocol": {
    "version": 1,
    "actions": {
      "process-data": {
        "name": "数据处理",
        "description": "对输入数据进行处理并返回结果",
        "type": "task",
        "configKeys": ["OPENAI_API_KEY"],
        "invoke": {
          "http": {
            "method": "POST",
            "path": "/api/v1/tasks",
            "body": { "type": "process-data" }
          },
          "cli": {
            "command": "node dist/cli.js process"
          }
        }
      }
    },
    "configKeys": ["OPENAI_API_KEY"],
    "lifecycle": {
      "start": "npm run start",
      "stop": "npm run stop",
      "healthEndpoint": "/api/health"
    }
  }
}
```

### 字段详解

| 字段 | 说明 |
|------|------|
| `protocol.version` | 协议版本，当前为 1 |
| `protocol.actions` | 能力列表，key 为 action id |
| `actions.*.type` | `task`（耗时任务）或 `query`（即时响应） |
| `actions.*.invoke.http` | HTTP 调用方式（HTTP 服务模式） |
| `actions.*.invoke.cli` | CLI 调用方式（CLI 工具模式） |
| `protocol.configKeys` | 应用所需的所有配置项（环境变量名） |
| `protocol.lifecycle` | HTTP 服务生命周期配置 |

---



### Manifest 解析优先级

> **应用项目元信息（名称、描述、README 等）按以下优先级自动发现，无需手动配置。**

| 优先级 | 文件 | 用途 |
|--------|------|------|
| 1（最高） | manifest.json（应用根目录） | 兼容旧版 ClawDao Project 格式 |
| 2 | .clawdao/project.json | **标准格式**（推荐），含 Protocol 声明 |
| 3 | package.json | Node.js 项目的兜底，提供 name / description |

ClawDao 的应用管理面板会自动按此顺序扫描，找到第一个有效文件即停止。三个文件共享的字段：

| 字段 | 来源 |
|------|------|
| name | 任一清单文件的 name 字段 |
| description | 任一清单文件的 description / intro 字段 |
| icon | 仅 manifest.json 支持 |
| readme | 任一清单文件；若均无则直接读取项目根目录的 README.md |

**建议新项目只使用 .clawdao/project.json**，它是最完整、文档最完善的标准格式。

## 4. 协议端点实现

### 4.1 HTTP 服务模式

您的 HTTP 服务需要实现以下端点：

#### `GET /api/health`

返回服务健康状态：

```json
{
  "status": "ok",
  "version": "1.0.0",
  "port": 3000,
  "uptime": 3600,
  "capabilities": 3,
  "runningTasks": 0
}
```

#### `GET /api/v1/capabilities`

返回应用的能力列表（通常直接读取 manifest 返回）：

```json
{
  "actions": { "...": "..." },
  "version": "1.0.0"
}
```

#### `GET /api/v1/config`

返回当前环境配置（仅 manifest 中声明的 `configKeys`）：

```json
{
  "OPENAI_API_KEY": "sk-xxx",
  "JSON_MODEL": "gpt-4o"
}
```

#### `PUT /api/v1/config`

接收 ClawDao 推送的配置变更：

```json
// Request body:
{ "OPENAI_API_KEY": "sk-new-key" }

// Response:
{ "ok": true }
```

#### `POST /api/v1/tasks`

提交一个任务：

```json
// Request:
{
  "type": "process-data",
  "params": { "input": "..." }
}

// Response (202):
{ "taskId": "xxx", "status": "running" }
```

#### `GET /api/v1/tasks`

查询任务列表（支持 `?type=` 和 `?status=` 过滤）：

```json
{
  "tasks": [
    {
      "id": "xxx",
      "type": "process-data",
      "status": "running",
      "progress": 0.45,
      "message": "处理中...",
      "createdAt": "...",
      "updatedAt": "..."
    }
  ]
}
```

### 4.2 CLI 工具模式

CLI 工具通过子进程执行，ClawDao 注入配置为环境变量：

```bash
OPENAI_API_KEY=sk-xxx node dist/cli.js process --input "..."
```

#### 输出规范

通过 **stdout 逐行 JSON** 输出进度和结果（每行一个事件）：

```jsonl
{"event": "progress", "progress": 0.1, "message": "开始..."}
{"event": "progress", "progress": 0.5, "message": "处理中..."}
{"event": "complete", "result": { "output": "/path/to/output" }}
```

| Event | 说明 |
|-------|------|
| `progress` | 进度更新，带 `progress`（0-1）和 `message` |
| `complete` | 任务完成，带 `result` |
| `error` | 任务失败，带 `message` |

- 非零退出码 = 任务失败
- stderr 输出 = 日志，ClawDao 捕获但不中断

---

## 5. 配置共享

### 5.1 声明需要哪些配置

在 `configKeys` 中列出应用需要的全部环境变量：

```json
{
  "protocol": {
    "configKeys": [
      "OPENAI_API_KEY",
      "DOUYIN_COOKIE",
      "CLAWDAO_MODEL_ENDPOINT"
    ]
  }
}
```

### 5.2 获取配置的方式

| 方式 | 适用场景 |
|------|---------|
| **环境变量注入** | 启动时注入（CLI 和 HTTP 模式都支持） |
| **`GET /api/v1/config`** | HTTP 模式运行时动态读取 |
| **`PUT /api/v1/config`** | 接收 ClawDao 主动推送的配置变更 |

### 5.3 可以从 ClawDao 共享的配置

| 配置项 | 说明 | 来源 |
|--------|------|------|
| `OPENAI_API_KEY` | OpenAI API 密钥 | ClawDao Settings |
| `ANTHROPIC_API_KEY` | Anthropic API 密钥 | ClawDao Settings |
| `CLAWDAO_MODEL_ENDPOINT` | 本地模型服务端点 | ClawDao Settings |
| `DOUYIN_COOKIE` | 抖音 cookie | ClawDao Settings·发布账号 |
| `HTTP_PROXY` | HTTP 代理 | ClawDao Settings |
| `CLAWDAO_DATA_DIR` | ClawDao 数据目录 | 自动注入 |

---

## 6. 任务监控

应用的任务在 ClawDao 的 **Task Center** 中统一展示：

### HTTP 服务模式

| 方式 | 说明 |
|------|------|
| **轮询** | ClawDao 每隔几秒调用 `GET /api/v1/tasks` 获取进度 |
| **主动推送** | 可选实现 `POST /api/v1/events` 接收进度推送 |

### CLI 工具模式

ClawDao 启动子进程后，逐行解析 stdout 中的 JSON 事件，在 Task Center 中生成进度条。

---

## 7. 生命周期管理

### HTTP 服务模式

ClawDao 通过 `protocol.lifecycle` 管理服务启停：

```json
{
  "lifecycle": {
    "start": "npm run start",
    "stop": "npm run stop",
    "healthEndpoint": "/api/health",
    "healthIntervalMs": 30000
  }
}
```

- `start`：启动命令
- `stop`：停止命令
- `healthEndpoint`：健康检查端点
- `healthIntervalMs`：健康检查间隔（毫秒）

### CLI 工具模式

CLI 工具无需生命周期管理——每次调用独立执行。

---

## 8. 第三方应用接入

### 方式 A：自带 Manifest（推荐）

项目自身包含 `.clawdao/project.json`，ClawDao 自动识别协议和能力。

### 方式 B：Scaffold 生成

使用 ClawDao 的创建应用流程，自动生成包含 protocol 声明的项目骨架。

### 方式 C：手动配置（第三方工具）

在 ClawDao → 应用设置中，手动填入协议端点地址。

---

## 9. 发布到应用市场

应用开发完成后，可以发布到 ClawDao Registry：

1. 确保 `.clawdao/project.json` 完整
2. 推送代码到 Git 仓库
3. 在 ClawDao Registry 提交应用信息（名称、描述、Git URL）
4. 其他用户可从「发现」页面搜索和安装

---

## 10. 最佳实践

### 配置管理

- 在 `configKeys` 中声明**最小必要**的配置项
- 为每个配置项提供合理的默认值
- 敏感信息（API Key、Token）通过环境变量传入，不要硬编码

### 任务设计

- `type: "query"` 适用于即时操作（< 5 秒完成）
- `type: "task"` 适用于耗时操作（需显示进度）
- 任务完成后保留记录至少 5 分钟，供 ClawDao 查询

### 错误处理

- HTTP 端点返回标准的 4xx/5xx 状态码
- CLI 工具使用非零退出码表示失败
- 错误信息包含可读的文字说明
