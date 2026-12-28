# ClawDao Project Protocol（CPP）

## 概述

ClawDao Project Protocol（CPP）定义了 clawdao 主平台与外部 Project 之间的**通信契约**。它使 Project 能够被 clawdao 发现、配置、调用和监控，而无需与 clawdao 的代码深度耦合。

### 设计目标

| 目标 | 说明 |
|------|------|
| **松耦合** | Project 不 import clawdao 任何代码，通过协议文件声明能力 |
| **语言无关** | 无论 Node/Python/Rust，只要实现协议端点即可接入 |
| **双向通信** | clawdao 可调用 Project，Project 可推送事件回 clawdao |
| **统一抽象** | HTTP 服务和 CLI 工具用同一套 Action 模型 |
| **渐进采用** | 先有 manifest 声明，端点和事件可选逐步实现 |

### 核心概念

```
┌─────────────────────────────────────────┐
│                ClawDao                   │
│  ┌──────────┐  ┌──────────────┐        │
│  │ Config   │  │ Task Center  │        │
│  │ Store    │  │ (监控/调度)   │        │
│  └────┬─────┘  └──────┬───────┘        │
│       │               │                 │
│  ┌────▼───────────────▼────────┐        │
│  │     Project Protocol        │        │
│  │     Manager                 │        │
│  └────┬───────────────┬────────┘        │
│       │               │                 │
└───────┼───────────────┼─────────────────┘
        │               │
   ┌────▼────┐    ┌─────▼─────┐
   │ HTTP    │    │ CLI 工具  │
   │ 服务    │    │ (子进程)  │
   └─────────┘    └───────────┘
         可插拔 Project
```

---

## Project Manifest

每个 clawdao 生态的 Project 在根目录放置 `.clawdao/project.json`，扩展 `protocol` 区块：

```jsonc
{
  "schemaVersion": 1,
  "description": "视频制作工厂",
  "tags": ["视频", "AI", "TTS"],
  "kind": "node",
  "version": "1.0.0",

  // ========== 协议区块（新增） ==========
  "protocol": {
    "version": 1,

    // 能力列表 — 每个 action 代表 Project 能做的一件事
    "actions": {
      "generate-video": {
        "name": "生成视频",
        "description": "根据文案和素材自动生成短视频",
        "type": "task",                 // task（耗时）| query（即时）
        "configKeys": ["OPENAI_API_KEY", "DOUYIN_COOKIE"],
        "invoke": {
          // HTTP 模式
          "http": {
            "method": "POST",
            "path": "/api/v1/tasks",
            "body": { "type": "generate-video" }
          },
          // CLI 模式（二选一或同时存在）
          "cli": {
            "command": "node dist/cli.js generate"
          }
        }
      },
      "tts": {
        "name": "语音合成",
        "description": "文本转语音",
        "type": "task",
        "configKeys": ["OPENAI_API_KEY"],
        "invoke": {
          "http": {
            "method": "POST",
            "path": "/api/v1/tasks",
            "body": { "type": "tts" }
          }
        }
      },
      "describe-capabilities": {
        "name": "能力查询",
        "description": "获取 Project 的能力描述",
        "type": "query",
        "invoke": {
          "http": {
            "method": "GET",
            "path": "/api/v1/capabilities"
          }
        }
      }
    },

    // 配置需求声明
    "configKeys": [
      "OPENAI_API_KEY",
      "DOUYIN_COOKIE",
      "CLAWDAO_MODEL_ENDPOINT"
    ],

    // HTTP 服务生命周期（仅 HTTP 模式需要）
    "lifecycle": {
      "start": "npm run start",
      "stop": "npm run stop",
      "healthEndpoint": "/api/health",
      "healthIntervalMs": 30000
    }
  }
}
```

### 字段说明

| 字段 | 类型 | 说明 |
|------|------|------|
| `protocol.version` | number | 协议版本号，当前为 1 |
| `protocol.actions` | object | 能力列表，key 为 action id |
| `actions.*.type` | `"task" \| "query"` | task=耗时任务有进度回传；query=即时响应 |
| `actions.*.invoke.http` | object | HTTP 调用方式（method + path + body 模板） |
| `actions.*.invoke.cli` | object | CLI 调用方式（command + args 模板） |
| `actions.*.configKeys` | string[] | 该 action 需要的配置项列表 |
| `protocol.configKeys` | string[] | Project 整体需要的全部配置项 |
| `protocol.lifecycle` | object | HTTP 服务的启停和健康检查配置 |

---

## 协议端点

HTTP 模式的 Project 需要实现以下端点。CLI 模式通过子进程 stdout 输出 JSON 来实现同样功能。

### 标准端点

#### GET /api/health

```json
{
  "status": "ok",
  "version": "1.0.0",
  "uptime": 3600
}
```

#### GET /api/v1/capabilities

返回该 Project 声明的所有 actions（与 manifest 一致），供 clawdao 动态发现。

#### GET /api/v1/config

返回 Project 当前生效的配置（只读快照）。CLI 模式不需要此端点，配置通过环境变量注入。

#### PUT /api/v1/config

clawdao 向 Project 推送配置变更：

```json
{
  "OPENAI_API_KEY": "sk-xxx",
  "DOUYIN_COOKIE": "xxx"
}
```

#### POST /api/v1/tasks

提交一个任务：

```json
{
  "type": "generate-video",
  "params": { "prompt": "...", "duration": 30 },
  "id": "task-uuid"
}
```

返回：

```json
{
  "taskId": "task-uuid",
  "status": "running"
}
```

#### GET /api/v1/tasks

获取任务列表和状态。支持 `?type=generate-video` 过滤。

```json
{
  "tasks": [
    {
      "id": "task-uuid",
      "type": "generate-video",
      "status": "running",
      "progress": 0.45,
      "message": "正在渲染第 3/10 段",
      "createdAt": "...",
      "updatedAt": "..."
    }
  ]
}
```

#### POST /api/v1/events

Project 向 clawdao 推送事件（可选替代轮询）：

```json
{
  "type": "task.progress",
  "taskId": "task-uuid",
  "data": { "progress": 0.75, "message": "合成语音中..." }
}
```

---

## CLI 工具适配

CLI 工具是更常见的 Project 形态。协议适配规则：

### 调用方式

clawdao 通过子进程执行 CLI 命令，注入配置为环境变量：

```bash
OPENAI_API_KEY=sk-xxx DOUYIN_COOKIE=xxx node dist/cli.js generate --prompt "..."
```

### 输出规范

CLI 工具通过 **stdout 逐行 JSON** 输出进度和结果：

```jsonl
{"event": "progress", "progress": 0.1, "message": "开始生成..."}
{"event": "progress", "progress": 0.5, "message": "处理中..."}
{"event": "complete", "result": { "url": "/output/video.mp4" }}
```

每行是一个独立的 JSON 对象，包含 `event` 字段标识类型。

### 错误处理

- stderr 输出 = 日志，clawdao 捕获但不中断
- 非零退出码 = 任务失败
- stderr 无内容 + 非零退出码 = 任务失败，原因未知

---

## 配置共享机制

### 配置流

```
clawdao Config Store
    │
    ├── 启动时 → 注入环境变量到 Project 进程
    │
    ├── 运行时 → PUT /api/v1/config（HTTP 模式）
    │
    └── 变更时 → 事件推送（可选）
```

### clawdao 配置来源

clawdao 的 Settings 面板管理以下配置类别，全量共享给 Project：

| 类别 | 示例 | 注入方式 |
|------|------|---------|
| 平台 API Key | `OPENAI_API_KEY` | 环境变量 |
| 模型端点 | `CLAWDAO_MODEL_ENDPOINT` | 环境变量 |
| 发布平台凭证 | `DOUYIN_COOKIE` | 环境变量 |
| 代理设置 | `HTTP_PROXY` | 环境变量 |
| 存储路径 | `CLAWDAO_DATA_DIR` | 环境变量 |

Project 通过 `configKeys` 声明所需配置，clawdao 仅注入被声明的 key。

---

## 任务监控

### HTTP 模式

clawdao 通过 `GET /api/v1/tasks` 轮询获取任务进度，或通过 `POST /api/v1/events` 接收主动推送。

### CLI 模式

clawdao 启动子进程后，逐行解析 stdout 中的 JSON 事件，转化为 Task Center 可展示的进度条。

### Task Center 集成

Task Center 增加"Project 任务"来源标记，可以按 Project 过滤、排序。不需要为每个 Project 单独实现 UI。

---

## 第三方 Project 接入

### 方式 A：自带 manifest（推荐）

Project 自身包含 `.clawdao/project.json`，clawdao 的 backfill 自动发现。

对于从 Registry 安装的 Project，manifest 在生成时就已包含完整协议声明。

### 方式 B：clawdao 生成/scaffold

clawdao 的 `ProjectCreateModal` 在创建项目时自动写入 `.clawdao/project.json`。

### 方式 C：用户手动配置

对第三方工具（无 manifest），用户可在 Project Settings 中手动声明协议端点。

---

## 版本演进

| 阶段 | 协议版本 | 功能 |
|------|---------|------|
| v1 | 1 | 基础：manifest 声明 + 配置注入 + 任务提交/轮询 |
| v2 | 1.x | 事件推送 + WebSocket 实时进度 |
| v3 | 2 | 分布式总线 + 多 Project 编排 |
