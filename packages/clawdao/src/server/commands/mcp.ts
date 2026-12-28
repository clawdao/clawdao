/**
 * `mcp_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 覆盖 8 条命令：`mcp_start_server` / `mcp_stop_server` / `mcp_list_servers` /
 * `mcp_is_running` / `mcp_initialize_server` / `mcp_list_tools` /
 * `mcp_call_tool` / `mcp_substitute_env`。
 *
 * ## ⭐ 复用 sidecar 已有的 stdio JSON-RPC 客户端
 *
 * `extensions/clawdao-mcp-bridge.ts` 里的 `StdioMcpClient` 已经实现了
 * **stdio JSON-RPC**（spawn 子进程 + 换行分隔的帧 + `initialize` + 通知）。
 * ⇒ 这里**复用**它，**不重写第二套**（同一协议两套实现 = 未来的分叉）。
 *
 * ## 契约逐字对齐 Rust `plugins/mcp.rs`
 *
 * - `InitializeResult`：**snake_case**（`protocol_version` / `server_info`）
 * - `ToolDefinition`：`input_schema` 被**显式 rename** 成 `inputSchema` ⭐
 * - `mcp_call_tool` 返回**原始 JSON 值**（不是结构体）
 * - `mcp_substitute_env` 同时替换 `${KEY}` 与 `$KEY` 两种写法
 * ## ⭐⭐ 常驻子进程表只有一份（plan 167 W2-4 / M8）
 *
 * 2026-12-07 之前这里**自己有一张** `servers` Map，与
 * `extensions/mcp-client-registry.ts` 的 `clients` **并存** ⇒ 同一个 server 可能被
 * spawn 两份（命令路径起一份、桥接路径起一份），两边各自以为自己是唯一真值：
 * `mcp_list_servers` 看不到桥接起的、`killMcpServer` 杀不掉命令起的。
 * ⇒ 现在**只认 `mcp-client-registry`**（bridge 与本文件共用同一张表）。
 *
 * 顺带补上桥接侧早就有、命令侧缺的**重复 spawn 守卫**：id 已活着 ⇒ 直接报错，
 * 不再静默起第二个进程（老进程会泄漏，且 env 固定在 spawn 那一刻）。
 */

import { StdioMcpClient, loadMcpRegistry, resolveMcpCommand } from '../extensions/clawdao-mcp-bridge';
import {
  deleteMcpClient,
  getMcpClient,
  mcpClients,
  setMcpClient,
} from '../extensions/mcp-client-registry';

/* ------------------------------------------------------------------ 类型 */

/** Rust `InitializeResult`（snake_case）。 */
export interface McpInitializeResult {
  protocol_version: string;
  capabilities: { tools?: unknown; resources?: unknown; prompts?: unknown };
  server_info: { name: string; version: string };
}

/** Rust `ToolDefinition`（`input_schema` 被 rename 成 `inputSchema`）。 */
export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: unknown;
}

/* ------------------------------------------------------------- 内部状态 */

/**
 * 取一个运行中的服务器（不在 ⇒ 抛错，与 Rust 的 `send_request` 一致）。
 *
 * ⭐ 读的是**共享注册表**（`extensions/mcp-client-registry.ts`）—— 全仓唯一一份
 * 常驻子进程表，桥接侧读的是同一张。
 */
function requireServer(id: string): StdioMcpClient {
  const client = getMcpClient<StdioMcpClient>(id);
  if (!client) throw new Error(`MCP server not found: ${id}`);
  return client;
}

/** 发一个 JSON-RPC 请求并把失败转成异常（Rust 的 `send_request` 同款）。 */
async function sendRequest(
  client: StdioMcpClient,
  method: string,
  params?: unknown,
): Promise<unknown> {
  const r = await client.request(method, params);
  if (!r.ok) throw new Error(r.error);
  return r.result;
}

/* ------------------------------------------------------------ 命令实现 */

/** `mcp_start_server` —— 启动一个 stdio MCP 服务器。 */
export async function mcpStartServer(args: Record<string, unknown>): Promise<void> {
  const id = String(args.id ?? '');
  const command = String(args.command ?? '');
  const argsList = Array.isArray(args.args) ? (args.args as string[]) : [];
  const env = (args.env ?? {}) as Record<string, string>;

  // ⭐ plan 167 W2-4 —— 重复 spawn 守卫（桥接侧 `existing?.isAlive()` 早就有）。
  //   没有它：同 id 再 start 一次 ⇒ 共享表被覆盖，**老进程泄漏**（永远没人杀它），
  //   而 env 在 spawn 那一刻就固定了 ⇒ 用户改了 env 也白改。
  //   已死（`isAlive() === false`）⇒ 允许重启（先摘掉僵尸记录）。
  const existing = getMcpClient<StdioMcpClient>(id);
  if (existing) {
    if (existing.isAlive()) {
      throw new Error(
        `MCP server already running: ${id}（先 mcp_stop_server 再启动；` +
          '否则老进程会泄漏，且它的 env 不会更新）',
      );
    }
    deleteMcpClient(id);
  }

  // v1.0.37 —— **免 Node 路线**：官方条目可以声明 `runtimeFallback: "self"`。
  // 安装时前端只把 command（"bun"）传过来，而用户的 PATH 上可能根本没有 bun
  // ⇒ 这里回查官方清单，按条目的回落策略解析出真正要 spawn 的可执行文件
  //    （PATH 上没有 ⇒ 用 sidecar 自带的 bun）。
  const entry = loadMcpRegistry().find((e) => e.id === id);
  const resolved = entry
    ? resolveMcpCommand({ ...entry, command }, { PATH: process.env.PATH ?? '', ...env })
    : command;
  if (resolved !== command) {
    console.log(
      `[mcp] ${id}: 命令 "${command}" 不在 PATH 上 ⇒ 改用 sidecar 自带运行时 ${resolved}`,
    );
  }

  const client = new StdioMcpClient(id, resolved, argsList, env);
  const r = await client.spawnAndInit();
  if (!r.ok) throw new Error(r.error);
  setMcpClient(id, client);
}

/** `mcp_stop_server` —— 停掉一个服务器。 */
export function mcpStopServer(args: Record<string, unknown>): void {
  const id = String(args.id ?? '');
  const client = requireServer(id);
  client.kill();
  deleteMcpClient(id);
}

/** `mcp_list_servers` —— 运行中的服务器 id 列表（含桥接侧起的）。 */
export function mcpListServers(): string[] {
  return [...mcpClients<StdioMcpClient>().keys()];
}

/** `mcp_is_running` —— 某个服务器是否还活着。 */
export function mcpIsRunning(args: Record<string, unknown>): boolean {
  const client = getMcpClient<StdioMcpClient>(String(args.id ?? ''));
  return client ? client.isAlive() : false;
}

/** `mcp_initialize_server` —— 返回 initialize 结果（snake_case 形状）。 */
export function mcpInitializeServer(args: Record<string, unknown>): McpInitializeResult {
  const client = requireServer(String(args.id ?? ''));
  const raw = (client.initializeResult() ?? {}) as Record<string, unknown>;
  const caps = (raw.capabilities ?? {}) as Record<string, unknown>;
  const info = (raw.serverInfo ?? {}) as Record<string, unknown>;
  return {
    protocol_version: String(raw.protocolVersion ?? ''),
    capabilities: {
      tools: caps.tools ?? null,
      resources: caps.resources ?? null,
      prompts: caps.prompts ?? null,
    },
    server_info: {
      name: String(info.name ?? ''),
      version: String(info.version ?? ''),
    },
  };
}

/** `mcp_list_tools` —— 列出服务器的工具。 */
export async function mcpListTools(args: Record<string, unknown>): Promise<McpToolDefinition[]> {
  const client = requireServer(String(args.id ?? ''));
  const result = await sendRequest(client, 'tools/list', {});
  const tools = (result as { tools?: unknown })?.tools;
  if (!Array.isArray(tools)) {
    throw new Error('Failed to parse tools list: 结果里没有 tools 数组');
  }
  return tools.map((t) => {
    const tool = (t ?? {}) as Record<string, unknown>;
    return {
      name: String(tool.name ?? ''),
      description: String(tool.description ?? ''),
      // ⭐ Rust 侧 `input_schema` 被 serde rename 成 `inputSchema`
      inputSchema: tool.inputSchema ?? tool.input_schema ?? null,
    };
  });
}

/** `mcp_call_tool` —— 调用工具，返回**原始 JSON 值**。 */
export async function mcpCallTool(args: Record<string, unknown>): Promise<unknown> {
  const client = requireServer(String(args.id ?? ''));
  const toolName = String(args.toolName ?? args.tool_name ?? '');
  const toolArgs = args.arguments ?? {};
  return sendRequest(client, 'tools/call', { name: toolName, arguments: toolArgs });
}

/**
 * `mcp_substitute_env` —— 把 `${KEY}` / `$KEY` 换成 env 里的值。
 *
 * ⚠️ 与 Rust 的**唯一差别**：Rust 遍历 `HashMap`（**顺序随机**）⇒
 * 当 env 里同时有 `A` 与 `AB` 时，`$AB` 可能被先替换成 `$` + `B`。
 * 这里按**插入顺序**替换（确定）⇒ 结果更稳定，但**不是**逐字等价。
 */
export function mcpSubstituteEnv(args: Record<string, unknown>): string {
  const text = String(args.text ?? '');
  const env = (args.env ?? {}) as Record<string, string>;
  let result = text;
  for (const [key, value] of Object.entries(env)) {
    result = result.split(`\${${key}}`).join(value);
    result = result.split(`$${key}`).join(value);
  }
  return result;
}

/** Test-only：清掉所有运行中的服务器（避免测试之间串味）。 */
export function __resetMcpServersForTests(): void {
  for (const client of mcpClients<StdioMcpClient>().values()) {
    try {
      client.kill();
    } catch {
      /* ignore */
    }
  }
  // ⚠️ 清的是**共享注册表** ⇒ 桥接侧起的 server 也会被清掉（测试隔离需要）。
  mcpClients().clear();
}
