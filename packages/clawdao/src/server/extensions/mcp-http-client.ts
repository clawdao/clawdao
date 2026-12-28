/**
 * `extensions/mcp-http-client.ts` —— v1.0.39 / plan 172 W1-3：
 * **MCP over Streamable HTTP** 的客户端。
 *
 * ── 为什么必须新写（不能复用渲染侧的 `MCPHTTPClient`）────────────────────
 *
 * `packages/web/src/services/adapters/mcp.ts` 里那个 `MCPHTTPClient`
 * **不是 MCP 协议**：它 `fetch ${baseUrl}/tools` / `fetch ${baseUrl}/tools/${name}`
 * —— 那是一套**伪 REST**（自己发明的接口），跟 MCP 的 JSON-RPC 语义无关。
 * ⛔ 拿它凑数 = 装出一个「握手成功、工具数 0」的假象（plan 172 §1 E4 已证伪）。
 *
 * ── 这里实现的协议面（MCP Streamable HTTP）──────────────────────────────
 *
 * · `POST <url>`，body = JSON-RPC 2.0 请求
 * · 请求头：`content-type: application/json`、
 *   `accept: application/json, text/event-stream`
 * · 响应有两种形态：
 *   ① `application/json` —— 单个 JSON-RPC 响应
 *   ② `text/event-stream` —— SSE 流，事件里带 `data: <json-rpc>`
 * · **会话**：server 可能在 `initialize` 的响应头里回 `mcp-session-id`
 *   ⇒ 之后每个请求都要带上它；server 返回 404（会话失效）时**重建会话并重试一次**
 * · `notifications/initialized` 是**通知**（没有 id）⇒ server 回 202/空体即可
 *
 * ⚠️ **协议版本**：stdio 侧沿用 `2024-11-05`（既有行为，不动）；
 *   HTTP 侧用 `2025-06-18`（Streamable HTTP 引入后的版本），
 *   并在 server 回了它自己的版本之后，**按 server 的版本**发 `mcp-protocol-version` 头。
 *
 * @module server/extensions/mcp-http-client
 */

import type { JsonRpcResponse, McpClient, McpRequestResult } from './mcp-client';

/** Streamable HTTP 的默认协议版本。 */
export const HTTP_MCP_PROTOCOL_VERSION = '2025-06-18';

/** 单次 HTTP 请求的默认 IO 超时（毫秒）—— 与工具调用超时（30s）同量级。 */
const DEFAULT_HTTP_TIMEOUT_MS = 30_000;

/**
 * IO 超时比「工具调用超时」多留的余量（毫秒）。
 *
 * ⭐ **为什么要有余量**：工具调用的超时由**外层** `callWithTimeout` 判定
 *   （它才能给出「server 卡死 vs 工具本身慢」的人话文案）；
 *   若 IO 超时与它**同时**触发 ⇒ 谁先返回全看调度 ⇒ 文案会随机漂。
 * ⇒ IO 超时只当**兜底**（防握手把整轮挂死），比工具超时晚 5 秒。
 */
export const HTTP_IO_TIMEOUT_MARGIN_MS = 5_000;

/** 错误正文最多保留多少字符（防止把整个 HTML 错误页塞进提示词）。 */
const MAX_ERROR_BODY_CHARS = 600;

export interface HttpMcpClientOptions {
  serverId: string;
  /** MCP server 的 URL（`${VAR}` 会被 env 替换）。 */
  url: string;
  /** 自定义请求头（`${VAR}` 会被 env 替换；**凭据不落清单**，值由 env 推入）。 */
  headers?: Record<string, string>;
  /** `${VAR}` 替换用的环境变量表。 */
  env?: Record<string, string>;
  /** 单次 HTTP 请求的 **IO 超时**（毫秒）；只当兜底（工具调用超时由外层判定）。 */
  ioTimeoutMs?: number;
}

/** 把 `${VAR}` / `$VAR` 换成 env 里的值（找不到就原样留着）。 */
function substitute(value: string, env: Record<string, string>): string {
  return value
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, k: string) => env[k] ?? m)
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, k: string) => env[k] ?? m);
}

/**
 * MCP over Streamable HTTP 的客户端。
 *
 * ⭐ 与 `StdioMcpClient` 同形（都实现 `McpClient`）⇒ 桥接可以按传输分派，
 *   常驻 client 表（`mcp-client-registry.ts`）也能同时装两种。
 */
export class HttpMcpClient implements McpClient {
  private sessionId: string | null = null;
  /** server 在 initialize 里回自己的协议版本（后续请求按它发头）。 */
  private negotiatedProtocol: string | null = null;
  private initResult: unknown = null;
  private connected = false;
  private nextId = 1;
  /** 被 kill 之后不再接受请求。 */
  private killed = false;

  constructor(private readonly opts: HttpMcpClientOptions) {}

  get serverId(): string {
    return this.opts.serverId;
  }

  /** 当前会话 id（没有 ⇒ 还没握手成功）。 */
  getSessionId(): string | null {
    return this.sessionId;
  }

  /**
   * 握手：`initialize` + `notifications/initialized`。
   *
   * 与 stdio 的 `spawnAndInit()` 同名同形 ⇒ 桥接的分派代码可以统一处理。
   */
  async spawnAndInit(): Promise<{ ok: true; info: unknown } | { ok: false; error: string }> {
    this.killed = false;
    const res = await this.request('initialize', {
      protocolVersion: HTTP_MCP_PROTOCOL_VERSION,
      capabilities: { sampling: {}, roots: {} },
      clientInfo: { name: 'clawdao-mcp-bridge', version: '1.0.0' },
    });
    if (!res.ok) {
      this.connected = false;
      return { ok: false, error: res.error };
    }
    const raw = (res.result ?? {}) as { protocolVersion?: string; serverInfo?: unknown };
    this.negotiatedProtocol = typeof raw.protocolVersion === 'string' ? raw.protocolVersion : null;
    this.initResult = res.result ?? null;

    // 通知（无 id）⇒ server 回 202/空体即可；失败不致命（部分 server 不实现）。
    const notified = await this.notify('notifications/initialized');
    if (!notified.ok) {
      console.warn(`[mcp-http-client] ${this.opts.serverId} notifications/initialized 失败：${notified.error}`);
    }
    this.connected = true;
    return { ok: true, info: raw.serverInfo };
  }

  initializeResult(): unknown {
    return this.initResult;
  }

  isAlive(): boolean {
    return this.connected && !this.killed;
  }

  kill(): void {
    this.killed = true;
    this.connected = false;
    this.sessionId = null;
  }

  /**
   * 发一个 JSON-RPC 请求。
   *
   * ⭐ **会话失效自动重建**：server 回 404（会话没了）⇒ 重新 `initialize` 拿新
   *   session id ⇒ **重试一次**（MCP 规范要求客户端能自愈）。
   */
  async request(method: string, params?: unknown): Promise<McpRequestResult> {
    if (this.killed) return { ok: false, error: 'client killed' };

    const id = this.nextId++;
    const body = { jsonrpc: '2.0' as const, id, method, params };

    let res = await this.postJsonRpc(body, id);
    if (!res.ok && res.sessionExpired) {
      // 会话失效 ⇒ 重建会话后重试一次。
      this.sessionId = null;
      const reinit = await this.spawnAndInit();
      if (!reinit.ok) {
        return { ok: false, error: `会话失效且重建失败：${reinit.error}` };
      }
      res = await this.postJsonRpc(body, id);
    }
    if (!res.ok) return { ok: false, error: res.error };
    const payload = res.response;
    if (!payload) return { ok: false, error: '服务器没有返回 JSON-RPC 响应' };
    if (payload.error) {
      return { ok: false, error: `${payload.error.code}: ${payload.error.message}` };
    }
    return { ok: true, result: payload.result };
  }

  // ── 内部实现 ──────────────────────────────────────────────────────────

  /** 发一个**通知**（没有 id ⇒ 不等响应）。 */
  private async notify(method: string, params?: unknown): Promise<McpRequestResult> {
    const body = { jsonrpc: '2.0' as const, method, params };
    const res = await this.postJsonRpc(body);
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true, result: null };
  }

  private buildHeaders(): Record<string, string> {
    const env = this.opts.env ?? {};
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    for (const [k, v] of Object.entries(this.opts.headers ?? {})) {
      headers[k] = substitute(v, env);
    }
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    if (this.negotiatedProtocol) headers['mcp-protocol-version'] = this.negotiatedProtocol;
    return headers;
  }

  private async postJsonRpc(
    body: unknown,
    expectedId?: number,
  ): Promise<
    | { ok: true; response: JsonRpcResponse | null }
    | { ok: false; error: string; sessionExpired: boolean }
  > {
    const url = substitute(this.opts.url, this.opts.env ?? {});
    const timeoutMs = this.opts.ioTimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      // 会话 id（server 可能只在 initialize 时给，但每次都收一遍更稳）。
      const sid = res.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const sessionExpired = res.status === 404 && !!this.sessionId;
        return {
          ok: false,
          sessionExpired,
          error: `HTTP ${res.status} ${res.statusText || ''}`.trim() +
            (text ? ` — ${text.slice(0, MAX_ERROR_BODY_CHARS)}` : ''),
        };
      }

      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (contentType.includes('text/event-stream')) {
        const payload = await this.readSseResponse(res, timeoutMs, expectedId);
        if (!payload) {
          return {
            ok: false,
            sessionExpired: false,
            error: expectedId === undefined
              ? 'SSE 响应里没有 JSON-RPC 响应'
              : `SSE 响应里没有 id=${expectedId} 的 JSON-RPC 响应`,
          };
        }
        return { ok: true, response: payload };
      }

      const text = await res.text().catch(() => '');
      if (!text.trim()) return { ok: true, response: null }; // 通知的 202 空体
      try {
        return { ok: true, response: JSON.parse(text) as JsonRpcResponse };
      } catch {
        return {
          ok: false,
          sessionExpired: false,
          error: `响应不是合法 JSON：${text.slice(0, MAX_ERROR_BODY_CHARS)}`,
        };
      }
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      if (err.name === 'AbortError') {
        return { ok: false, sessionExpired: false, error: `HTTP 请求超时（${timeoutMs}ms）` };
      }
      return { ok: false, sessionExpired: false, error: err.message };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 读 SSE 响应流，取出**属于本次请求 id** 的那条 JSON-RPC 响应。
   *
   * SSE 帧格式：`event: message\ndata: {...}\n\n`（data 可多行）。
   */
  private async readSseResponse(
    res: Response,
    timeoutMs: number,
    expectedId?: number,
  ): Promise<JsonRpcResponse | null> {
    const body = res.body;
    if (!body) return null;
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const deadline = Date.now() + timeoutMs;
    try {
      for (;;) {
        if (Date.now() > deadline) return null;
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sep: number;
        while ((sep = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          const parsed = parseSseFrame(frame);
          // ⭐ 只认**属于本次请求**的那一条（流里可能夹着 server 主动发的通知）。
          if (parsed && (expectedId === undefined || parsed.id === expectedId)) return parsed;
        }
      }
      // 流结束了 ⇒ 最后一段可能没有以 \n\n 收尾。
      const tail = parseSseFrame(buffer);
      if (tail && (expectedId === undefined || tail.id === expectedId)) return tail;
      return null;
    } finally {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
    }
  }
}

/** 解析一帧 SSE（`event:` / `data:` 行）⇒ JSON-RPC 响应。 */
export function parseSseFrame(frame: string): JsonRpcResponse | null {
  const dataLines: string[] = [];
  for (const rawLine of frame.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith(':')) continue; // 注释 / 心跳
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  const payload = dataLines.join('\n');
  try {
    return JSON.parse(payload) as JsonRpcResponse;
  } catch {
    return null;
  }
}
