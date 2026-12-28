---
title: "ClawDao 嵌入式服务集成指南"
type: extension
status: drafting (v1.0.9 阶段 B)
date: 2026-06-24
last_updated: 2026-06-24
phase: v1.0.9
parent: docs/plans/v1/03-doc-baseline.md
related: docs/guides/embedded-services-overview.md
---

# ClawDao 嵌入式服务集成指南

> **目标读者**：希望把外部服务（OCR、缓存、HTTP API 等）打包进 ClawDao 桌面端的开发者。
> **前置**：了解 Tauri + 基本的 Rust 进程管理。

---

## 1. 概述

**嵌入式服务（embedded service）** 是 ClawDao 桌面端 bundle 的外部子进程，启动时随 Tauri app 一起拉起，提供 HTTP / WebSocket 接口供 renderer 调用。

**当前实例**：`agent-server`（Bun + Pi Agent runtime，端口 18790）

- 提供 CEO / Employee 会话、MCP 工具、记忆 cron、脚本端点
- 取代了旧版 `pi-gateway` 和 `openclaw-runtime` 两个独立服务（v2.16 plan 006 落地）

**典型用例**：

- 内部 LLM 网关（自托管 vLLM）
- 视频 / 图像处理 worker（OCR / Stable Diffusion）
- 本地缓存层（Redis 替代）
- 自定义 MCP 服务

---

## 2. 添加一个新嵌入式服务

### 2.1 创建目录结构

```
apps/desktop/src-tauri/resources/embedded/<service-name>/
├── manifest.json       # 服务清单（必需）
├── package.json        # Node/Bun 项目（如果是 Node 服务）
├── src/                # 源代码
│   └── launcher.ts
├── bin/                # 平台特定二进制
│   ├── bun            # macOS / Linux
│   └── bun.exe        # Windows
└── README.md           # 服务说明
```

### 2.2 写 manifest.json

```json
{
  "name": "vision-worker",
  "version": "1.0.0",
  "description": "OCR + 视觉理解 worker",
  "runtime": "bun",
  "entry": "src/launcher.ts",
  "platforms": {
    "darwin":  { "bin": "bin/bun" },
    "linux":   { "bin": "bin/bun" },
    "win32":   { "bin": "bin/bun.exe" }
  },
  "env": {
    "PORT": "18800",
    "HOSTNAME": "127.0.0.1",
    "OCR_API_KEY": "${env.OCR_API_KEY}"
  },
  "healthcheck": {
    "method": "GET",
    "path": "/api/health",
    "timeoutMs": 5000
  },
  "ports": {
    "default": 18800
  }
}
```

**字段说明**：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `name` | string | ✅ | 服务名（小写连字符） |
| `version` | string | ✅ | semver |
| `description` | string | ❌ | 一句话描述 |
| `runtime` | string | ✅ | `bun` / `node` / `python` |
| `entry` | string | ✅ | 入口脚本相对路径 |
| `platforms.<os>.bin` | string | ✅ | 平台特定二进制相对路径 |
| `env` | object | ❌ | 启动时注入的环境变量（支持 `${HOME}` 和 `${env.X}` 模板） |
| `healthcheck` | object | ✅ | 健康检查配置（method / path / timeoutMs） |
| `ports.default` | number | ✅ | 默认监听端口 |

### 2.3 注册到 Tauri

在 `apps/desktop/src-tauri/tauri.conf.json` 的 `bundle.resources` 添加：

```json
{
  "bundle": {
    "resources": {
      "../resources/embedded/agent-server": "resources/embedded/agent-server",
      "../resources/embedded/vision-worker": "resources/embedded/vision-worker"
    }
  }
}
```

### 2.4 添加启动逻辑

在 `apps/desktop/src-tauri/src/services/embedded.rs` 中（如果新服务类别），或在调用方直接 `AgentServerService::start()`。

Tauri command 示例（`commands/services.rs`）：

```rust
#[tauri::command]
pub async fn start_embedded_service(
    state: tauri::State<'_, EmbeddedServiceManager>,
    name: String,
) -> Result<ServiceStatus, String> {
    state.start(&name).await.map_err(|e| e.to_string())
}
```

### 2.5 前端调用

```typescript
import { invoke } from '@tauri-apps/api/core'

const status = await invoke<ServiceStatus>('start_embedded_service', {
  name: 'vision-worker',
})

// 服务起来了，调它的 API
const result = await fetch('http://127.0.0.1:18800/api/ocr', {
  method: 'POST',
  body: imageBlob,
})
```

---

## 3. 通过 Skill 自动添加

用 `clawdao-add-third-party-service` skill（v2.16 plan 005）：

```bash
# 提示：clawdao 添加新服务 https://my-service.example.com
# 系统会：
# 1. 探测 /health 和 /openapi.json
# 2. 验证 manifest schema
# 3. 写 services/<name>.json 到 ~/.clawdao/services/
# 4. 下次启动 ClawDao 时自动加载
```

**两种模式**：

- **Mode A**（config-file）：用户本地丢 JSON → 离线可重现
- **Mode B**（URL）：用户给 URL + bearer token → 远程探测

详见：`docs/extension/embedded-services.md §3.5`

---

## 4. 案例

### 4.1 agent-server（当前实例）

`packages/clawdao/`

- 入口：`src/launcher.ts`（Hono + Pi Agent runtime）
- 端口：18790
- 启动时间：~2 秒
- 健康检查：`GET /api/health`

### 4.2 vision-worker（示例）

假设的 OCR 服务：

- 入口：`src/launcher.ts`（Hono + EasyOCR）
- 端口：18800
- 启动时间：~3 秒
- 健康检查：`GET /api/health`

### 4.3 llm-cache（示例）

缓存层：

- 入口：`src/cache-server.ts`（Hono + LRU）
- 端口：18810
- 启动时间：~1 秒
- 健康检查：`GET /health`

---

## 5. 调试

### 5.1 日志位置

嵌入式服务日志在 `~/.clawdao/logs/embedded/<name>.log`。

```bash
tail -f ~/.clawdao/logs/embedded/agent-server.log
```

### 5.2 健康检查失败

```bash
# 手动启动服务
~/.clawdao/bin/bun ~/.clawdao/embedded/agent-server/src/launcher.ts

# 单独测试 health
curl http://127.0.0.1:18790/api/health
```

### 5.3 端口冲突

修改 `manifest.json` 的 `ports.default`，或用 Tauri command 动态分配：

```rust
let port = state.port_allocator.allocate().await?;
```

### 5.4 跨平台二进制

每个平台需提供对应二进制（`bin/bun` for macOS/Linux，`bin/bun.exe` for Windows）。可放 Open Source License（如 Bun 的 MIT）。

---

## 6. 资源

- 当前实例：`packages/clawdao/`
- 启动器源码：`apps/desktop/src-tauri/src/services/embedded.rs`
- Service loader：`apps/desktop/src-tauri/src/services/service_loader.rs`
- Tauri commands：`apps/desktop/src-tauri/src/commands/services.rs`
- 嵌入式服务总览：`docs/guides/embedded-services-overview.md`

---

> **v1.0.9 阶段 B 产出。** 与 `docs/extension/{agent-sdk,skills,provider-integration}.md` 共同构成扩展文档。
