/**
 * `remote_proxy_*` 族命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 覆盖 2 条命令：`remote_proxy_add_endpoint` · `remote_proxy_start_server`
 * （顺带把 Rust 那 5 条同族命令也实现了：remove / list / stop / get_port /
 *  submit / get_health —— 前端只用到其中 2 条，但**同一套机制**一起搬过来，
 * 免得留下「半套实现」）。
 *
 * ## 契约逐字对齐 Rust `remote_proxy/`
 *
 * ⭐ `RemoteEndpoint` **没有** `rename_all` ⇒ 字段是 **snake_case**
 *   （`api_key` / `timeout_seconds` / `health_check_interval` /
 *   `health_check_path`）。
 * ⭐ 命令参数是 camelCase：`endpoint` / `port` / `id`。
 *
 * ## 代理服务器的路由（逐字照搬 Rust `build_router`）
 *
 * | 路由 | 作用 |
 * |---|---|
 * | `POST /proxy/{endpoint_id}/{*path}` | 转发到远端模型服务 |
 * | `GET  /proxy/{endpoint_id}/health` | 健康检查 |
 * | `GET  /proxy/{endpoint_id}/status` | 端点状态 |
 *
 * ⭐ 转发时带 `Authorization: Bearer <api_key>`（照搬 Rust `proxy.rs:365`）。
 * ⭐ **熔断器**：60 秒内失败 5 次 ⇒ 打开（照搬 Rust `CircuitBreaker::new(5, 60)`）。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

import { getClawdaoConfigHome } from '../paths';

/* ------------------------------------------------------------------ 类型 */

/** Rust `RetryPolicy`（**没有** rename_all ⇒ snake_case）。 */
export interface RetryPolicy {
  max_retries?: number;
  initial_backoff_ms?: number;
  max_backoff_ms?: number;
}

/** Rust `RemoteEndpoint`（snake_case）。 */
export interface RemoteEndpoint {
  id: string;
  name: string;
  url: string;
  api_key?: string | null;
  timeout_seconds: number;
  retry_policy: RetryPolicy;
  health_check_interval: number;
  health_check_path: string;
}

/** 端点健康状态（Rust `EndpointHealth` 的等价物）。 */
export type EndpointHealth = 'unknown' | 'checking' | 'healthy' | 'unhealthy';

/** Rust `ProxyResponse`。 */
export interface ProxyResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/* -------------------------------------------------------------- 存储 */

/** 已注册的端点。 */
const endpoints = new Map<string, RemoteEndpoint>();
/** 端点健康。 */
const health = new Map<string, EndpointHealth>();
/** 熔断器状态：失败计数 + 打开时刻。 */
const breakers = new Map<string, { failures: number; openedAt: number | null }>();

/** 熔断阈值（照搬 Rust `CircuitBreaker::new(5, 60)`）。 */
const BREAKER_MAX_FAILURES = 5;
const BREAKER_WINDOW_MS = 60_000;

/** 默认值（照搬 Rust 的 `default_*`）。 */
function defaultTimeout(): number {
  return 60;
}
function defaultHealthInterval(): number {
  return 30;
}
function defaultHealthPath(): string {
  return '/health';
}

function normalizeEndpoint(raw: Partial<RemoteEndpoint>): RemoteEndpoint {
  return {
    id: String(raw.id ?? '').trim(),
    name: String(raw.name ?? '').trim(),
    url: String(raw.url ?? '').trim(),
    api_key: raw.api_key ?? null,
    timeout_seconds: raw.timeout_seconds ?? defaultTimeout(),
    retry_policy: raw.retry_policy ?? {},
    health_check_interval: raw.health_check_interval ?? defaultHealthInterval(),
    health_check_path: raw.health_check_path ?? defaultHealthPath(),
  };
}

/* ------------------------------------------------------- 持久化（JSON） */

/**
 * 端点清单文件。
 *
 * ⭐ Rust 侧的端点只存在内存里（进程没了就没了）；
 *   sidecar 这边**落盘**（`~/.clawdao/remote-proxy/endpoints.json`），
 *   否则浏览器形态下每次重启都要重配一遍。
 */
function endpointsFile(): string {
  return join(getClawdaoConfigHome(), 'remote-proxy', 'endpoints.json');
}

function loadEndpoints(): void {
  const f = endpointsFile();
  if (!existsSync(f)) return;
  try {
    const parsed = JSON.parse(readFileSync(f, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      const ep = normalizeEndpoint(item as Partial<RemoteEndpoint>);
      if (ep.id.length === 0) continue;
      endpoints.set(ep.id, ep);
      health.set(ep.id, 'unknown');
    }
  } catch {
    /* 坏文件 ⇒ 忽略（当作没配过） */
  }
}

function saveEndpoints(): void {
  const f = endpointsFile();
  const dir = join(getClawdaoConfigHome(), 'remote-proxy');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(f, `${JSON.stringify([...endpoints.values()], null, 2)}\n`, { mode: 0o600 });
}

loadEndpoints();

/* ------------------------------------------------------------ 命令实现 */

/**
 * `remote_proxy_add_endpoint` —— 新增或更新一个远端端点。
 *
 * ⭐ 照搬 Rust `add_endpoint`：登记端点 + 健康状态置 `checking` +
 *   装一个熔断器。
 */
export function remoteProxyAddEndpoint(args: Record<string, unknown>): void {
  const ep = normalizeEndpoint((args.endpoint ?? {}) as Partial<RemoteEndpoint>);
  if (ep.id.length === 0) {
    throw new Error('端点 id 不能为空');
  }
  if (ep.url.length === 0) {
    throw new Error('端点 url 不能为空');
  }
  endpoints.set(ep.id, ep);
  health.set(ep.id, 'checking');
  breakers.set(ep.id, { failures: 0, openedAt: null });
  saveEndpoints();
}

/** `remote_proxy_remove_endpoint` —— 删一个端点。 */
export function remoteProxyRemoveEndpoint(args: Record<string, unknown>): void {
  const id = String(args.id ?? '');
  endpoints.delete(id);
  health.delete(id);
  breakers.delete(id);
  saveEndpoints();
}

/** `remote_proxy_list_endpoints` —— 列出全部端点。 */
export function remoteProxyListEndpoints(): RemoteEndpoint[] {
  return [...endpoints.values()];
}

/** `remote_proxy_get_health` —— 端点健康（字符串形式，照搬 Rust 的 `format!("{:?}", h)`）。 */
export function remoteProxyGetHealth(args: Record<string, unknown>): string | null {
  const id = String(args.id ?? '');
  const h = health.get(id);
  return h ?? null;
}

/** 端点状态（Rust 的 `status_handler`）。 */
export interface RemoteEndpointStatus {
  id: string;
  name: string;
  url: string;
  health: EndpointHealth;
  failures: number;
  breaker_open: boolean;
}

/** 端点状态。 */
export function remoteProxyStatus(id: string): RemoteEndpointStatus | null {
  const ep = endpoints.get(id);
  if (!ep) return null;
  const br = breakers.get(id);
  return {
    id: ep.id,
    name: ep.name,
    url: ep.url,
    health: health.get(id) ?? 'unknown',
    failures: br?.failures ?? 0,
    breaker_open: br?.openedAt !== null && br?.openedAt !== undefined,
  };
}

/* --------------------------------------------------------- 代理服务器 */

/** 已启动的代理服务器（Bun.serve 的句柄）。 */
let server: { stop: (close?: boolean) => void; port: number } | null = null;

/** 熔断器是否打开。 */
function isBreakerOpen(id: string): boolean {
  const br = breakers.get(id);
  if (!br || br.openedAt === null) return false;
  // 超过窗口 ⇒ 自动半开（照搬 Rust 的窗口语义）
  if (Date.now() - br.openedAt > BREAKER_WINDOW_MS) {
    br.openedAt = null;
    br.failures = 0;
    return false;
  }
  return true;
}

function recordFailure(id: string): void {
  const br = breakers.get(id) ?? { failures: 0, openedAt: null };
  br.failures += 1;
  if (br.failures >= BREAKER_MAX_FAILURES) {
    br.openedAt = Date.now();
  }
  breakers.set(id, br);
}

function recordSuccess(id: string): void {
  breakers.set(id, { failures: 0, openedAt: null });
}

/**
 * 转发一次请求（照搬 Rust `proxy_request`）。
 *
 * @param endpointId 端点 id
 * @param method HTTP 方法
 * @param path 目标路径（以 `/` 开头）
 * @param headers 透传的请求头
 * @param body 请求体
 */
export async function proxyRequest(
  endpointId: string,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<ProxyResponse> {
  const ep = endpoints.get(endpointId);
  if (!ep) {
    throw new Error(`Endpoint ${endpointId} not found`);
  }
  if (isBreakerOpen(endpointId)) {
    throw new Error('Circuit breaker is open');
  }
  const url = `${ep.url.trimEnd().replace(/\/+$/, '')}${path}`;
  const outHeaders: Record<string, string> = { ...headers };
  // ⭐ 照搬 Rust `proxy.rs:365`：api_key ⇒ Authorization: Bearer
  if (ep.api_key) {
    outHeaders.Authorization = `Bearer ${ep.api_key}`;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ep.timeout_seconds * 1000);
  try {
    const resp = await fetch(url, {
      method,
      headers: outHeaders,
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
      signal: controller.signal,
    });
    const text = await resp.text();
    recordSuccess(endpointId);
    health.set(endpointId, resp.ok ? 'healthy' : 'unhealthy');
    const respHeaders: Record<string, string> = {};
    resp.headers.forEach((v, k) => {
      respHeaders[k] = v;
    });
    return { status: resp.status, headers: respHeaders, body: text };
  } catch (err) {
    recordFailure(endpointId);
    health.set(endpointId, 'unhealthy');
    throw err instanceof Error ? err : new Error(String(err));
  } finally {
    clearTimeout(timer);
  }
}

/** 健康检查（照搬 Rust `health_handler`）。 */
export async function proxyHealth(endpointId: string): Promise<boolean> {
  const ep = endpoints.get(endpointId);
  if (!ep) return false;
  health.set(endpointId, 'checking');
  try {
    const resp = await fetch(`${ep.url.trimEnd().replace(/\/+$/, '')}${ep.health_check_path}`, {
      signal: AbortSignal.timeout(5000),
    });
    const ok = resp.ok;
    health.set(endpointId, ok ? 'healthy' : 'unhealthy');
    return ok;
  } catch {
    health.set(endpointId, 'unhealthy');
    return false;
  }
}

/**
 * `remote_proxy_start_server` —— 起本地代理服务器。
 *
 * ⭐ 返回**实际端口**（照搬 Rust：请求端口被占用时可能落到别的端口）。
 */
export async function remoteProxyStartServer(args: Record<string, unknown>): Promise<number> {
  const requested = Number(args.port);
  // ⭐ 端口 0 是**合法**的：Rust 侧 `TcpListener::bind("127.0.0.1:0")`
  //   会让操作系统分配一个随机端口 ⇒ 这边同样交给 Bun.serve 处理。
  if (!Number.isInteger(requested) || requested < 0 || requested > 65535) {
    throw new Error(`端口号非法：${String(args.port)}`);
  }
  // 先停掉已有的（照搬 Rust `start_server` 的第一行）
  remoteProxyStopServer();

  const bunNs = (
    globalThis as {
      Bun?: {
        serve: (opts: {
          port: number;
          hostname: string;
          fetch: (req: Request) => Promise<Response>;
        }) => { port: number; stop: (close?: boolean) => void };
      };
    }
  ).Bun;
  if (!bunNs) {
    throw new Error('Bun.serve unavailable; agent-server must run under Bun.');
  }

  const handle = bunNs.serve({
    port: requested,
    hostname: '127.0.0.1',
    fetch: async (req: Request): Promise<Response> => {
      const url = new URL(req.url);
      const m = /^\/proxy\/([^/]+)\/(.*)$/.exec(url.pathname);
      if (!m) {
        return new Response(
          JSON.stringify({ error: 'Not found', path: url.pathname }),
          { status: 404, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const endpointId = decodeURIComponent(m[1]);
      const rest = m[2];
      // health / status 是 GET 路由
      if (rest === 'health') {
        const ok = await proxyHealth(endpointId);
        return new Response(JSON.stringify({ endpoint: endpointId, healthy: ok }), {
          status: ok ? 200 : 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (rest === 'status') {
        const st = remoteProxyStatus(endpointId);
        return new Response(JSON.stringify(st ?? { error: 'not found' }), {
          status: st ? 200 : 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      // 其余 ⇒ 转发
      try {
        const headers: Record<string, string> = {};
        req.headers.forEach((v, k) => {
          headers[k] = v;
        });
        const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.text();
        const out = await proxyRequest(
          endpointId,
          req.method,
          `/${rest}${url.search}`,
          headers,
          body,
        );
        return new Response(out.body, { status: out.status, headers: out.headers });
      } catch (err) {
        return new Response(
          JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
            endpoint: endpointId,
          }),
          { status: 502, headers: { 'Content-Type': 'application/json' } },
        );
      }
    },
  });

  server = { stop: handle.stop, port: handle.port };
  return handle.port;
}

/**
 * `remote_proxy_submit` —— 直接提交一次代理请求（不经本地服务器）。
 *
 * ⭐ 对应 Rust `remote_proxy_submit(endpoint_id, method, path, headers, body)`
 *   —— 参数名 camelCase（`endpointId`）。
 */
export async function remoteProxySubmit(
  args: Record<string, unknown>,
): Promise<ProxyResponse> {
  const endpointId = String(args.endpointId ?? '');
  const method = String(args.method ?? 'POST');
  const path = String(args.path ?? '/');
  const headers = (args.headers ?? {}) as Record<string, string>;
  const bodyRaw = args.body;
  const body = typeof bodyRaw === 'string' ? bodyRaw : bodyRaw === undefined ? undefined : String(bodyRaw);
  return proxyRequest(endpointId, method, path, headers, body);
}

/** `remote_proxy_stop_server` —— 停代理服务器（幂等）。 */
export function remoteProxyStopServer(): void {
  if (!server) return;
  try {
    server.stop(true);
  } catch {
    /* 已经停了 */
  }
  server = null;
}

/** `remote_proxy_get_port` —— 当前代理端口（没起 ⇒ null）。 */
export function remoteProxyGetPort(): number | null {
  return server ? server.port : null;
}

/** 测试用：清空端点与服务器状态。 */
export function __resetRemoteProxyForTests(): void {
  remoteProxyStopServer();
  endpoints.clear();
  health.clear();
  breakers.clear();
}
