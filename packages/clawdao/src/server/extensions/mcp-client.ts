/**
 * `extensions/mcp-client.ts` —— v1.0.39 / plan 172 W1-3：
 * **MCP 客户端的公共契约**（stdio 与 HTTP 两种传输共用）。
 *
 * ── 为什么要有这个文件 ────────────────────────────────────────────────────
 *
 * 桥接（`clawdao-mcp-bridge.ts`）与命令层（`commands/mcp.ts`）都要拿
 * 「一个 MCP server 的客户端」来发 `tools/list` / `tools/call`。
 * 在只有 stdio 的时候，类型直接写死 `StdioMcpClient` 就够了；
 * ⛔ 但 plan 172 W1-3 加了 **HTTP / streamable_http 传输**之后，
 * 两边就都变成了「要一个**能发 JSON-RPC**的东西」
 * ⇒ 公共契约必须**单独抽出来**（coding-standards §10 单一机制：
 * 同一份「客户端能力清单」不许在两处各写一遍）。
 *
 * ⚠️ 这里**只放类型 + 纯函数**，不放实现
 *   （stdio 实现在 `mcp-stdio-client.ts`，HTTP 实现在 `mcp-http-client.ts`）。
 *
 * @module server/extensions/mcp-client
 */

/** JSON-RPC 2.0 请求（我们自己发出去的形状）。 */
export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: unknown;
}

/** JSON-RPC 2.0 响应（对方回的形状）。 */
export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** 一次 JSON-RPC 请求的结果（**不抛** ⇒ 调用方决定怎么报错）。 */
export type McpRequestResult =
  | { ok: true; result: unknown }
  | { ok: false; error: string };

/**
 * MCP `tools/list` 里的一个工具描述。
 *
 * ⭐ `annotations` 是 **MCP 规范里的工具注解**（`readOnlyHint` / `destructiveHint` /
 * `idempotentHint` / `openWorldHint`）—— 桥接**必须**读它
 * ⇒ 只读工具不必弹审批、可写工具必须弹（plan 172 W2-1 / 167 D2=A fail-closed）。
 */
export interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
    [key: string]: unknown;
  };
}

/**
 * 一个 MCP server 客户端的**公共能力**。
 *
 * ⭐ 这四个方法就是桥接与命令层用到的**全部**能力
 *   ⇒ 新增传输（stdio / HTTP / 将来whatever）只要满足这个契约就能接进来。
 */
export interface McpClient {
  /** server id（工具名 `mcp__<serverId>__<tool>` 里的那一段）。 */
  readonly serverId: string;
  /**
   * **建立连接并完成 `initialize` 握手**。
   *
   * ⚠️ 名字沿用 stdio 的 `spawnAndInit`（历史导出面）⇒ HTTP 侧是「连接」而不是「起进程」。
   */
  spawnAndInit(): Promise<{ ok: true; info: unknown } | { ok: false; error: string }>;
  /** 发一个 JSON-RPC 请求并等响应（**不抛** ⇒ 失败走 `{ ok:false, error }`）。 */
  request(method: string, params?: unknown): Promise<McpRequestResult>;
  /** 完整的 `initialize` 结果（`protocolVersion` / `capabilities` / `serverInfo`）。 */
  initializeResult(): unknown;
  /** 客户端是否还「活着」（进程在 / 会话有效）。 */
  isAlive(): boolean;
  /** 关闭（杀子进程 / 作废会话 / 断开流）。 */
  kill(): void;
}
