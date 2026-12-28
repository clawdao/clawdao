/**
 * clawdao-mcp-bridge — Pi extension (v1.0.10)
 *
 * Reads MCP server config from `packages/web/src/data/mcpRegistry.json`
 * (or the path in CLAWDAO_MCP_REGISTRY env var), spawns each enabled stdio
 * server via `Bun.spawn`, performs the MCP `initialize` + `tools/list`
 * handshake, and registers every discovered tool as a first-class Pi tool
 * via `pi.registerTool()`.
 *
 * Why a Pi extension:
 *   - Pi natively supports `pi.registerTool()` tools with multi-turn calling,
 *     `promptSnippet`/`promptGuidelines`, `withFileMutationQueue`,
 *     `prepareArguments` etc. — eliminating the need for a parallel
 *     `chatWithToolLoop` / `<<tool:>>` parser dispatcher.
 *   - Bun ships with stdio piping that doesn't need any npm dependency.
 *     Pure JSON-RPC 2.0 over newline-delimited lines.
 *   - This extension replaces ~700 LOC of:
 *       * apps/desktop/src-tauri/src/plugins/mcp.rs (Rust stdio JSON-RPC)
 *       * apps/desktop/src/services/mcp/tauri-bridge.ts (browser IPC)
 *       * apps/desktop/src/features/capabilities/dispatcher/autoStart.ts
 *
 * Tool name convention follows Pi's MCP integration pattern:
 *   mcp__<serverId>__<toolName>
 * (lowercase, no leading/trailing underscores, only a-z 0-9 _)
 *
 * AutoStart behavior:
 *   If `tools/list` fails because the server isn't running, the extension
 *   re-spawns it and retries once. If `tools/call` returns "Plugin not
 *   found" / spawn-failure, the extension restarts the server before
 *   re-running the call. (Same semantic as Round 4's autoStart, but
 *   native to the sidecar — no UI round-trip.)
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TextContent } from "@earendil-works/pi-ai";
import { Type, type TSchema } from "typebox";
import { readFileSync, existsSync, statSync } from "node:fs";
import { mcpClients } from "./mcp-client-registry";
// ⭐ v1.0.39 / plan 172 W1-3 —— **按传输分派**（stdio / HTTP 两种客户端）。
//   两个实现都满足 `McpClient` 契约 ⇒ 桥接 / 命令层 / 常驻表都是同一套调用代码。
import { StdioMcpClient } from "./mcp-stdio-client";
import { HttpMcpClient, HTTP_IO_TIMEOUT_MARGIN_MS } from "./mcp-http-client";
import type { McpClient, McpToolDescriptor } from "./mcp-client";
// ⭐ v1.0.39 / plan 172 W2-1 —— 工具的只读/可写标注（审批闸门的唯一数据源）。
import {
  registerMcpToolAccess,
  clearMcpToolAccessForServer,
  readOnlyHintOf,
  accessBasis,
} from "./mcp-tool-access";
// ⭐ v1.0.39 / plan 172 W2-2 —— 超时 + abort 透传。
import { callWithTimeout, describeMcpTimeout, resolveMcpTimeoutMs } from "./mcp-call-timeout";
// ⭐ v1.0.37 / plan 163 —— 官方清单位置解析（锚在**包根**，对 bundle 形态成立）。
import { mcpRegistryCandidates } from "./mcp-registry-locator";
// 🔧 v1.0.37（plan fix-08）：killMcpServer 的实现已搬到 `mcp-client-registry`
//   （把 bridge 从 800 行硬阈值下拉回来），这里**转出**以保持既有导出面不变
//   （路由 `routes/mcp.ts` 仍从本文件 import 它）。
export { killMcpServer } from "./mcp-client-registry";
// 🔧 v1.0.39 / plan 172 W1-3 —— stdio 客户端已搬到 `mcp-stdio-client.ts`
//   （桥接撞 800 行硬门禁）⇒ 这里**转出**以保持既有导出面不变
//   （`commands/mcp.ts` 与既有测试仍从本文件 import 它）。
export { StdioMcpClient };
// ⭐ v1.0.37 —— 命令解析（含「免 Node」回落）拆到独立文件：
//   本文件曾被它顶到 **830 行** ⇒ 撞仓内 **800 行硬门槛**（CI 硬阻断）
//   ⇒ 按纪律「**拆分而非豁免**」⇒ 纯逻辑挪走，这里只留接线。
import {
  resolveMcpCommand,
  selfRuntimePath,
  findExecutableOnPath,
  substituteEnv,
} from "./mcp-command-resolver";
// ⭐ re-export（保持既有导出面不变 ⇒ `__test__` 与老调用方零改动）。
export {
  resolveMcpCommand,
  selfRuntimePath,
  findExecutableOnPath,
  substituteEnv,
} from "./mcp-command-resolver";

// ── MCP server registry types ──────────────────────────────────────────

/**
 * 清单里的一条 MCP server（**清单 schema 的唯一真值**）。
 *
 * ⭐ v1.0.39 / plan 172 W1-1 —— 导出它，让写盘方（`commands/mcp-registry.ts`）
 *   按**同一份 schema** 裁剪字段（不许各写一份字段清单）。
 */
export interface McpServerEntry {
  id: string;
  name: string;
  name_zh?: string;
  description?: string;
  description_zh?: string;
  enabled?: boolean;
  command?: string;
  defaultArgs?: string[];
  /**
   * ⭐ v1.0.39 / plan 172 W1-3 —— 补上 `streamable_http`
   *   （**清单里实际用的就是它**；旧声明只有 "stdio" | "sse" | "http"
   *   ⇒ 167 §1.1 M1 说的「类型声明与清单不一致」）。
   */
  transportType?: "stdio" | "sse" | "http" | "streamable_http";
  url?: string;
  /**
   * ⭐ v1.0.39 / plan 172 W1-3 —— HTTP 传输的请求头
   *   （值支持 `${VAR}` ⇒ 从 env 推入的凭据；**凭据本身不落用户清单**）。
   */
  headers?: Record<string, string>;
  /**
   * ⭐ v1.0.39 / plan 172 W2-2 —— 该 server 的工具调用超时（毫秒）。
   *   不写 ⇒ 用默认 30s（`mcp-call-timeout.ts`）。
   */
  timeoutMs?: number;
  /** ⭐ v1.0.37 —— 「免 Node」回落策略（**实现**在 `mcp-command-resolver.ts`）。 */
  runtimeFallback?: "self";
}

interface McpRegistryFile {
  servers: McpServerEntry[];
}

// ── JSON Schema → TypeBox ───────────────────────────────────────────────
//
// MCP tools/list returns `inputSchema` as JSON Schema (draft 2020-12 subset).
// Pi's `pi.registerTool()` needs a TypeBox TSchema. This converter covers
// the common MCP types — object, primitive, array, optional, enums, nullable.
// Anything exotic (oneOf/anyOf/$ref/allOf) gracefully falls back to Type.Any.

/**
 * Convert a JSON Schema fragment to a TypeBox schema.
 *
 * v1.0.25-pi Stage 5c — merged the richer converter from the deleted
 * `tool-registry.ts` (enum literals, min/max, format, minLength, etc.)
 * into this single converter. MCP servers emit varying levels of
 * schema detail; supporting the common subset means we don't lose
 * validators like `enum: ["json", "text"]` after JSON round-trip.
 *
 * Exotic JSON Schema (oneOf/anyOf with $ref, allOf, etc.) gracefully
 * falls back to Type.Any() rather than throwing — keeps the MCP
 * integration robust against servers that push the boundary.
 */
export function jsonSchemaToTypeBox(schema: unknown): TSchema {
  if (!schema || typeof schema !== "object") return Type.Any();
  const s = schema as Record<string, unknown>;

  // anyOf / oneOf → Union (best-effort; JSON Schema allows arbitrary nesting)
  if (Array.isArray(s.anyOf) || Array.isArray(s.oneOf)) {
    const variants = (Array.isArray(s.anyOf) ? s.anyOf : s.oneOf) as unknown[];
    if (variants.length >= 2) {
      const mapped = variants.map((v) => jsonSchemaToTypeBox(v));
      return Type.Union(mapped as [TSchema, ...TSchema[]]);
    }
  }

  switch (s.type) {
    case "string": {
      const opts: Record<string, unknown> = {};
      if (typeof s.minLength === "number") opts.minLength = s.minLength;
      if (typeof s.maxLength === "number") opts.maxLength = s.maxLength;
      if (typeof s.pattern === "string") opts.pattern = s.pattern;
      if (typeof s.format === "string") opts.format = s.format;
      const base = Object.keys(opts).length > 0 ? Type.String(opts as never) : Type.String();
      if (Array.isArray(s.enum) && s.enum.length > 0) {
        const literals = s.enum.map((v) => Type.Literal(v as never)) as unknown as [TSchema, ...TSchema[]];
        return Type.Union(literals);
      }
      return base;
    }
    case "number": {
      const opts: Record<string, unknown> = {};
      if (typeof s.minimum === "number") opts.minimum = s.minimum;
      if (typeof s.maximum === "number") opts.maximum = s.maximum;
      return Object.keys(opts).length > 0 ? Type.Number(opts as never) : Type.Number();
    }
    case "integer": {
      const opts: Record<string, unknown> = {};
      if (typeof s.minimum === "number") opts.minimum = s.minimum;
      if (typeof s.maximum === "number") opts.maximum = s.maximum;
      return Object.keys(opts).length > 0 ? Type.Integer(opts as never) : Type.Integer();
    }
    case "boolean":
      return Type.Boolean();
    case "null":
      return Type.Null();
    case "array": {
      const items = jsonSchemaToTypeBox(s.items);
      const opts: Record<string, unknown> = {};
      if (typeof s.minItems === "number") opts.minItems = s.minItems;
      if (typeof s.maxItems === "number") opts.maxItems = s.maxItems;
      return Object.keys(opts).length > 0
        ? Type.Array(items, opts as never)
        : Type.Array(items);
    }
    case "object": {
      const props = s.properties as Record<string, unknown> | undefined;
      if (!props || typeof props !== "object" || Object.keys(props).length === 0) {
        return Type.Object({});
      }
      const out: Record<string, TSchema> = {};
      const required = new Set((s.required as string[]) ?? []);
      for (const [k, v] of Object.entries(props)) {
        const t = jsonSchemaToTypeBox(v);
        out[k] = required.has(k) ? t : Type.Optional(t);
      }
      return Type.Object(out);
    }
    default:
      return Type.Any();
  }
}

// ── MCP 客户端（stdio / HTTP 两种传输）─────────────────────────────────
//
// 🔧 v1.0.39 / plan 172 W1-3 —— 两个实现都搬到独立文件了：
//   · `mcp-stdio-client.ts`（`Bun.spawn` + 换行分隔 JSON-RPC 帧）
//   · `mcp-http-client.ts`（Streamable HTTP + SSE + session id）
// 原因：桥接已经撞 800 行硬门禁（coding-standards §1）⇒ 再加 HTTP 分派必过线。

// ── Registry loading ────────────────────────────────────────────────────
//
// v1.0.25-pi Stage 5a — cached registry reader. Previously every
// `session_start` re-read + re-parsed the JSON file (and the file is on
// a slow SMB-style share in dev mode, so each read was 10–50ms). The
// cache keys on (path, mtime, size) and is invalidated automatically
// when the file is edited.

interface RegistryCacheEntry {
  mtimeMs: number;
  size: number;
  servers: McpServerEntry[];
}

const _registryCache = new Map<string, RegistryCacheEntry>();

/**
 * 读单个注册表文件（带 (mtime, size) 缓存）。
 * 文件不存在 / 解析失败 ⇒ null（**不抛**，调用方决定怎么兜底）。
 */
function readRegistryFile(path: string): McpServerEntry[] | null {
  if (!existsSync(path)) return null;
  try {
    const stat = statSync(path);
    const cached = _registryCache.get(path);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.servers;
    }
    const raw = JSON.parse(readFileSync(path, "utf-8")) as McpRegistryFile;
    const servers = Array.isArray(raw.servers) ? raw.servers : [];
    _registryCache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, servers });
    return servers;
  } catch (e) {
    console.warn("[clawdao-mcp-bridge] failed to read registry at", path, e);
    return null;
  }
}

/**
 * **默认**候选清单（按优先级从低到高，靠后的覆盖靠前的同 id 条目）：
 *
 * ⭐ v1.0.37 / plan 163 —— 候选清单的**解析搬到了 `mcp-registry-locator.ts`**，
 *   这里不再自己拼路径。
 *
 *   为什么必须搬：旧写法把「随包发布的官方清单」写死成
 *   `dirname(import.meta.url) + "../../../web/data/mcpRegistry.json"`
 *   —— 那只对**源码形态**成立；桌面端 sidecar 跑的是 **`bin/launcher.js`
 *   （bun build 的单文件 bundle）** ⇒ `import.meta.url` 指向 `<包根>/bin/`
 *   ⇒ 旧路径算到 `<app>/web/data/...`（不存在）
 *   ⇒ **官方清单在 sidecar 侧一条都读不到**
 *   ⇒ 官方条目的 `runtimeFallback: "self"` 取不到
 *   ⇒ 直接 spawn 字面量 `bun` ⇒ 用户机器 PATH 上没 bun
 *   ⇒ `Executable not found in $PATH: "bun"`（真机 2026-12-01）。
 *
 *   修法：锚在**包根**（向上找 `manifest.json`）而不是锚在「模块目录」，
 *   ⇒ 源码形态 / bundle 形态 / npm 包形态**共用同一条**判据。
 *
 * @see ./mcp-registry-locator.ts
 */
function defaultRegistryCandidates(): string[] {
  return mcpRegistryCandidates();
}

/** Load MCP server registry from disk (no IPC needed — sidecar has FS access). */
export function loadMcpRegistry(overridePath?: string): McpServerEntry[] {
  // ⚠️ 显式覆盖（函数参数 / CLAWDAO_MCP_REGISTRY）= **完整替换**，
  //    只读这一个文件（保持旧契约：显式指定就别再合别的源）。
  const explicit = overridePath || process.env.CLAWDAO_MCP_REGISTRY;
  if (explicit) {
    const servers = readRegistryFile(explicit);
    if (servers) return servers;
    console.warn("[clawdao-mcp-bridge] explicit MCP registry not found:", explicit);
    return [];
  }

  // 默认：**合并**官方清单 + 用户清单（同 id 以靠后的为准 ⇒ 用户可覆盖官方条目）。
  const candidates = defaultRegistryCandidates();
  const merged = new Map<string, McpServerEntry>();
  for (const path of candidates) {
    const servers = readRegistryFile(path);
    if (!servers) continue;
    for (const entry of servers) {
      if (entry && typeof entry.id === "string" && entry.id.length > 0) {
        merged.set(entry.id, entry);
      }
    }
  }
  if (merged.size === 0) {
    console.warn("[clawdao-mcp-bridge] no MCP registry found in candidates:", candidates);
  }
  return [...merged.values()];
}

// ── AutoStart (Round-4 semantics, native to sidecar) ────────────────────

function isPluginNotFoundError(s: string): boolean {
  const lower = s.toLowerCase();
  return (
    lower.includes("plugin not found") ||
    lower.includes("plugins::mcp") ||
    lower.includes("not found in registry") ||
    lower.includes("server not running") ||
    lower.includes("is not running") ||
    lower.includes("server not registered")
  );
}

// ── Extension ──────────────────────────────────────────────────────────

/** Convert MCP tool name to Pi-safe tool name. Pi allows a-z 0-9 _. */
function mcpToolName(serverId: string, toolName: string): string {
  const safe = (s: string) => s.replace(/[^a-z0-9_]/g, "_");
  return `mcp__${safe(serverId)}__${safe(toolName)}`;
}

// Cast MCP `{type: string; text?: string}` content blocks to the
// SDK's strict `TextContent` shape. The MCP wire format uses generic
// strings; the Pi SDK requires `type: "text"` literal + `text: string`.
// v1.0.25-pi Stage 3 — TypeScript narrowed after SDK upgrade.
function asTextContent(blocks: Array<{ type: string; text?: string }> | undefined): TextContent[] {
  return (blocks ?? []).map((b) => ({ type: "text" as const, text: b.text ?? "" }));
}

function emptyTextContent(): TextContent[] {
  return [{ type: "text" as const, text: "" }];
}

// ── 传输分派（v1.0.39 / plan 172 W1-3）─────────────────────────────────
//
// ⭐ 旧代码有两处「只认 stdio」的判定（`registerServer` / `reloadMcpServers`）
//   ⇒ 非 stdio 条目被**静默跳过**（腾讯文档 / 企业微信文档永远起不来，界面零提示）。
// ⇒ 现在**一处**判定 + **一处**建 client（coding-standards §10 单一机制）。

/** 这个条目该走哪种传输（`null` ⇒ 不支持 / 信息不足）。 */
function transportOf(entry: McpServerEntry): "stdio" | "http" | null {
  const t = entry.transportType;
  if (t === "stdio") return "stdio";
  if (t === "http" || t === "streamable_http") return "http";
  // 没声明传输方式 ⇒ 按「有 command ⇒ stdio；有 url ⇒ http」推断。
  if (!t) return entry.command ? "stdio" : entry.url ? "http" : null;
  // `sse`（旧版 HTTP+SSE 传输）**未实现** ⇒ 如实报错，不静默跳过。
  return null;
}

/** 建 client 的结果。 */
type ClientCreation = { ok: true; client: McpClient } | { ok: false; error: string };

/**
 * 按传输建一个 client（**唯一**的实现点）。
 *
 * ⚠️ HTTP 传输的凭据**不落清单**：清单条目里只可能有 `${VAR}` 占位，
 *   真值由渲染侧经 `POST /api/mcp/env` 推进 `process.env` ⇒ 这里用 env 替换。
 */
function createMcpClient(entry: McpServerEntry, env: Record<string, string>): ClientCreation {
  const transport = transportOf(entry);
  if (!transport) {
    return {
      ok: false,
      error:
        `不支持的传输方式 "${entry.transportType ?? "未声明"}"` +
        `（当前实现了 stdio 与 http/streamable_http；旧版 sse 传输未实现）`,
    };
  }
  if (transport === "stdio") {
    if (!entry.command) return { ok: false, error: "stdio 传输缺少 command" };
    const command = resolveMcpCommand(entry, env);
    if (command !== entry.command) {
      console.log(
        `[clawdao-mcp-bridge] ${entry.id} 命令 "${entry.command}" 不在 PATH 上 ⇒ 改用 sidecar 自带运行时 ${command}`,
      );
    }
    return {
      ok: true,
      client: new StdioMcpClient(
        entry.id,
        command,
        (entry.defaultArgs ?? []).map((a) => substituteEnv(a, env)),
        env,
      ),
    };
  }
  if (!entry.url) return { ok: false, error: "http 传输缺少 url" };
  return {
    ok: true,
    client: new HttpMcpClient({
      serverId: entry.id,
      url: entry.url,
      headers: entry.headers,
      env,
      // ⭐ IO 超时只是**兜底**（比工具调用超时晚 5s）⇒ 超时文案永远由外层
      //   `callWithTimeout` 出（否则「server 卡死 vs 工具本身慢」会随机漂）。
      ioTimeoutMs: resolveMcpTimeoutMs(entry) + HTTP_IO_TIMEOUT_MARGIN_MS,
    }),
  };
}

/**
 * 这个 server 的 env 表。
 *
 * ⭐ **唯一**的实现点（原先在 `reloadMcpServers` 与 `registerServer` 各写了一遍）。
 *   渲染侧把 MCP 凭据存在 localStorage，sidecar 读不到 ⇒ 靠
 *   `CLAWDAO_MCP_ENV_<SERVERID>_<KEY>` 这个前缀透传过来。
 */
function buildServerEnv(entry: McpServerEntry): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
  };
  const prefix = `CLAWDAO_MCP_ENV_${entry.id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_`;
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith(prefix)) {
      env[k.slice(prefix.length)] = v ?? "";
    }
  }
  return env;
}

/**
 * 「这个 server 启用了吗」的**唯一**判定。
 *
 * 优先级：渲染侧推来的 `CLAWDAO_MCP_ENABLED_<ID>`（1/0）> 清单里的 `enabled` 字段。
 */
export function isServerEnabled(entry: McpServerEntry): boolean {
  const rendererEnabledKey = `CLAWDAO_MCP_ENABLED_${entry.id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
  const rendererEnabled = process.env[rendererEnabledKey];
  if (rendererEnabled === "1") return true;
  if (rendererEnabled === "0") return false;
  return entry.enabled !== false;
}

/** 从 `tools/list` 的结果里取出工具数组（形状不对 ⇒ 空数组，不抛）。 */
// 🔧 v1.0.39 —— readToolList / listToolsWithTimeout 已拆到 `mcp-tool-list.ts`
//   （桥接撞 800 行硬门禁）⇒ 这里只留接线。
import { readToolList, listToolsWithTimeout } from "./mcp-tool-list";

// ── module-level ready signal (exported for callers) ──────────────────────
//
// v1.0.10 round 7 — bridge tool registration is async (spawn subprocess +
// initialize handshake + tools/list roundtrip). Without awaiting it, the
// first LLM call races against tool availability: if the LLM call hits
// before registration completes, the LLM sees zero MCP tools and
// hallucinates fake tool names (e.g. `search_gitlab_projects`) wrapped in
// DSML text instead of structured tool_calls.
//
// Callers (`pi-runtime.ts` CEO/Employee prompt paths) MUST await
// `getMcpReady()` before invoking `session.prompt()` so the LLM sees the
// full tool catalog on turn one.
let _latestLoadAllPromise: Promise<void> = Promise.resolve();

export function getMcpReady(): Promise<void> {
  return _latestLoadAllPromise;
}

// v1.0.27-pi follow-up — module-level client map so `reloadMcpServers()`
// (called from launcher.ts on `POST /api/mcp/reload`) can pre-spawn
// stdio subprocesses for newly-enabled servers. The next `session_start`
// will then hit the `existing?.isAlive()` short-circuit in `registerServer`
// and skip the cold-spawn latency (which is dominant on first
// `npx -y @executeautomation/playwright-mcp-server` invocation: the
// npm tarball is ~50MB).
//
// We keep a single `clients` Map across reloads so the second
// `loadAll()` (the one triggered by `session_start`) sees alive clients
// and only does `pi.registerTool()` to expose them to the new session —
// the subprocess stays warm.
// ⚠️ 常驻子进程表由 `mcp-client-registry` 独占（v1.0.37 plan fix-08 拆出）。
//   这里保留一个 alias，是为了不改动下方所有 `_moduleClients.get/set` 调用点
//   —— alias 指向的**就是** registry 里那一张，不是副本。
const _moduleClients = mcpClients<McpClient>();

/**
 * v1.0.27-pi follow-up — spawn (but do NOT register) the stdio subprocess
 * for any enabled MCP server that isn't already alive in the module-level
 * `_moduleClients` Map. Idempotent.
 *
 * Used by the launcher `POST /api/mcp/reload` endpoint to pre-warm
 * subprocesses when the renderer toggles a server on (e.g. user pinned
 * a `browser-*` skill → renderer pushed `CLAWDAO_MCP_ENABLED_PLAYWRIGHT=1`
 * → renderer fires this endpoint → playwright subprocess starts
 * downloading in the background → user clicks send → session rebuilds
 * → `loadAll()` sees alive client and skips the spawn).
 *
 * The corresponding `pi.registerTool()` calls happen on the next
 * `session_start`, not here. There is no live `pi` API outside a
 * session_start callback, and the tools need to be bound to the
 * session that will actually call them.
 */
export async function reloadMcpServers(serverId?: string): Promise<{
  spawned: string[];
  alreadyAlive: string[];
  failed: string[];
  /** v1.0.39 —— 每个失败 server 的人话原因（渲染侧弹提示用，不再只 console.warn）。 */
  failedDetails: Record<string, string>;
}> {
  const servers = loadMcpRegistry();
  const enabled = servers
    .filter(isServerEnabled)
    .filter((s) => !!s.command || !!s.url)
    // v1.0.39 —— 指定 serverId 时只热启这一个（浏览器开关只关心 browser server，
    // 不该被别的 enabled server 的冷下载/卡死拖累）。
    .filter((s) => !serverId || s.id === serverId);

  const spawned: string[] = [];
  const alreadyAlive: string[] = [];
  const failed: string[] = [];
  const failedDetails: Record<string, string> = {};

  for (const entry of enabled) {
    const existing = _moduleClients.get(entry.id);
    if (existing?.isAlive()) {
      alreadyAlive.push(entry.id);
      continue;
    }
    const env = buildServerEnv(entry);
    // ⭐ v1.0.39 / plan 172 W1-3 —— **按传输分派**（HTTP 条目不再被静默跳过）。
    const created = createMcpClient(entry, env);
    if (!created.ok) {
      console.warn(`[clawdao-mcp-bridge] reload: ${entry.id} 无法启动：${created.error}`);
      failed.push(entry.id);
      failedDetails[entry.id] = created.error;
      continue;
    }
    const client = created.client;
    const init = await client.spawnAndInit();
    if (!init.ok) {
      console.warn(`[clawdao-mcp-bridge] reload: ${entry.id} 启动失败：${init.error}`);
      failed.push(entry.id);
      failedDetails[entry.id] = init.error;
      continue;
    }
    const listResult = await listToolsWithTimeout(entry, client);
    if (!listResult.ok) {
      console.warn(`[clawdao-mcp-bridge] reload: ${entry.id} tools/list failed: ${listResult.error}`);
      client.kill();
      failed.push(entry.id);
      failedDetails[entry.id] = listResult.error;
      continue;
    }
    _moduleClients.set(entry.id, client);
    spawned.push(entry.id);
    console.log(`[clawdao-mcp-bridge] reload: pre-spawned ${entry.id} (${readToolList(listResult.result).length} tools)`);
  }

  return { spawned, alreadyAlive, failed, failedDetails };
}

export default function clawdaoMcpBridgeExtension(pi: ExtensionAPI) {
  // Server-id → client + tools mapping. Keyed on serverId so re-discovery
  // replaces existing entries cleanly.
  //
  // v1.0.27-pi follow-up — alias to the module-level Map so `reloadMcpServers()`
  // pre-warmed entries are visible here. Previously this was a local Map,
  // which made preload + session_start use two disjoint client registries
  // and forced a re-spawn on every session_start.
  const clients = _moduleClients;

  // v1.0.25-pi Stage 5a — extracted from the registerServer loop so the
  // "skip if already running" branch can re-register the same tool
  // surface against a live client without re-spawning the subprocess.
  function buildMcpToolEntry(
    name: string,
    toolName: string,
    description: string,
    parameters: TSchema,
    entry: McpServerEntry,
    client: McpClient,
  ): Parameters<ExtensionAPI["registerTool"]>[0] {
    return {
      name,
      label: toolName,
      description,
      promptSnippet: `${entry.name_zh ?? entry.name ?? entry.id} · ${toolName}`,
      parameters,
      async execute(_toolCallId: string, params: unknown, signal: AbortSignal | undefined) {
        // ⭐ v1.0.39 / plan 172 W2-2 —— **真的用 signal**（以前 `_signal` 被丢掉）
        //   + **超时**（默认 30s，server 级可覆盖）。
        const timeoutMs = resolveMcpTimeoutMs(entry);
        const doCall = () =>
          callWithTimeout(
            client,
            "tools/call",
            { name: toolName, arguments: params },
            { timeoutMs, signal },
          );
        let r = await doCall();
        // AutoStart: server may have been killed. Re-spawn + retry once.
        if (!r.ok && r.kind === "error" && isPluginNotFoundError(r.error)) {
          client.kill();
          const reinit = await client.spawnAndInit();
          if (reinit.ok) r = await doCall();
        }
        if (!r.ok) {
          // ⭐ 超时文案要能区分「server 卡死」与「工具本身慢」，并给两条出路。
          const text =
            r.kind === "timeout"
              ? describeMcpTimeout({
                  serverId: entry.id,
                  toolName,
                  timeoutMs,
                  clientAlive: client.isAlive(),
                })
              : r.kind === "aborted"
                ? `调用被取消（用户中止 / 会话结束）：${name}`
                : r.error;
          return {
            content: [{ type: "text" as const, text: `[tool_error name=${name}] ${text}` }],
            details: { serverId: entry.id, toolName, error: text, kind: r.kind },
          };
        }
        const result = r.result as { content?: Array<{ type: string; text?: string }>; isError?: boolean };
        if (result.isError) {
          return {
            content: asTextContent(result.content),
            details: { isError: true, serverId: entry.id, toolName },
          };
        }
        return {
          content: asTextContent(result.content).length > 0 ? asTextContent(result.content) : emptyTextContent(),
          details: { serverId: entry.id, toolName },
        };
      },
    };
  }

  /**
   * 注册一个 server 的全部工具（含**只读/可写标注**）。
   *
   * ⭐ v1.0.39 / plan 172 W2-1 —— 读 MCP 的 `annotations.readOnlyHint`：
   *   声明了 `true` ⇒ 只读（不弹审批）；**没声明 ⇒ 按可写**（fail-closed，167 D2=A）。
   */
  function registerMcpTools(
    entry: McpServerEntry,
    client: McpClient,
    toolList: McpToolDescriptor[],
  ): number {
    let registered = 0;
    for (const tool of toolList) {
      const name = mcpToolName(entry.id, tool.name);
      const description = tool.description ?? `${entry.name_zh ?? entry.name ?? entry.id} ${tool.name}`;
      const parameters = jsonSchemaToTypeBox(tool.inputSchema);
      const readOnly = readOnlyHintOf(tool);
      registerMcpToolAccess(name, {
        serverId: entry.id,
        toolName: tool.name,
        readOnly,
        basis: accessBasis(readOnly),
      });
      pi.registerTool(buildMcpToolEntry(name, tool.name, description, parameters, entry, client));
      registered++;
    }
    return registered;
  }

  /** Spawn + initialize + register tools for one server. */
  async function registerServer(
    entry: McpServerEntry,
  ): Promise<{ registered: number; failed: boolean; error?: string }> {
    // v1.0.25-pi Stage 5a — skip if this server is already registered AND
    // its subprocess is still alive. Previously every `session_start`
    // killed all subprocesses and re-spawned from scratch (~500ms each
    // plus the initialize handshake). Now sessions are sticky: a new
    // session inherits the live client from the previous one and just
    // calls pi.registerTool() for the tool surface it needs.
    const existing = clients.get(entry.id);
    if (existing?.isAlive()) {
      const tools = await listToolsWithTimeout(entry, existing);
      if (tools.ok) {
        const toolList = readToolList(tools.result);
        // ⭐ 重新注册前先清掉旧标注（server 可能改了 readOnlyHint ⇒ 判定不能漂）。
        clearMcpToolAccessForServer(entry.id);
        return { registered: registerMcpTools(entry, existing, toolList), failed: false };
      }
      // tools/list failed — fall through to a fresh spawn
      existing.kill();
      clients.delete(entry.id);
    }
    const env = buildServerEnv(entry);
    // ⭐ v1.0.39 / plan 172 W1-3 —— **按传输分派**（HTTP 条目不再被静默跳过）。
    const created = createMcpClient(entry, env);
    if (!created.ok) {
      console.warn(`[clawdao-mcp-bridge] ${entry.id} 无法启动：${created.error}`);
      return { registered: 0, failed: true, error: created.error };
    }
    const client = created.client;

    const init = await client.spawnAndInit();
    if (!init.ok) {
      console.warn(`[clawdao-mcp-bridge] ${entry.id} 启动失败：${init.error}`);
      return { registered: 0, failed: true, error: init.error };
    }

    const listResult = await listToolsWithTimeout(entry, client);
    if (!listResult.ok) {
      console.warn(`[clawdao-mcp-bridge] ${entry.id} tools/list failed: ${listResult.error}`);
      client.kill();
      return { registered: 0, failed: true, error: listResult.error };
    }

    const toolList = readToolList(listResult.result);
    clearMcpToolAccessForServer(entry.id);
    const registered = registerMcpTools(entry, client, toolList);
    clients.set(entry.id, client);
    return { registered, failed: false };
  }

  /** Discover + register all enabled servers. Called on session_start. */
  async function loadAll(): Promise<void> {
    const servers = loadMcpRegistry();
    // ⭐ 判定口径与 `reloadMcpServers` 共用一处（`isServerEnabled`）。
    const enabled = servers.filter(isServerEnabled).filter((s) => !!s.command || !!s.url);
    let totalRegistered = 0;
    let failed = 0;
    for (const entry of enabled) {
      try {
        const r = await registerServer(entry);
        totalRegistered += r.registered;
        if (r.failed) failed++;
      } catch (e) {
        console.warn(`[clawdao-mcp-bridge] ${entry.id} threw:`, e);
        failed++;
      }
    }
    console.log(
      `[clawdao-mcp-bridge] registered ${totalRegistered} MCP tools from ${enabled.length - failed}/${enabled.length} servers`,
    );
  }


  pi.on("session_start", () => {
    // v1.0.10 round 7 — publish the loadAll promise so external callers
    // (pi-runtime.ts CEO/Employee prompt paths) can await it before
    // invoking `session.prompt()`. Without this, the LLM call races
    // against tool registration and the model hallucinates fake tool
    // names wrapped in DSML text.
    _latestLoadAllPromise = loadAll().catch((e) => {
      console.warn("[clawdao-mcp-bridge] loadAll failed:", e);
    });
  });
}

// ── Standalone helpers (exported for unit testing) ─────────────────────

export const __test__ = {
  jsonSchemaToTypeBox,
  mcpToolName,
  isPluginNotFoundError,
  substituteEnv,
  loadMcpRegistry,
  selfRuntimePath,
  findExecutableOnPath,
  resolveMcpCommand,
  // ⭐ v1.0.39 / plan 172 W1-3 —— 传输分派（守卫：非 stdio 条目真的被启动）。
  transportOf,
  createMcpClient,
  isServerEnabled,
  buildServerEnv,
  /**
   * 🔧 2026-11-27（plan fix-08）：暴露**常驻子进程表**给测试。
   *
   * 为什么要暴露：`killMcpServer()` 的全部意义就是「把某个 server 的常驻子进程杀掉」，
   * 而那个子进程是**模块私有**的（`_moduleClients`）⇒ 不暴露就没法造出
   * 「有一个活着的 server」这个前置状态 ⇒ `killMcpServer` 只能被测成「永远返回 false」
   * ——那是一条恒绿的空断言。
   *
   * ⚠️ 暴露的是 **Map 本体**（不是包装函数）⇒ 测试可以 set/delete，
   *   与生产代码操作的是**同一个**容器 ⇒ 测的就是真东西。
   */
  _moduleClients,
};
