/**
 * `extensions/mcp-call-timeout.ts` —— v1.0.39 / plan 172 W2-2：
 * **MCP 工具调用的超时 + abort 透传**。
 *
 * ── 为什么需要（M4）─────────────────────────────────────────────────────
 *
 * 桥接原来的 `execute(_toolCallId, params, _signal)` **把 signal 丢了**
 * ⇒ ① 用户点了「停止」，工具调用还在跑；② 一个**卡死的 server** 能把
 * **整轮**工具调用拖死（模型等在那儿，什么也做不了）。
 *
 * ── 口径 ───────────────────────────────────────────────────────────────
 *
 * · 默认 **30 秒**（167 D6=A），**server 级可覆盖**（清单条目上的 `timeoutMs`）；
 * · 超时后**如实报错**（不吞、不重试）⇒ 模型能立刻改道；
 * · 文案要能区分「**server 卡死**」与「**工具本身慢**」
 *   —— 判据是「调用超时的那一刻，client 还活着吗」：
 *   · 活着（进程在 / 会话有效）⇒ 更可能是**这个工具本身**卡住或很慢；
 *   · 死了 ⇒ **server 挂了**。
 * · 两条出路必须写进文案：**调大超时** / **换一个 server**。
 *
 * @module server/extensions/mcp-call-timeout
 */

import type { McpClient, McpRequestResult } from './mcp-client';

/** 默认超时（毫秒）—— 167 D6=A。 */
export const DEFAULT_MCP_TOOL_TIMEOUT_MS = 30_000;

/** 清单条目上的超时字段名（server 级覆盖）。 */
export const MCP_TIMEOUT_FIELD = 'timeoutMs';

/**
 * 这个 server 的超时（毫秒）。
 *
 * ⚠️ **不写死**：条目上没写或写了非法值 ⇒ 用 {@link DEFAULT_MCP_TOOL_TIMEOUT_MS}。
 */
export function resolveMcpTimeoutMs(entry: { timeoutMs?: unknown } | null | undefined): number {
  const raw = entry?.timeoutMs;
  const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  if (Number.isFinite(n) && n > 0) return n;
  return DEFAULT_MCP_TOOL_TIMEOUT_MS;
}

/** 一次带超时/取消的调用结果。 */
export type McpCallOutcome =
  | { ok: true; result: unknown }
  | { ok: false; error: string; kind: 'timeout' | 'aborted' | 'error' };

/** `Promise.race` 的三种结局。 */
type Settled =
  | { kind: 'result'; r: McpRequestResult }
  | { kind: 'timeout' }
  | { kind: 'aborted' };

/**
 * 发一次 MCP 请求，**带超时**与**可取消**。
 *
 * · 超时 ⇒ 自己的定时器触发（`kind: 'timeout'`）；
 * · 调用方取消（Pi 传进来的 `signal`）⇒ `kind: 'aborted'`；
 * · 服务端回的 JSON-RPC 错误 ⇒ `kind: 'error'`（原文照传，不加工）。
 */
export async function callWithTimeout(
  client: McpClient,
  method: string,
  params: unknown,
  opts: { timeoutMs: number; signal?: AbortSignal | undefined },
): Promise<McpCallOutcome> {
  if (opts.signal?.aborted) {
    return { ok: false, kind: 'aborted', error: '调用在发出前就被取消了' };
  }

  let timedOut = false;
  let aborted = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  const promise: Promise<McpRequestResult> = client.request(method, params);

  const guard = new Promise<'timeout' | 'aborted'>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve('timeout');
    }, opts.timeoutMs);
    if (opts.signal) {
      onAbort = () => {
        aborted = true;
        resolve('aborted');
      };
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }
  });

  try {
    const settled = await Promise.race<Settled>([
      promise.then((r): Settled => ({ kind: 'result', r })),
      guard.then((k): Settled => ({ kind: k })),
    ]);
    if (settled.kind === 'timeout') {
      return { ok: false, kind: 'timeout', error: 'timeout' };
    }
    if (settled.kind === 'aborted') {
      return { ok: false, kind: 'aborted', error: '调用被取消' };
    }
    if (!settled.r.ok) {
      return { ok: false, kind: 'error', error: settled.r.error };
    }
    return { ok: true, result: settled.r.result };
  } finally {
    if (timer) clearTimeout(timer);
    if (opts.signal && onAbort) opts.signal.removeEventListener('abort', onAbort);
    // ⭐ 超时/取消之后，原请求**继续在跑**（stdio 的 JSON-RPC 没有取消语义）
    //   ⇒ 必须把它的 rejection 吃掉，否则变成 unhandled rejection。
    void promise.catch(() => undefined);
  }
}

/**
 * 超时文案 —— 区分「server 卡死」与「工具本身慢」，并给两条出路。
 *
 * @param clientAlive 调用超时那一刻 client 是否还活着（进程在 / 会话有效）。
 */
export function describeMcpTimeout(args: {
  serverId: string;
  toolName: string;
  timeoutMs: number;
  clientAlive: boolean;
}): string {
  const seconds = Math.round(args.timeoutMs / 1000);
  const verdict = args.clientAlive
    ? 'server 进程/会话**仍然存活** ⇒ 更可能是**这个工具本身**卡住或很慢（不是整个 server 挂了）'
    : 'server 进程/会话**已经不在了** ⇒ 判定为 **server 卡死 / 已退出**';
  return (
    `⏱ MCP server「${args.serverId}」的工具「${args.toolName}」在 ${seconds} 秒内没有返回。` +
    `判定：${verdict}。` +
    `两条出路：① **调大该 server 的超时**（清单条目上加 "${MCP_TIMEOUT_FIELD}"，例如 120000）；` +
    `② **换一个 server**（或改用该 server 的其它工具）。`
  );
}
