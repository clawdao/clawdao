# ClawDao Pi Gateway HTTP API

> ⚠️ **2026-09-16 路径迁移修正**：本服务原为独立工程 `apps/desktop/scripts/pi-gateway/src/`，
> 现已并入 embedded sidecar `agent-server`。`pi-gateway.ts` 整体重写为
> [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts)。
> **原文档里的 `#L###` 行锚点全部失效**（重写后行号对不上，实测 `/api/health` 由 `:79` 移到 `:294`），
> 已统一**去掉锚点** —— 只保证文件路径正确，不再声称具体行号。
> 端点清单本身（路径 / 方法 / 鉴权）经抽查与 `launcher.ts` 一致，仍然可信。

> **源码位置：** [`packages/clawdao/src/server/`](../../packages/clawdao/src/server/)
> **版本：** 0.1.0 · **OpenAPI：** 3.0.3
> **端口：** **生产 `5291`**（环境变量：`PORT`）· **开发 `5292`**（`tauri dev` / `vite dev`）
>   —— ⭐ 2026-10-23 起 dev 与 prod **端口分离**：两侧共用 5291 时，`tauri dev`
>   启动会走「端口被占 ⇒ 清掉占用者」，把**本机正在跑的生产实例**一起杀掉
>   （生产实例也是「自家进程」⇒ 归属判定放行）。唯一数据源 =
>   [`packages/clawdao/manifest.json`](../../packages/clawdao/manifest.json) 的 `ports` 块。
>   详见 fix-19。
> **认证：** 从环境变量 `PI_GATEWAY_TOKEN` 读取 Bearer 令牌；未设置时，服务器以 **开发模式（开放访问）** 运行

Pi Gateway 是一个基于 Bun 运行时的 HTTP 服务器，封装了进程内的 Pi SDK。它服务于桌面端 Tauri 外壳、独立的浏览器客户端，以及用于处理原生专属命令的 Tauri 侧代理。跨进程事件通过 SSE 通道（`/api/sse/:topic`）流转，底层由进程内的 pub/sub（`ws-bus.ts`）支撑。

---

## 1. OpenAPI 规范

```yaml
openapi: 3.0.3
info:
  title: ClawDao Pi Gateway
  version: 0.1.0
  description: |
    封装进程内 Pi 运行时的 Bun 侧进程（sidecar）。所有已认证路由都需要
    `Authorization: Bearer <PI_GATEWAY_TOKEN>`。仅有的未认证路由是
    `/api/health` 和 SSE 流 `/api/sse/:topic`。
servers:
  - url: http://127.0.0.1:5291
    description: 默认本地绑定
  - url: http://127.0.0.1:5292
    description: 开发形态（tauri dev / vite dev）—— 与生产端口分离，避免 dev 杀掉生产实例
tags:
  - name: System
    description: 健康检查、会话
  - name: Pi Runtime
    description: CEO 和 Employee 会话提示、LLM 调用、Provider 列表
  - name: Scripts
    description: 服务端脚本执行（Pi-AI 编程模型）
  - name: Memory Cron
    description: 内部记忆系统定时任务
  - name: Cron
    description: 用户级调度任务
  - name: Auth
    description: Provider 凭据的增删改查
  - name: Bus
    description: SSE 事件流 + 进程内总线
  - name: Tauri Proxy
    description: 转发 Tauri 命令（含 web 模式回退）
security:
  - bearerAuth: []
paths:

  # ── 系统 ────────────────────────────────────────────────────────
  /api/health:
    get:
      tags: [System]
      summary: 健康检查
      security: []
      responses:
        "200":
          description: 网关在线
          content:
            application/json:
              schema: { $ref: "#/components/schemas/HealthResponse" }
  /api/sessions:
    get:
      tags: [System]
      summary: 列出所有活跃的 Pi 会话（CEO + Employees）
      responses:
        "200":
          description: 会话列表
          content:
            application/json:
              schema: { $ref: "#/components/schemas/SessionListResponse" }

  # ── Pi 运行时 ────────────────────────────────────────────────────
  /api/ceo/prompt:
    post:
      tags: [Pi Runtime]
      summary: 向 CEO 会话发送提示
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/CeoPromptRequest" }
      responses:
        "200":
          description: 成功——返回回复文本和事件
          content:
            application/json:
              schema: { $ref: "#/components/schemas/CeoPromptResponse" }
        "400": { $ref: "#/components/responses/BadRequest" }
        "500": { $ref: "#/components/responses/ServerError" }
  /api/employee/{id}/prompt:
    post:
      tags: [Pi Runtime]
      summary: 向 Employee 会话发送提示
      parameters:
        - in: path
          name: id
          required: true
          schema: { type: string }
          description: Employee ID
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/EmployeePromptRequest" }
      responses:
        "200":
          description: 成功——返回回复文本
          content:
            application/json:
              schema: { $ref: "#/components/schemas/EmployeePromptResponse" }
        "400": { $ref: "#/components/responses/BadRequest" }
        "500": { $ref: "#/components/responses/ServerError" }
  /api/llm/chat:
    post:
      tags: [Pi Runtime]
      summary: 通过 pi-ai 直接调用 LLM（Provider 无关）
      description: |
        走 pi-ai 的 `getModel + getApiProvider.streamSimple` 路径。
        凭据解析顺序：(1) 请求体 `apiKey` → (2) `~/.clawdao/auth.json` →
        (3) 通过 pi-ai 的 `getEnvApiKey` 读环境变量 → (4) 本地 OpenAI 兼容
        服务（ollama/lmstudio/vllm）完全跳过认证。如果本地服务器拒绝
        未定义 key 的请求，可传 `apiKey: "local-placeholder"`。
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/LlmChatRequest" }
      responses:
        "200":
          description: 成功——返回文本和用量
          content:
            application/json:
              schema: { $ref: "#/components/schemas/LlmChatResponse" }
        "400": { $ref: "#/components/responses/BadRequest" }
        "500": { $ref: "#/components/responses/ServerError" }
  /api/llm/providers:
    get:
      tags: [Pi Runtime]
      summary: 列出 pi-ai 已知的全部 Provider + 本地 OpenAI 默认项
      description: 取代了渲染端 ModelTab 中手工维护的 `BUILTIN_MODEL_TEMPLATES` 表。
      responses:
        "200":
          description: Provider 列表
          content:
            application/json:
              schema:
                type: object
                properties:
                  providers:
                    type: array
                    items: { type: string }
                    example: ["anthropic", "openai", "deepseek", "ollama"]

  # ── 脚本（Pi-AI 编程模型） ───────────────────────────────────
  /api/scripts/run:
    post:
      tags: [Scripts]
      summary: 按名称调用已注册的脚本
      description: |
        脚本位于 `packages/clawdao/src/server/scripts/<name>.mjs`，
        必须导出 `async function main(input)`。首次调用时懒加载；之后在
        网关生命周期内缓存。默认超时：30 秒。
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/ScriptRunRequest" }
      responses:
        "200":
          description: 结果信封
          content:
            application/json:
              schema: { $ref: "#/components/schemas/ScriptRunResult" }
        "400": { $ref: "#/components/responses/BadRequest" }
        "500": { $ref: "#/components/responses/ServerError" }
  /api/scripts/list:
    get:
      tags: [Scripts]
      summary: 当前已注册的脚本名称列表
      responses:
        "200":
          description: 脚本名
          content:
            application/json:
              schema:
                type: object
                properties:
                  scripts:
                    type: array
                    items: { type: string }
                    example: ["memory-extract", "daily-consolidate"]

  # ── 记忆定时任务（内部） ───────────────────────────────────────
  /api/memory/cron/list:
    get:
      tags: [Memory Cron]
      summary: 列出内部记忆系统定时任务 + 下次执行时间
      description: |
        启动时由 `startMemoryCron()` 注册三个任务：
        `daily-consolidate`（03:00）、`evict-expired`（04:00）、
        `session-extract-sweep`（每 30 分钟）。属于内部任务，不要
        暴露到用户级调度任务 UI。
      responses:
        "200":
          description: 定时任务列表
          content:
            application/json:
              schema: { $ref: "#/components/schemas/MemoryCronListResponse" }
  /api/memory/cron/run:
    post:
      tags: [Memory Cron]
      summary: 立即按名称触发某个记忆定时任务（调试辅助）
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [name]
              properties:
                name:
                  type: string
                  enum: [daily-consolidate, evict-expired, session-extract-sweep]
      responses:
        "200":
          description: 结果信封
          content:
            application/json:
              schema:
                type: object
                properties:
                  success: { type: boolean }
                  error: { type: string }

  # ── 定时任务（用户级） ───────────────────────────
  /api/cron/register:
    post:
      tags: [Cron]
      summary: 注册一个用户级调度任务
      description: |
        前端在将任务写入 Rust 数据库之后调用此接口。网关在内存中持有
        调度表，并通过 ws-bus（`cron:task:due` 主题）和
        `/api/cron/pending` 短轮询队列发出到期事件。
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/CronRegistration" }
      responses:
        "200":
          description: 已注册
          content:
            application/json:
              schema:
                type: object
                properties:
                  success: { type: boolean }
                  nextRunAt: { type: string, format: date-time, nullable: true }
  /api/cron/unregister/{id}:
    post:
      tags: [Cron]
      summary: 注销一个定时任务
      parameters:
        - in: path
          name: id
          required: true
          schema: { type: string }
      responses:
        "200":
          description: 已删除
          content:
            application/json:
              schema:
                type: object
                properties:
                  success: { type: boolean }
                  existed: { type: boolean }
  /api/cron/update:
    post:
      tags: [Cron]
      summary: 更新已存在的定时任务（先注销再重新注册）
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/CronRegistration" }
      responses:
        "200":
          description: 已更新
          content:
            application/json:
              schema:
                type: object
                properties:
                  success: { type: boolean }
                  nextRunAt: { type: string, format: date-time, nullable: true }
  /api/cron/status:
    get:
      tags: [Cron]
      summary: 列出全部已注册的定时任务及下次执行时间 + isDue 标志
      responses:
        "200":
          description: 任务列表
          content:
            application/json:
              schema:
                type: object
                properties:
                  jobs:
                    type: array
                    items: { $ref: "#/components/schemas/CronJobWithStatus" }
                  total: { type: integer }
  /api/cron/get/{id}:
    get:
      tags: [Cron]
      summary: 按 id 获取单个定时任务
      parameters:
        - in: path
          name: id
          required: true
          schema: { type: string }
      responses:
        "200":
          description: 找到任务
          content:
            application/json:
              schema: { $ref: "#/components/schemas/CronJobWithStatus" }
        "404":
          description: 任务未找到
          content:
            application/json:
              schema: { $ref: "#/components/schemas/ErrorResponse" }
  /api/cron/pending:
    get:
      tags: [Cron]
      summary: 拉取已到期事件队列（Tauri 桌面端每 250 ms 短轮询一次）
      description: |
        返回并清空队列。环形缓冲上限 200 条。前端在 Rust 的
        `task:scheduled:due` 通道去重之外，再用 `taskId` 二次去重。
      security: []
      responses:
        "200":
          description: 已拉取的事件
          content:
            application/json:
              schema:
                type: object
                properties:
                  events:
                    type: array
                    items: { $ref: "#/components/schemas/PendingDueEvent" }
                  nextSince: { type: string }

  # ── 认证 ─────────────────────────────────────────────────────────
  /api/auth/reload:
    post:
      tags: [Auth]
      summary: 从磁盘重新读取 `~/.clawdao/auth.json`
      description: |
        渲染端在 `setApiKey` 之后立即调用此接口，使侧进程内存中的
        `AuthStorage` 拿到新 key 而无需重启 Bun（`AuthStorage` 只在
        构造时加载一次）。
      responses:
        "200":
          description: 已重新加载
          content:
            application/json:
              schema: { $ref: "#/components/schemas/SuccessResponse" }
  /api/auth/set:
    post:
      tags: [Auth]
      summary: 将某个 Provider 的 apiKey 写入 `auth.json`
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [provider, apiKey]
              properties:
                provider: { type: string, example: openai }
                apiKey: { type: string }
      responses:
        "200":
          description: 已保存
          content:
            application/json:
              schema: { $ref: "#/components/schemas/SuccessResponse" }
  /api/auth/list:
    get:
      tags: [Auth]
      summary: 列出全部带有凭据的 Provider（不含 key 内容）
      responses:
        "200":
          description: Provider 列表
          content:
            application/json:
              schema:
                type: object
                properties:
                  providers:
                    type: array
                    items:
                      type: object
                      properties:
                        provider: { type: string }
                        hasKey: { type: boolean }
  /api/auth/get/{provider}:
    get:
      tags: [Auth]
      summary: 获取指定 Provider 的 apiKey
      parameters:
        - in: path
          name: provider
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Provider + key（或 null）
          content:
            application/json:
              schema:
                type: object
                properties:
                  provider: { type: string }
                  apiKey: { type: string, nullable: true }
  /api/auth/delete/{provider}:
    post:
      tags: [Auth]
      summary: 删除指定 Provider 的凭据（幂等）
      parameters:
        - in: path
          name: provider
          required: true
          schema: { type: string }
      responses:
        "200":
          description: 已删除
          content:
            application/json:
              schema: { $ref: "#/components/schemas/SuccessResponse" }

  # ── 总线（SSE） ────────────────────────────────────────────────────
  /api/sse/{topic}:
    get:
      tags: [Bus]
      summary: 某会话/总线主题的 Server-Sent Events 流
      description: |
        无需认证——`EventSource` 无法发送自定义 `Authorization` 请求头。
        该端点仅限本地访问，且为只读（仅转发 `ws-bus` 的事件）；所有
        写操作都通过已认证的 POST 端点驱动。

        订阅某个主题（例如 `clawdao:ceo`、`clawdao:employee:<id>`、
        `clawdao:memory:cron`、`cron:task:due`）即可接收实时事件。
        每 30 秒发出一条注释行作为心跳。
      security: []
      parameters:
        - in: path
          name: topic
          required: true
          schema: { type: string }
      responses:
        "200":
          description: SSE 流
          content:
            text/event-stream:
              schema: { type: string }
              example: |
                data: {"type":"connected","topic":"clawdao:ceo"}

                data: {"type":"task_output","timestamp":"2026-06-14T20:00:00Z","payload":{"text":"Hello."}}

                : heartbeat

  # ── Tauri 代理 ──────────────────────────────────────────────────
  /api/tauri/{cmd}:
    post:
      tags: [Tauri Proxy]
      summary: 代理 Tauri 命令到 Rust 后端，附带 web 模式回退
      description: |
        在 Tauri 模式下，Tauri 应用暴露一个本地 HTTP 服务器（默认端口
        5292，环境变量 `TAURI_PROXY_PORT`）接收代理命令并通过 Rust 转发。
        超时 5 秒。文件系统和用户技能类命令可直接由侧进程处理作为回退。
        仅 Tauri 可用的命令（托盘 / 窗口 / 浮层 / 截屏 / 语音唤醒 / 数字人 /
        IM 网关 / 虚拟摄像头）在未连接 Tauri 应用时返回 **503 服务不可用**，
        并附 `webMode: true`。
      parameters:
        - in: path
          name: cmd
          required: true
          schema: { type: string }
      requestBody:
        required: false
        content:
          application/json:
            schema:
              type: object
              additionalProperties: true
      responses:
        "200":
          description: Tauri 返回成功或侧进程回退处理成功
        "503":
          description: 仅 Tauri 可用，且无 Tauri 应用可达
          content:
            application/json:
              schema:
                type: object
                properties:
                  error: { type: string }
                  webMode: { type: boolean, example: true }
                  available: { type: boolean, example: false }

  # ── MCP（占位） ────────────────────────────────────────────
  /api/mcp/tools:
    get:
      tags: [System]
      summary: 列出 MCP 工具（占位 —— 在 Sub-Plan F-2 中填充）
      responses:
        "200":
          description: 空占位
          content:
            application/json:
              schema:
                type: object
                properties:
                  tools: { type: array, items: {} }
                  total: { type: integer, example: 0 }
                  note: { type: string }

components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
      description: |
        在网关进程上设置 `PI_GATEWAY_TOKEN` 环境变量；客户端传
        `Authorization: Bearer <token>`。若环境变量未设置，服务器
        以开放模式运行（仅供开发）。

  responses:
    BadRequest:
      description: 校验失败
      content:
        application/json:
          schema: { $ref: "#/components/schemas/ErrorResponse" }
    ServerError:
      description: 网关内部错误
      content:
        application/json:
          schema: { $ref: "#/components/schemas/ErrorResponse" }

  schemas:
    ErrorResponse:
      type: object
      properties:
        error: { type: string }
    SuccessResponse:
      type: object
      properties:
        success: { type: boolean }
    HealthResponse:
      type: object
      properties:
        status: { type: string, example: ok }
        timestamp: { type: string, format: date-time }
        service: { type: string, example: pi-gateway }
        version: { type: string, example: 0.1.0 }
    SessionListResponse:
      type: object
      properties:
        sessions:
          type: array
          items:
            type: object
            properties:
              key: { type: string, example: clawdao:ceo }
              active: { type: boolean }
        total: { type: integer }
    CeoPromptRequest:
      type: object
      required: [prompt]
      properties:
        prompt: { type: string }
        tools:
          type: array
          description: 注入的自定义工具定义
          items: { $ref: "#/components/schemas/ToolDefinition" }
    CeoPromptResponse:
      type: object
      properties:
        success: { type: boolean }
        sessionKey: { type: string }
        reply: { type: string, description: 拼接的 task_output 文本 }
        events:
          type: array
          items: { $ref: "#/components/schemas/AgentEvent" }
        error: { type: string }
    EmployeePromptRequest:
      type: object
      required: [prompt]
      properties:
        prompt: { type: string }
        tools:
          type: array
          items: { $ref: "#/components/schemas/ToolDefinition" }
        systemPrompt:
          type: string
          description: |
            由前端的 `buildEmployeeSystemPrompt()` 构建。
            作为系统级上下文块注入到用户查询之前。v2.16 自我进化修复
            —— 此前被忽略。
        systemPromptOverride:
          type: string
          description: |
            若设置，将替换默认的 employee 提示词。它在持久化工作区
            上下文（MEMORY.md / SOUL.md / USER.md）之前注入，使 LLM
            先看到委派链。
    EmployeePromptResponse:
      type: object
      properties:
        success: { type: boolean }
        sessionKey: { type: string }
        employeeId: { type: string }
        reply: { type: string }
        error: { type: string }
    LlmChatRequest:
      type: object
      required: [provider, model, messages]
      properties:
        provider:
          type: string
          description: pi-ai id 或用户为 OpenAI 兼容服务器定义的自定义 id
          example: anthropic
        model: { type: string, example: claude-sonnet-4-6 }
        messages:
          type: array
          items:
            type: object
            required: [role, content]
            properties:
              role: { type: string, enum: [user, assistant, system] }
              content: { type: string }
        apiKey: { type: string, description: 覆盖服务端查询 }
        baseUrl: { type: string, description: ollama / lmstudio / vllm / 自定义时必填 }
        temperature: { type: number }
        maxTokens: { type: integer }
        stream: { type: boolean, description: "当前仅作信息提示，响应始终是 JSON。" }
    LlmChatResponse:
      type: object
      properties:
        success: { type: boolean }
        text: { type: string }
        usage:
          type: object
          properties:
            promptTokens: { type: integer }
            completionTokens: { type: integer }
            totalTokens: { type: integer }
        error: { type: string }
    ScriptRunRequest:
      type: object
      required: [name, input]
      properties:
        name: { type: string, example: memory-extract }
        input:
          type: object
          additionalProperties: true
        timeoutMs: { type: integer, description: "默认 30000" }
    ScriptRunResult:
      type: object
      properties:
        success: { type: boolean }
        data: {}
        error: { type: string }
        durationMs: { type: integer }
    CronRegistration:
      type: object
      required: [taskId, name, triggerType, triggerConfig]
      properties:
        taskId: { type: string }
        name: { type: string }
        content: { type: string, description: "若为空则默认为 `name`。" }
        triggerType: { type: string, enum: [once, interval, cron] }
        triggerConfig:
          type: object
          properties:
            intervalSeconds: { type: integer, description: 用于 `interval` }
            onceAt: { type: string, format: date-time, description: 用于 `once` }
            cronExpression: { type: string, description: 用于 `cron` }
        assigneeId: { type: string, nullable: true }
    CronJobWithStatus:
      allOf:
        - $ref: "#/components/schemas/CronRegistration"
        - type: object
          properties:
            nextRunAt: { type: string, format: date-time }
            isDue: { type: boolean }
    PendingDueEvent:
      type: object
      properties:
        taskId: { type: string }
        name: { type: string }
        content: { type: string }
        assigneeId: { type: string, nullable: true }
        triggerType: { type: string }
        triggerConfig: { $ref: "#/components/schemas/CronRegistration/properties/triggerConfig" }
        dueAt: { type: string, format: date-time }
    MemoryCronListResponse:
      type: object
      properties:
        crons:
          type: array
          items:
            type: object
            properties:
              name: { type: string, enum: [daily-consolidate, evict-expired, session-extract-sweep] }
              schedule: { type: string, example: "0 3 * * *" }
              description: { type: string }
              nextRun: { type: string, format: date-time, nullable: true }
    AgentEvent:
      type: object
      description: |
        Pi SDK 通过进程内总线发出的事件。按 `type` 字段的判别联合
        —— 完整集合见 `pi-runtime.ts` 中的 `mapEvent`。
      properties:
        type:
          type: string
          enum: [task_output, text, tool_event, status_change, error, unknown]
        timestamp: { type: string, format: date-time }
        payload: {}
    ToolDefinition:
      type: object
      description: pi-ai `ToolDefinition` 形状
      properties:
        name: { type: string }
        description: { type: string }
        parameters: {}
```

---

## 2. 按用途分类的端点速查表

| 分组 | 方法 | 路径 | 认证 | 源码 |
|---|---|---|---|---|
| 健康检查 | `GET` | `/api/health` | — | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 会话列表 | `GET` | `/api/sessions` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| CEO 提示 | `POST` | `/api/ceo/prompt` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Employee 提示 | `POST` | `/api/employee/:id/prompt` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| LLM 调用 | `POST` | `/api/llm/chat` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| LLM Provider 列表 | `GET` | `/api/llm/providers` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 脚本运行 | `POST` | `/api/scripts/run` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 脚本列表 | `GET` | `/api/scripts/list` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 记忆定时任务列表 | `GET` | `/api/memory/cron/list` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 记忆定时任务触发 | `POST` | `/api/memory/cron/run` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 注册定时任务 | `POST` | `/api/cron/register` | —¹ | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 注销定时任务 | `POST` | `/api/cron/unregister/:id` | —¹ | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 更新定时任务 | `POST` | `/api/cron/update` | —¹ | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 定时任务状态 | `GET` | `/api/cron/status` | —¹ | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 单个定时任务 | `GET` | `/api/cron/get/:id` | —¹ | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 待触发事件 | `GET` | `/api/cron/pending` | —² | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 认证重载 | `POST` | `/api/auth/reload` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 设置认证 | `POST` | `/api/auth/set` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 认证列表 | `GET` | `/api/auth/list` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 单个认证 | `GET` | `/api/auth/get/:provider` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| 删除认证 | `POST` | `/api/auth/delete/:provider` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| SSE 流 | `GET` | `/api/sse/:topic` | —³ | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Tauri 代理 | `POST` | `/api/tauri/:cmd` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| MCP 工具 | `GET` | `/api/mcp/tools` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |

¹ 定时任务路由当前未调用 `authMiddleware`——通过仅本地绑定来保护。在非回环接口暴露前请补回 bearer 认证。
² `/api/cron/pending` 故意不认证——Tauri 桌面端每 250 ms 轮询一次，否则会产生认证开销。
³ SSE 不做认证是因为 `EventSource` 无法发送 `Authorization` 请求头。安全考量见 `launcher.ts:380-383`。

---

## 3. Tauri 代理 —— 回退命令矩阵

| 命令 | Web 模式回退 | 源码 |
|---|---|---|
| `load_user_skills` | ✓ 读 `~/.clawdao/skills/*.md` | [`skills.ts`](../../packages/clawdao/src/server/commands/skills.ts) |
| `ensure_user_skills_dir` | ✓ mkdir | [`skills.ts`](../../packages/clawdao/src/server/commands/skills.ts) |
| `path_exists` | ✓ `fs.existsSync` | [`fs.ts`](../../packages/clawdao/src/server/commands/fs.ts) |
| `read_text_file` | ✓ `fs.readFileSync` | [`fs.ts`](../../packages/clawdao/src/server/commands/fs.ts) |
| `write_text_file` | ✓ `fs.writeFileSync`（自动 mkdir） | [`fs.ts`](../../packages/clawdao/src/server/commands/fs.ts) |
| `list_directory` | ✓ `fs.readdirSync` | [`fs.ts`](../../packages/clawdao/src/server/commands/fs.ts) |
| `gateway_status` | ✓ 返回 `{ status: "running", port, hostname }` | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| `update_tray_menu` | ✗ → 503（`webMode: true`） | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| `show_main_window` / `hide_main_window` | ✗ → 503 | 同上 |
| `toggle_overlay` / `show_overlay` / `hide_overlay` | ✗ → 503 | 同上 |
| `capture_screen` / `capture_area` | ✗ → 503 | 同上 |
| `voice_start_wake_word_listening` / `voice_stop_wake_word_listening` | ✗ → 503 | 同上 |
| `start_real_avatar_service` / `stop_real_avatar_service` / `synthesize_real_avatar_video` | ✗ → 503 | 同上 |
| `im_gateway_start` / `im_gateway_stop` | ✗ → 503 | 同上 |
| `vc_start` / `vc_stop` | ✗ → 503 | 同上 |
| 其他任意命令 | ✗ → 500 "Command … is not available in web mode and no Tauri app is running." | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |

---

## 4. 进程内总线主题

`ws-bus.ts` 模块对外暴露 `Map<topic, Set<Subscriber>>` 外加同浏览器的 `BroadcastChannel`（每主题一个）。`/api/sse/:topic` 路由和任何进程内消费者都可订阅。

| 主题 | 生产者 | 消费者 | 备注 |
|---|---|---|---|
| `clawdao:ceo` | `getOrCreateCeoSession` | SSE 订阅者 | 镜像 `~/.clawdao/sessions/ceo.jsonl` |
| `clawdao:employee:<id>` | `getOrCreateEmployeeSession` | SSE 订阅者 | 每个 employee 会话一个主题 |
| `clawdao:memory:cron` | `memory-cron.ts` 任务触发器 | `services/memory/cronBridge.ts`（渲染端） | 参见 `cronBridge.ts:52` |
| `cron:task:due` | `cron-service.ts` 轮询循环 | 旧版 SSE 订阅者 | Tauri 桌面端现改用短轮询 `/api/cron/pending` |

API：[`ws-bus.ts`](../../packages/clawdao/src/server/ws-bus.ts) —— `busPublish`、`busSubscribe`、`busGetTopics`、`busGetSubscriberCount`、`createTopicSubscription`。

---

## 5. 凭据存储约定

`pi-runtime.ts` 读 / 写 `~/.clawdao/auth.json`（而非 pi-coding-agent 默认的 `~/.pi/agent/auth.json`），让侧进程和渲染端共享同一份凭据存储。同一目录以 `0o700` 权限初始化，凭据文件权限为 `0o600`。`~/.clawdao/providers.json` 以 `{"providers":[]}` 初始化，避免 pi-ai 的 `AuthStorage` 引导与渲染端 `setApiKey` 出现竞态。

---

## 6. SSE 事件形状（来自 `mapEvent`）

`mapEvent` 在 [`pi-runtime.ts`](../../packages/clawdao/src/server/pi-runtime.ts) 将 Pi SDK 事件归一化为按 `type` 判别的联合类型：

| `type` | 触发时机 | 载荷 |
|---|---|---|
| `task_output` | `message_end` 且角色为 assistant | `{ text: string }`（DSML 已剥离） |
| `text` | `message_update` 且 `assistantMessageEvent.type === "content"` 的文本块 | `{ text: string }`（流式增量） |
| `tool_event` | `tool_execution_start` / `_end` / DSML | `{ kind: "tool_call" \| "tool_result" \| "dsml", data: {...} }` |
| `status_change` | `turn_end` → `working`，`agent_end` → `idle` | `{ status }` |
| `error` | Pi SDK `error` 或对 U5 友好的工具错误 | `{ error, toolName?, isToolError? }` |
| `unknown` | 其它任何情况 | `{ event: <raw> }`（调试日志后静默丢弃） |

---

## 7. 启动方式

这条 HTTP 服务现在由 Tauri 作为 **embedded sidecar** 拉起，不再是独立 `scripts/pi-gateway/` 工程：

```bash
# bundle 入口（manifest 声明）：entry = bin/launcher.js
packages/clawdao/manifest.json

# 开发期：由 yarn dev 链路自动构建 + 启动
yarn dev:desktop          # 改了 src/ 下的文件后需重启（bundle 会判 stale）
```

手动跑（调试用）：`cd apps/desktop/src-tauri/resources/embedded/agent-server && PI_GATEWAY_TOKEN=dev ./bin/bun run bin/launcher.js`

Tauri 侧通过 ProcessRegistry 统一管理启停（见 plan 13）。
