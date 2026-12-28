/**
 * CLI ↔ gateway 的 HTTP 客户端 —— plan 076 W5。
 *
 * ⭐ **与前端走同一套 `/api/*`**（plan 076 §3.4 的硬要求）：
 *   「CLI 走的是与前端**同一套** `/api/*`，且 agent 侧的所有交互回路在 CLI 里
 *   都有对应通道 —— 缺任何一条，agent 就会在中途卡死或丢能力。」
 *
 * ⇒ 这里**不**新造一套协议，也**不**直接调 Rust 命令。
 *
 * ## 鉴权
 *
 * 两种都支持：
 *   - `Authorization: Bearer <token>`（默认；CLI 读 `~/.clawdao/agent-server.token`）
 *   - 会话 cookie（浏览器那条路；CLI 用不上，但留着以备将来）
 */

import { existsSync, readFileSync } from 'fs';

import { tokenFile } from './paths';
import { resolvePortFromEnv } from '../shared/gateway-ports';

/** 读取本机的 gateway 令牌（与 sidecar 的 `auth.ts` 同一份文件）。 */
export function readToken(): string | null {
  const env = process.env.PI_GATEWAY_TOKEN;
  if (env) return env;
  try {
    const f = tokenFile();
    if (!existsSync(f)) return null;
    const t = readFileSync(f, 'utf-8').trim();
    return t || null;
  } catch {
    return null;
  }
}

/**
 * gateway 的默认地址。
 *
 * ⚠️ 端口来源：`CLAWDAO_GATEWAY_PORT` > `PORT` > **生产端口**（5291）。
 *   CLI 是**发布形态** ⇒ 默认走生产端口；开发时用
 *   `CLAWDAO_GATEWAY_PORT=5292` 切到开发端口。
 */
export function defaultGatewayUrl(): string {
  return (
    process.env.CLAWDAO_GATEWAY_URL ??
    `http://127.0.0.1:${resolvePortFromEnv(process.env)}`
  );
}

export interface GatewayClientOptions {
  baseUrl?: string;
  token?: string | null;
  timeoutMs?: number;
}

/** CLI 侧调 gateway 的薄客户端。 */
export class GatewayClient {
  readonly baseUrl: string;
  /**
   * ⭐ 令牌（**公开** ⇒ SSE 订阅要用它）。
   *
   * ⭐⭐ 2026-10-22 实测抓到的真缺陷：
   *   `/api/sse/:topic` **不走 authMiddleware**（EventSource 不能带自定义头）
   *   ⇒ 只认「会话 cookie」或「`?token=` 查询参数」
   *   ⇒ 而 CLI（用 `fetch`，不是 EventSource）**只设了 Authorization 头**
   *   ⇒ **SSE 永远 401** ⇒ CLI 的流式输出、**审批闸门**、**向用户提问**
   *   三条交互回路**全部拿不到事件**
   *   ⇒ 日志里表现为 `[approval-gate] ... no interactive subscriber — allowing (headless)`
   *   ⇒ **审批闸门在 CLI 里形同虚设**。
   * ⇒ 故：`token` 公开，且提供 `sseUrl()` 统一拼 `?token=`。
   */
  readonly token: string | null;
  private readonly timeoutMs: number;

  constructor(opts: GatewayClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? defaultGatewayUrl()).replace(/\/+$/, '');
    this.token = opts.token === undefined ? readToken() : opts.token;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
  }

  /**
   * 拼 SSE 订阅 URL（**必须带 `?token=`**）。
   *
   * ⭐ 服务端：`provided = readSessionCookie(c) ?? c.req.query('token') ?? ''`
   *   ⇒ 浏览器走 cookie（同源，HttpOnly）⇒ CLI 只能用查询参数。
   */
  sseUrl(topic: string): string {
    const url = `${this.baseUrl}/api/sse/${encodeURIComponent(topic)}`;
    if (!this.token) return url;
    return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(this.token)}`;
  }

  /** 单次请求。 */
  async request<T = unknown>(
    path: string,
    init: RequestInit & { timeoutMs?: number } = {},
  ): Promise<{ status: number; data: T }> {
    const { timeoutMs, ...rest } = init;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? this.timeoutMs);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...((rest.headers as Record<string, string>) ?? {}),
      };
      if (this.token) headers['Authorization'] = `Bearer ${this.token}`;

      const res = await fetch(`${this.baseUrl}${path}`, {
        ...rest,
        headers,
        signal: controller.signal,
        // ⭐⭐⭐ **必须**显式给 `timeout`（Bun 的 socket 空闲超时）。
        //
        // 上面的 `AbortController` 是**整体截止**（whole-request deadline），
        // 与 Bun 的**空闲超时**（socket idle timeout）是**两套独立机制**
        // ⇒ 只给 signal **压不住**空闲超时。
        //
        // 实测（Bun 1.4.2，服务端延迟 400s）：
        //   `signal: AbortSignal.timeout(900_000)` → ❌ 360134ms 仍然被砍
        //   `timeout: 900_000`                    → ✅ 400005ms 正常返回
        //
        // ⇒ 不给这个 `timeout`，`/api/employee/:id/prompt` 那条
        // 「等整个 AI 回合」的请求（CLI 侧给的是 30 分钟预算）**仍会在
        // 360 秒被砍断** ⇒ CLI 的超时参数形同虚设。
        //
        // 详见 `src/shared/http-timeout.ts` 的头注。
        timeout: timeoutMs ?? this.timeoutMs,
      } as RequestInit & { timeout: number });
      const text = await res.text();
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
      return { status: res.status, data: data as T };
    } finally {
      clearTimeout(timer);
    }
  }

  /** GET JSON（失败即抛，错误信息带上状态码与服务端消息）。 */
  async get<T = unknown>(path: string, opts: { timeoutMs?: number } = {}): Promise<T> {
    const res = await this.request<T>(path, { method: 'GET', ...opts });
    if (res.status >= 400) throw new Error(formatError(path, res.status, res.data));
    return res.data;
  }

  /** POST JSON。 */
  async post<T = unknown>(path: string, body?: unknown, opts: { timeoutMs?: number } = {}): Promise<T> {
    const res = await this.request<T>(path, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
      ...opts,
    });
    if (res.status >= 400) throw new Error(formatError(path, res.status, res.data));
    return res.data;
  }

  /** gateway 是否在跑（健康探针）。 */
  async healthy(timeoutMs = 1500): Promise<boolean> {
    try {
      const res = await this.request<{ status?: string }>('/api/health', {
        method: 'GET',
        timeoutMs,
      });
      return res.status === 200 && res.data?.status === 'ok';
    } catch {
      return false;
    }
  }
}

function formatError(path: string, status: number, data: unknown): string {
  const detail =
    typeof data === 'object' && data !== null && 'error' in (data as Record<string, unknown>)
      ? String((data as Record<string, unknown>).error)
      : typeof data === 'string' && data
        ? data
        : '';
  return `${path} ⇒ HTTP ${status}${detail ? ` — ${detail}` : ''}`;
}
