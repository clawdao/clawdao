# ClawDao Pi Gateway HTTP API

> ⚠️ **2026-09-16 路径迁移修正**：本服务原为独立工程 `apps/desktop/scripts/pi-gateway/src/`，
> 现已并入 embedded sidecar `agent-server`。`pi-gateway.ts` 整体重写为
> [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts)。
> **原文档里的 `#L###` 行锚点全部失效**（重写后行号对不上，实测 `/api/health` 由 `:79` 移到 `:294`），
> 已统一**去掉锚点**——只保证文件路径正确，不再声称具体行号。
> 端点清单本身（路径 / 方法 / 鉴权）经抽查与 `launcher.ts` 一致，仍然可信。

> **Source:** [`packages/clawdao/src/server/`](../../packages/clawdao/src/server/)
> **Version:** 0.1.0 · **OpenAPI:** 3.0.3
> **Default port:** `5291` (env: `PORT`, `HOST=0.0.0.0`)
> **Dev port:** `5292` — ⭐ since 2026-10-23 dev and prod use **different ports**.
>   Sharing 5291 meant `tauri dev` ran its "port busy ⇒ clear the holder" path and
>   **killed the production instance running on the same machine** (the production
>   sidecar is also "our own process", so the ownership check let it through).
>   Single source of truth = the `ports` block of
>   [`packages/clawdao/manifest.json`](../../packages/clawdao/manifest.json).
>   See fix-19.
> **Auth:** Bearer token from env `PI_GATEWAY_TOKEN`; when unset, server runs in **dev (open) mode**

The Pi Gateway is a Bun-runtime HTTP server that wraps the in-process Pi SDK. It serves the desktop Tauri shell, standalone browser clients, and the Tauri-side proxy that handles native-only commands. Cross-process events flow through an SSE channel (`/api/sse/:topic`) backed by an in-process pub/sub (`ws-bus.ts`).

---

## 1. OpenAPI spec

```yaml
openapi: 3.0.3
info:
  title: ClawDao Pi Gateway
  version: 0.1.0
  description: |
    Bun sidecar that wraps the in-process Pi runtime. All authenticated
    routes require `Authorization: Bearer <PI_GATEWAY_TOKEN>`. The only
    unauthenticated routes are `/api/health` and the SSE stream
    `/api/sse/:topic`.
servers:
  - url: http://127.0.0.1:5291
    description: Default local bind
  - url: http://127.0.0.1:5292
    description: Development build (`tauri dev` / `vite dev`) — separated from the prod port so dev never kills a running production instance
tags:
  - name: System
    description: Health, sessions
  - name: Pi Runtime
    description: CEO and Employee session prompts, LLM chat, providers
  - name: Scripts
    description: Server-side script execution (Pi-AI Programming)
  - name: Memory Cron
    description: Internal memory system cron jobs
  - name: Cron
    description: User-facing scheduled tasks
  - name: Auth
    description: Provider credentials CRUD
  - name: Bus
    description: SSE event stream + in-process bus
  - name: Tauri Proxy
    description: Forwarded Tauri commands (with web-mode fallbacks)
security:
  - bearerAuth: []
paths:

  # ── System ────────────────────────────────────────────────────────
  /api/health:
    get:
      tags: [System]
      summary: Health check
      security: []
      responses:
        "200":
          description: Gateway is up
          content:
            application/json:
              schema: { $ref: "#/components/schemas/HealthResponse" }
  /api/sessions:
    get:
      tags: [System]
      summary: List all active Pi sessions (CEO + Employees)
      responses:
        "200":
          description: Session list
          content:
            application/json:
              schema: { $ref: "#/components/schemas/SessionListResponse" }

  # ── Pi Runtime ────────────────────────────────────────────────────
  /api/ceo/prompt:
    post:
      tags: [Pi Runtime]
      summary: Prompt the CEO session
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/CeoPromptRequest" }
      responses:
        "200":
          description: Success — reply text + collected events
          content:
            application/json:
              schema: { $ref: "#/components/schemas/CeoPromptResponse" }
        "400": { $ref: "#/components/responses/BadRequest" }
        "500": { $ref: "#/components/responses/ServerError" }
  /api/employee/{id}/prompt:
    post:
      tags: [Pi Runtime]
      summary: Prompt an Employee session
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
          description: Success — reply text
          content:
            application/json:
              schema: { $ref: "#/components/schemas/EmployeePromptResponse" }
        "400": { $ref: "#/components/responses/BadRequest" }
        "500": { $ref: "#/components/responses/ServerError" }
  /api/llm/chat:
    post:
      tags: [Pi Runtime]
      summary: Direct LLM call via pi-ai (provider-agnostic)
      description: |
        Routes through pi-ai's `getModel + getApiProvider.streamSimple`.
        Auth resolution order: (1) request body `apiKey` → (2)
        `~/.clawdao/auth.json` → (3) env var via pi-ai's `getEnvApiKey`
        → (4) local-OpenAI providers (ollama/lmstudio/vllm) skip auth
        entirely. Pass `apiKey: "local-placeholder"` if the local server
        rejects undefined keys.
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/LlmChatRequest" }
      responses:
        "200":
          description: Success — text + usage
          content:
            application/json:
              schema: { $ref: "#/components/schemas/LlmChatResponse" }
        "400": { $ref: "#/components/responses/BadRequest" }
        "500": { $ref: "#/components/responses/ServerError" }
  /api/llm/providers:
    get:
      tags: [Pi Runtime]
      summary: List all providers known to pi-ai + local-OpenAI defaults
      description: Replaces the hand-maintained `BUILTIN_MODEL_TEMPLATES` table in the renderer's ModelTab.
      responses:
        "200":
          description: Provider list
          content:
            application/json:
              schema:
                type: object
                properties:
                  providers:
                    type: array
                    items: { type: string }
                    example: ["anthropic", "openai", "deepseek", "ollama"]

  # ── Scripts (Pi-AI Programming) ───────────────────────────────────
  /api/scripts/run:
    post:
      tags: [Scripts]
      summary: Invoke a registered script by name
      description: |
        Scripts live in `packages/clawdao/src/server/scripts/<name>.mjs`
        and must export `async function main(input)`. Lazy-loaded on first
        invocation; cached for the lifetime of the gateway. Default
        timeout: 30 s.
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/ScriptRunRequest" }
      responses:
        "200":
          description: Result envelope
          content:
            application/json:
              schema: { $ref: "#/components/schemas/ScriptRunResult" }
        "400": { $ref: "#/components/responses/BadRequest" }
        "500": { $ref: "#/components/responses/ServerError" }
  /api/scripts/list:
    get:
      tags: [Scripts]
      summary: Names of all currently-registered scripts
      responses:
        "200":
          description: Script names
          content:
            application/json:
              schema:
                type: object
                properties:
                  scripts:
                    type: array
                    items: { type: string }
                    example: ["memory-extract", "daily-consolidate"]

  # ── Memory Cron (internal) ───────────────────────────────────────
  /api/memory/cron/list:
    get:
      tags: [Memory Cron]
      summary: List the internal memory system crons + their next run
      description: |
        Three crons are registered at boot by `startMemoryCron()`:
        `daily-consolidate` (03:00), `evict-expired` (04:00),
        `session-extract-sweep` (every 30 min). Internal — do not
        surface in user-facing scheduled-task UI.
      responses:
        "200":
          description: Cron list
          content:
            application/json:
              schema: { $ref: "#/components/schemas/MemoryCronListResponse" }
  /api/memory/cron/run:
    post:
      tags: [Memory Cron]
      summary: Trigger a memory cron by name immediately (debug aid)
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
          description: Result envelope
          content:
            application/json:
              schema:
                type: object
                properties:
                  success: { type: boolean }
                  error: { type: string }

  # ── Cron (user-facing scheduled tasks) ───────────────────────────
  /api/cron/register:
    post:
      tags: [Cron]
      summary: Register a user-facing scheduled task
      description: |
        Frontend calls this AFTER writing the task to the Rust DB.
        The gateway holds the in-memory schedule and emits due events
        via the ws-bus (`cron:task:due` topic) and the
        `/api/cron/pending` short-poll queue.
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/CronRegistration" }
      responses:
        "200":
          description: Registered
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
      summary: Unregister a cron job
      parameters:
        - in: path
          name: id
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Removed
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
      summary: Update an existing cron job (unregister + re-register)
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/CronRegistration" }
      responses:
        "200":
          description: Updated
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
      summary: List all registered cron jobs with next run + isDue flag
      responses:
        "200":
          description: Job list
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
      summary: Get a single cron job by id
      parameters:
        - in: path
          name: id
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Job found
          content:
            application/json:
              schema: { $ref: "#/components/schemas/CronJobWithStatus" }
        "404":
          description: Job not found
          content:
            application/json:
              schema: { $ref: "#/components/schemas/ErrorResponse" }
  /api/cron/pending:
    get:
      tags: [Cron]
      summary: Drain the queue of due events (Tauri desktop short-polls every 250 ms)
      description: |
        Returns and clears the queue. Bounded ring buffer of 200 events.
        The frontend deduplicates by `taskId` in addition to deduping
        with the Rust `task:scheduled:due` channel.
      security: []
      responses:
        "200":
          description: Drained events
          content:
            application/json:
              schema:
                type: object
                properties:
                  events:
                    type: array
                    items: { $ref: "#/components/schemas/PendingDueEvent" }
                  nextSince: { type: string }

  # ── Auth ─────────────────────────────────────────────────────────
  /api/auth/reload:
    post:
      tags: [Auth]
      summary: Re-read `~/.clawdao/auth.json` from disk
      description: |
        Renderer calls this right after `setApiKey` so the sidecar's
        in-memory `AuthStorage` picks up the new key without a
        Bun-side restart (`AuthStorage` only loads on construction).
      responses:
        "200":
          description: Reloaded
          content:
            application/json:
              schema: { $ref: "#/components/schemas/SuccessResponse" }
  /api/auth/set:
    post:
      tags: [Auth]
      summary: Write an apiKey for a provider into `auth.json`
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
          description: Saved
          content:
            application/json:
              schema: { $ref: "#/components/schemas/SuccessResponse" }
  /api/auth/list:
    get:
      tags: [Auth]
      summary: List all providers with credentials (no key content)
      responses:
        "200":
          description: Provider list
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
      summary: Get the apiKey for a specific provider
      parameters:
        - in: path
          name: provider
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Provider + key (or null)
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
      summary: Delete credentials for a provider (idempotent)
      parameters:
        - in: path
          name: provider
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Removed
          content:
            application/json:
              schema: { $ref: "#/components/schemas/SuccessResponse" }

  # ── Bus (SSE) ────────────────────────────────────────────────────
  /api/sse/{topic}:
    get:
      tags: [Bus]
      summary: Server-Sent Events stream for a session/bus topic
      description: |
        No auth — `EventSource` cannot send custom Authorization headers.
        The endpoint is localhost-only and read-only (forwards events
        from `ws-bus`); all write actions are authenticated via the
        POST endpoints that drive them.

        Subscribe to a topic (e.g. `clawdao:ceo`,
        `clawdao:employee:<id>`, `clawdao:memory:cron`,
        `cron:task:due`) and receive real-time events. Heartbeat is
        emitted every 30 s as a comment line.
      security: []
      parameters:
        - in: path
          name: topic
          required: true
          schema: { type: string }
      responses:
        "200":
          description: SSE stream
          content:
            text/event-stream:
              schema: { type: string }
              example: |
                data: {"type":"connected","topic":"clawdao:ceo"}

                data: {"type":"task_output","timestamp":"2026-06-14T20:00:00Z","payload":{"text":"Hello."}}

                : heartbeat

  # ── Tauri Proxy ──────────────────────────────────────────────────
  /api/tauri/{cmd}:
    post:
      tags: [Tauri Proxy]
      summary: Proxy a Tauri command to the Rust backend, with web-mode fallbacks
      description: |
        In Tauri mode, the Tauri app exposes a local HTTP server
        (default port 5292, env `TAURI_PROXY_PORT`) that accepts
        proxied commands and forwards them via Rust. 5 s timeout.
        Falls back to the sidecar's direct handler for filesystem +
        user-skills commands. Tauri-only commands (tray / window /
        overlay / capture / voice wake-word / avatar / IM gateway /
        virtual camera) return **503 Service Unavailable** with
        `webMode: true` when no Tauri app is reachable.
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
          description: Tauri returned OK OR sidecar fallback served it
        "503":
          description: Tauri-only command, no Tauri app reachable
          content:
            application/json:
              schema:
                type: object
                properties:
                  error: { type: string }
                  webMode: { type: boolean, example: true }
                  available: { type: boolean, example: false }

  # ── MCP (placeholder) ────────────────────────────────────────────
  /api/mcp/tools:
    get:
      tags: [System]
      summary: List MCP tools (placeholder — populated in Sub-Plan F-2)
      responses:
        "200":
          description: Empty placeholder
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
        Set `PI_GATEWAY_TOKEN` env var on the gateway process; clients
        pass `Authorization: Bearer <token>`. When the env var is
        unset, the server runs in open mode (dev only).

  responses:
    BadRequest:
      description: Validation failure
      content:
        application/json:
          schema: { $ref: "#/components/schemas/ErrorResponse" }
    ServerError:
      description: Internal gateway error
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
          description: Custom tool definitions to inject
          items: { $ref: "#/components/schemas/ToolDefinition" }
    CeoPromptResponse:
      type: object
      properties:
        success: { type: boolean }
        sessionKey: { type: string }
        reply: { type: string, description: Concatenated task_output text }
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
            Built by the frontend's `buildEmployeeSystemPrompt()`.
            Injected as a system-level context block before the user
            query. v2.16 self-evolution fix — previously ignored.
        systemPromptOverride:
          type: string
          description: |
            When set, replaces the default employee prompt. Injected
            *before* the persistent workspace context (MEMORY.md /
            SOUL.md / USER.md) so the LLM sees the delegation chain
            first.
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
          description: pi-ai id or user-defined id for OpenAI-compatible servers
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
        apiKey: { type: string, description: Overrides server-side lookup }
        baseUrl: { type: string, description: Required for ollama / lmstudio / vllm / custom }
        temperature: { type: number }
        maxTokens: { type: integer }
        stream: { type: boolean, description: "Currently informational; response is always JSON." }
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
        timeoutMs: { type: integer, description: "Default 30000" }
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
        content: { type: string, description: "Defaults to `name` if empty." }
        triggerType: { type: string, enum: [once, interval, cron] }
        triggerConfig:
          type: object
          properties:
            intervalSeconds: { type: integer, description: For `interval` }
            onceAt: { type: string, format: date-time, description: For `once` }
            cronExpression: { type: string, description: For `cron` }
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
        Emitted by the Pi SDK via the in-process bus. Discriminated
        union on `type` — see `mapEvent` in
        `pi-runtime.ts` for the full set.
      properties:
        type:
          type: string
          enum: [task_output, text, tool_event, status_change, error, unknown]
        timestamp: { type: string, format: date-time }
        payload: {}
    ToolDefinition:
      type: object
      description: pi-ai `ToolDefinition` shape
      properties:
        name: { type: string }
        description: { type: string }
        parameters: {}
```

---

## 2. Endpoints by purpose (cheat sheet)

| Group | Method | Path | Auth | Source |
|---|---|---|---|---|
| Health | `GET` | `/api/health` | — | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Sessions | `GET` | `/api/sessions` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| CEO prompt | `POST` | `/api/ceo/prompt` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Employee prompt | `POST` | `/api/employee/:id/prompt` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| LLM chat | `POST` | `/api/llm/chat` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| LLM providers | `GET` | `/api/llm/providers` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Script run | `POST` | `/api/scripts/run` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Script list | `GET` | `/api/scripts/list` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Memory cron list | `GET` | `/api/memory/cron/list` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Memory cron run | `POST` | `/api/memory/cron/run` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Cron register | `POST` | `/api/cron/register` | —¹ | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Cron unregister | `POST` | `/api/cron/unregister/:id` | —¹ | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Cron update | `POST` | `/api/cron/update` | —¹ | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Cron status | `GET` | `/api/cron/status` | —¹ | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Cron get | `GET` | `/api/cron/get/:id` | —¹ | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Cron pending | `GET` | `/api/cron/pending` | —² | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Auth reload | `POST` | `/api/auth/reload` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Auth set | `POST` | `/api/auth/set` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Auth list | `GET` | `/api/auth/list` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Auth get | `GET` | `/api/auth/get/:provider` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Auth delete | `POST` | `/api/auth/delete/:provider` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| SSE stream | `GET` | `/api/sse/:topic` | —³ | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| Tauri proxy | `POST` | `/api/tauri/:cmd` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| MCP tools | `GET` | `/api/mcp/tools` | bearer | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |

¹ Cron routes do not call `authMiddleware` in the current implementation — protected by localhost bind. Re-add bearer auth before exposing on a non-loopback interface.
² `/api/cron/pending` is unauthenticated by design — the Tauri desktop client polls every 250 ms and would otherwise hit auth overhead.
³ SSE is unauthenticated because `EventSource` cannot send `Authorization` headers. See `launcher.ts:380-383` for the security reasoning.

---

## 3. Tauri proxy — fallback command matrix

| Command | Web-mode fallback | Source |
|---|---|---|
| `load_user_skills` | ✓ reads `~/.clawdao/skills/*.md` | [`skills.ts`](../../packages/clawdao/src/server/commands/skills.ts) |
| `ensure_user_skills_dir` | ✓ mkdir | [`skills.ts`](../../packages/clawdao/src/server/commands/skills.ts) |
| `path_exists` | ✓ `fs.existsSync` | [`fs.ts`](../../packages/clawdao/src/server/commands/fs.ts) |
| `read_text_file` | ✓ `fs.readFileSync` | [`fs.ts`](../../packages/clawdao/src/server/commands/fs.ts) |
| `write_text_file` | ✓ `fs.writeFileSync` (auto-mkdir) | [`fs.ts`](../../packages/clawdao/src/server/commands/fs.ts) |
| `list_directory` | ✓ `fs.readdirSync` | [`fs.ts`](../../packages/clawdao/src/server/commands/fs.ts) |
| `gateway_status` | ✓ returns `{ status: "running", port, hostname }` | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| `update_tray_menu` | ✗ → 503 (`webMode: true`) | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |
| `show_main_window` / `hide_main_window` | ✗ → 503 | as above |
| `toggle_overlay` / `show_overlay` / `hide_overlay` | ✗ → 503 | as above |
| `capture_screen` / `capture_area` | ✗ → 503 | as above |
| `voice_start_wake_word_listening` / `voice_stop_wake_word_listening` | ✗ → 503 | as above |
| `start_real_avatar_service` / `stop_real_avatar_service` / `synthesize_real_avatar_video` | ✗ → 503 | as above |
| `im_gateway_start` / `im_gateway_stop` | ✗ → 503 | as above |
| `vc_start` / `vc_stop` | ✗ → 503 | as above |
| anything else | ✗ → 500 "Command … is not available in web mode and no Tauri app is running." | [`launcher.ts`](../../packages/clawdao/src/server/launcher.ts) |

---

## 4. In-process bus topics

The `ws-bus.ts` module exposes a `Map<topic, Set<Subscriber>>` plus a same-browser `BroadcastChannel` per topic. Both the `/api/sse/:topic` route and any in-process consumer can subscribe.

| Topic | Producer | Consumer | Notes |
|---|---|---|---|
| `clawdao:ceo` | `getOrCreateCeoSession` | SSE subscribers | Mirrors `~/.clawdao/sessions/ceo.jsonl` |
| `clawdao:employee:<id>` | `getOrCreateEmployeeSession` | SSE subscribers | One topic per employee session |
| `clawdao:memory:cron` | `memory-cron.ts` job triggers | `services/memory/cronBridge.ts` (renderer side) | See `cronBridge.ts:52` |
| `cron:task:due` | `cron-service.ts` poll loop | legacy SSE subscribers | The Tauri desktop client now uses the short-poll `/api/cron/pending` instead |

API: [`ws-bus.ts`](../../packages/clawdao/src/server/ws-bus.ts) — `busPublish`, `busSubscribe`, `busGetTopics`, `busGetSubscriberCount`, `createTopicSubscription`.

---

## 5. Auth storage convention

`pi-runtime.ts` reads / writes `~/.clawdao/auth.json` (not the pi-coding-agent default `~/.pi/agent/auth.json`) so the sidecar and the renderer share the same credential store. The same directory is initialized with `0o700` permissions, and the auth file is `0o600`. The `~/.clawdao/providers.json` is initialized as `{"providers":[]}` so `pi-ai`'s `AuthStorage` bootstrap doesn't race the renderer's `setApiKey`.

---

## 6. SSE event shape (from `mapEvent`)

`mapEvent` in [`pi-runtime.ts`](../../packages/clawdao/src/server/pi-runtime.ts) normalizes Pi SDK events into a discriminated union on `type`:

| `type` | When | Payload |
|---|---|---|
| `task_output` | `message_end` with assistant role | `{ text: string }` (DSML split off) |
| `text` | `message_update` with `assistantMessageEvent.type === "content"` text block | `{ text: string }` (streaming delta) |
| `tool_event` | `tool_execution_start` / `_end` / DSML | `{ kind: "tool_call" \| "tool_result" \| "dsml", data: {...} }` |
| `status_change` | `turn_end` → `working`, `agent_end` → `idle` | `{ status }` |
| `error` | Pi SDK `error` or U5-friendly tool error | `{ error, toolName?, isToolError? }` |
| `unknown` | Anything else | `{ event: <raw> }` (silent drop after debug log) |

---

## 7. Running it

这条 HTTP 服务现在由 Tauri 作为 **embedded sidecar** 拉起，不再是独立 `scripts/pi-gateway/` 工程：

```bash
# bundle 入口（manifest 声明）：entry = bin/launcher.js
packages/clawdao/manifest.json

# 开发期：由 yarn dev 链路自动构建 + 启动
yarn dev:desktop          # 改了 src/ 下的文件后需重启（bundle 会判 stale）
```

手动跑（调试用）：`cd apps/desktop/src-tauri/resources/embedded/agent-server && PI_GATEWAY_TOKEN=dev ./bin/bun run bin/launcher.js`

Tauri 侧通过 ProcessRegistry 统一管理启停（见 plan 13）。
