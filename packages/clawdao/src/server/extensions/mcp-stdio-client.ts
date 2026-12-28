/**
 * `extensions/mcp-stdio-client.ts` —— v1.0.39 / plan 172 W1-3：
 * **stdio 传输**的 MCP 客户端（`Bun.spawn` + 换行分隔的 JSON-RPC 帧）。
 *
 * ── 为什么从 `clawdao-mcp-bridge.ts` 拆出来 ─────────────────────────────
 *
 * ① v1.0.37 / plan fix-08 已经因为 800 行硬门禁拆过一次（`mcp-client-registry.ts`），
 *    plan 172 W1-3 又要往桥接里塞 HTTP 分派 + 超时 + 只读标注
 *    ⇒ 不拆就**必过 800 行硬阻断**（coding-standards §1）。
 * ② 「stdio 传输怎么跑」与「MCP 协议怎么用（工具注册 / 审批 / 提示词）」是**两层职责**
 *    ⇒ 混在一起 ⇒ 每动一次协议层都要在进程管理层动刀。
 *
 * ⚠️ **行为零变化**：本文件是从桥接里**原样搬过来的**（plan 172 §3 断点 3 之外的必要重构）。
 *    桥接仍然 `export { StdioMcpClient }`（re-export）⇒ 既有调用方
 *    （`commands/mcp.ts` / 测试）**零改动**。
 *
 * @module server/extensions/mcp-stdio-client
 */

import type { JsonRpcRequest, JsonRpcResponse, McpClient, McpRequestResult } from './mcp-client';

/**
 * v1.0.39 浏览器操控排查 —— initialize 默认超时。
 *
 * 真机复现（2026-12-17）：`npx -y @modelcontextprotocol/server-gitlab` 冷启动
 * 要走网络下载，25s+ 不回应 initialize；旧实现 `request()` 无超时、子进程退出
 * 也不 reject pending ⇒ `spawnAndInit()` 永久挂起 ⇒ `reloadMcpServers()` /
 * `loadAll()` / `getMcpReady()` 整条链卡死（员工回合「没有响应」）。
 *
 * 120s 而不是 30s：`bun x --bun @executeautomation/playwright-mcp-server` 首次
 * 冷下载实测 ~86s（缓存后 ~170ms）—— 太短会把合法的首次安装误杀。
 */
export const DEFAULT_MCP_INIT_TIMEOUT_MS = 120_000;

/** stderr 尾巴保留长度（诊断用，别把整个日志堆在内存里）。 */
const STDERR_TAIL_LIMIT = 4000;

/** Manages a single MCP stdio server subprocess + JSON-RPC client. */
export class StdioMcpClient implements McpClient {
  // `proc.stdin` is typed `number | FileSink | null`; for stdio servers
  // we always spawn with `stdin: "pipe"` so it resolves to a FileSink
  // whose `.write(string | Uint8Array)` exists. Narrowing at the call
  // site (lines 240 / 253) keeps the rest of the class API-neutral.
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private pending = new Map<number, (r: JsonRpcResponse) => void>();
  private buffer = "";
  private nextId = 1;
  private capabilities: unknown = null;
  private serverInfo: unknown = null;
  /** ⭐ 完整的 initialize 结果（plan 076 W3：`mcp_initialize_server` 要返回它）。 */
  private initResult: unknown = null;
  /** v1.0.39 —— stderr 尾巴：子进程退出/超时时拼进错误信息，让失败可见可诊断。 */
  private stderrTail = '';
  private readonly initTimeoutMs: number;

  constructor(
    readonly serverId: string,
    readonly command: string,
    readonly args: string[],
    readonly env: Record<string, string>,
    opts?: { initTimeoutMs?: number },
  ) {
    this.initTimeoutMs = opts?.initTimeoutMs ?? DEFAULT_MCP_INIT_TIMEOUT_MS;
  }

  /** Spawn the subprocess, perform `initialize`, return when ready. */
  async spawnAndInit(): Promise<{ ok: true; info: unknown } | { ok: false; error: string }> {
    try {
      this.proc = Bun.spawn({
        cmd: [this.command, ...this.args],
        env: { ...process.env, ...this.env },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }

    // v1.0.39 —— stderr 必须持续抽干：旧实现 stderr:"pipe" 却从不读，
    // 子进程（npx 进度条等）写满管道缓冲区后会**被背压阻塞**，同样表现为挂死。
    const stderrReader = (this.proc.stderr as ReadableStream<Uint8Array>).getReader();
    const stderrDecoder = new TextDecoder();
    const pumpStderr = async () => {
      try {
        for (;;) {
          const { value, done } = await stderrReader.read();
          if (done) break;
          this.stderrTail = (this.stderrTail + stderrDecoder.decode(value, { stream: true })).slice(-STDERR_TAIL_LIMIT);
        }
      } catch {
        /* stderr closed */
      }
    };
    void pumpStderr();

    // v1.0.39 —— 子进程退出时 reject 所有 pending：旧实现只在 kill() 里手动
    // reject，子进程自己退出（如 Electron 单实例转发后立即 exit）时 pending
    // 永不 settle ⇒ spawnAndInit 永久挂起。
    const proc = this.proc;
    void proc.exited.then((exitCode) => {
      if (this.proc !== proc) return; // 已被 kill()/重启替换
      const tail = this.stderrTail.trim();
      const reason = `MCP server "${this.serverId}" exited (code ${exitCode}) before responding${tail ? `; stderr: ${tail.slice(-500)}` : ''}`;
      for (const handler of this.pending.values()) {
        try {
          handler({ jsonrpc: "2.0", id: 0, error: { code: -32000, message: reason } });
        } catch {
          /* ignore handler errors */
        }
      }
      this.pending.clear();
    });

    // Pump stdout in background — newline-delimited JSON-RPC frames
    const reader = (this.proc.stdout as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const pump = async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          this.buffer += decoder.decode(value, { stream: true });
          // Process all complete lines
          let nl: number;
          while ((nl = this.buffer.indexOf("\n")) !== -1) {
            const line = this.buffer.slice(0, nl).trim();
            this.buffer = this.buffer.slice(nl + 1);
            if (!line) continue;
            try {
              const parsed = JSON.parse(line) as JsonRpcResponse;
              const handler = this.pending.get(parsed.id);
              if (handler) {
                this.pending.delete(parsed.id);
                handler(parsed);
              }
            } catch {
              /* ignore non-JSON stderr-spillover lines */
            }
          }
        }
      } catch {
        /* stdout closed */
      }
    };
    void pump();

    // v1.0.39 —— initialize 加超时：子进程活着但永不回应（npx 冷下载卡网络等）
    // 时，旧实现会永久 await。失败即 kill，不留半死进程。
    const initResult = await this.requestWithTimeout(
      "initialize",
      {
        protocolVersion: "2024-11-05",
        capabilities: { sampling: {}, roots: {} },
        clientInfo: { name: "clawdao-mcp-bridge", version: "1.0.0" },
      },
      this.initTimeoutMs,
    );
    if (!initResult.ok) {
      this.kill();
      return { ok: false, error: initResult.error };
    }

    this.capabilities = (initResult.result as { capabilities?: unknown })?.capabilities;
    this.serverInfo = (initResult.result as { serverInfo?: unknown })?.serverInfo;
    this.initResult = initResult.result ?? null;

    // Notify — MCP expects `notifications/initialized` (no response) after init
    const stdin = this.proc.stdin as { write: (s: string) => unknown } | null | undefined;
    stdin?.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
    );

    return { ok: true, info: this.serverInfo };
  }

  /** Send a JSON-RPC request and await response. */
  request(method: string, params?: unknown): Promise<McpRequestResult> {
    if (!this.proc) return Promise.resolve({ ok: false, error: "not running" });
    // v1.0.39 —— 子进程已退出时直接报错：exited watcher 只在退出那一刻
    // reject 当时的 pending，退出后再发的请求若不拦住会永不 settle。
    if (this.proc.exitCode !== null) {
      return Promise.resolve({ ok: false, error: `not running (subprocess exited, code ${this.proc.exitCode})` });
    }
    const id = this.nextId++;
    const msg: JsonRpcRequest = { jsonrpc: "2.0", id, method, params };
    try {
      const stdin = this.proc.stdin as { write: (s: string) => unknown } | null | undefined;
      stdin?.write(JSON.stringify(msg) + "\n");
    } catch (e) {
      return Promise.resolve({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return new Promise((resolve) => {
      this.pending.set(id, (resp: JsonRpcResponse) => {
        if (resp.error) {
          resolve({ ok: false, error: `${resp.error.code}: ${resp.error.message}` });
        } else {
          resolve({ ok: true, result: resp.result });
        }
      });
    });
  }

  /** v1.0.39 —— 带超时的 request：超时即返回错误（调用方负责 kill）。 */
  private requestWithTimeout(
    method: string,
    params: unknown,
    timeoutMs: number,
  ): Promise<McpRequestResult> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const tail = this.stderrTail.trim();
        resolve({
          ok: false,
          error: `MCP server "${this.serverId}" ${method} timed out after ${timeoutMs}ms${tail ? `; stderr: ${tail.slice(-500)}` : ''}`,
        });
      }, timeoutMs);
      void this.request(method, params).then((r) => {
        clearTimeout(timer);
        resolve(r);
      });
    });
  }

  /**
   * ⭐ 完整的 initialize 结果（`protocolVersion` / `capabilities` / `serverInfo`）。
   * plan 076 W3 的 `mcp_initialize_server` 直接用它 ⇒ 不必再发一次 initialize。
   */
  initializeResult(): unknown {
    return this.initResult;
  }

  /** Returns true if the subprocess is still alive and accepting requests. */
  isAlive(): boolean {
    return this.proc !== null && this.proc.exitCode === null;
  }

  kill(): void {
    try {
      this.proc?.kill();
    } catch {
      /* ignore */
    }
    this.proc = null;
    // v1.0.25-pi Stage 5a — reject pending requests so callers don't hang
    // forever after the subprocess is killed. Without this, any in-flight
    // `tools/call` whose response never arrives would leak its awaiter.
    for (const handler of this.pending.values()) {
      try {
        handler({ jsonrpc: "2.0", id: 0, error: { code: -1, message: "subprocess killed" } });
      } catch {
        /* ignore handler errors */
      }
    }
    this.pending.clear();
  }
}
