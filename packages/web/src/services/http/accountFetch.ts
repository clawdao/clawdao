/**
 * `services/http/accountFetch.ts` —— **渲染层打「账号服务（limschain.com）」的唯一出口**
 * （v1.0.34 / plan 119）。
 *
 * ── 为什么必须有这个模块 ────────────────────────────────────────────────────
 *
 * 2026-11-13 用户实测（Windows 桌面端，截图 + devtools console）：
 *
 * ```
 * Access to fetch at 'https://limschain.com/api/v1/balance' from origin
 *   'http://tauri.localhost' has been blocked by CORS policy:
 *   Response to preflight request doesn't pass access control check:
 *   No 'Access-Control-Allow-Origin' header is present on the requested resource.
 * limschain.com/api/v1/balance:1  Failed to load resource: net::ERR_FAILED
 * ```
 *
 * 界面表现：**「余额读取失败：无法连接到账号服务（Failed to fetch）」** +
 * 「用量加载失败，没查出来」⇒ 而账号中心顶部还写着「已连接」。
 *
 * ### 根因（不是「网络不通」，是**架构上就不该这么打**）
 *
 * · 桌面端的 WebView origin 是 **`http://tauri.localhost`**（Windows WebView2），
 *   而账号服务在 **`https://limschain.com`** ⇒ **跨源**；
 * · 我们的请求带 `Authorization` 头（+ POST 时带 `Content-Type: application/json`）
 *   ⇒ **不是 CORS 安全名单内的简单请求** ⇒ 浏览器**必须**先发 `OPTIONS` 预检；
 * · 账号服务（ddn-hub，**另一个仓**）对这条路径**不回 `Access-Control-Allow-Origin`**
 *   ⇒ 预检失败 ⇒ 浏览器**根本不会发出真正的请求** ⇒ 渲染层只看到
 *   `TypeError: Failed to fetch`。
 *
 * ⇒ **客户端改不动服务端**（CORS 头得由 ddn-hub 加）⇒ 客户端唯一能做的、
 *   也是本仓**既有范式**（`services/issues/issueClient.ts` /
 *   `features/feedback/ideasApi.ts` / `services/officialSiteBridge.ts` /
 *   `services/accountBridge.ts` —— 四份**逐字相同**的 `proxyFetch` 副本）的办法是：
 *
 * > **让请求从 sidecar 出网，而不是从 WebView 出网。**
 *
 * sidecar 是本机的一个**服务器进程** ⇒ 它发出的请求**不受浏览器同源策略约束**
 * ⇒ 预检、CORS、WKWebView 每主机 6 条连接池 —— 全部绕开。
 *
 * ── 为什么不是「再加一个 proxyFetch 副本」 ──────────────────────────────────
 *
 * 本仓在这个问题上**已经踩了四次同样的坑**：`accountBridge` / `officialSiteBridge`
 * 各有一份 `proxyFetch`，`issueClient` / `ideasApi` 各有一份**内联的**同款调用
 * ⇒ 四份副本 ⇒ 改一处忘三处 ⇒ **新写的调用点（余额 / 用量 / 模型目录）又用了裸 fetch**
 * ⇒ 于是「CORS 打脸」在 2026-11-13 又复发一次。
 *
 * ⇒ **本模块是唯一出口**：所有打账号服务的请求都从这里走 ⇒
 *   ① 不会再有人写裸 fetch（守卫 `noRawAccountFetch.test.ts` 盯着）；
 *   ② 传输层语义（超时 / 错误 / 状态码）只有**一份**。
 *
 * ── 契约 ────────────────────────────────────────────────────────────────────
 *
 * · **永不抛错** —— 调用点各有各的错误语义（有的要 null，有的要抛），
 *   统一在这里吞掉异常，转成 `error` 字段 + `ok: false`。
 * · **状态码与响应体原样回传**（4xx/5xx 的 body 不被替换）——
 *   401/403 的**归因**要在**响应体**里读（`classifyGatewayAuthFailure`）。
 * · **GET / HEAD 不带请求体**，也不声明 `Content-Type`。
 *
 * @module services/http/accountFetch
 */

import { invoke } from '../tauri';
import { withLocalEndpoint } from './localEndpoint';
import { withTimeout } from './sidecarTimeout';

/** 默认上限：账号服务是「必须有回音」的短请求（余额 / 用量 / 模型目录）。 */
export const ACCOUNT_FETCH_TIMEOUT_MS = 10_000;

export interface AccountFetchOptions {
  /** 完整 URL（含 query）。 */
  url: string;
  /** HTTP 方法，默认 `GET`。 */
  method?: string;
  /** 请求头（如 `Authorization` / `X-Dao-Id`）。 */
  headers?: Record<string, string>;
  /** JSON 请求体（`GET` / `HEAD` 会被忽略）。 */
  body?: unknown;
  /** 本次请求的上限（毫秒）。默认 {@link ACCOUNT_FETCH_TIMEOUT_MS}。 */
  timeoutMs?: number;
  /** 外部取消信号（调用方主动放弃这次请求）。 */
  signal?: AbortSignal;
}

export interface AccountFetchResponse {
  /** 2xx ⇒ true。 */
  ok: boolean;
  /** HTTP 状态码；传输层失败时为 0。 */
  status: number;
  /** 原始响应体（文本）。 */
  body: string;
  /** 解析后的 JSON；不是合法 JSON 时为 `null`。 */
  json: unknown;
  /**
   * 传输层失败的原因（代理打不通 / 超时 / 响应不是 JSON）。
   * `ok === true` 时恒为 `undefined`。
   */
  error?: string;
}

const methodOf = (raw: unknown): string => {
  const m = String(raw ?? 'GET').trim().toUpperCase();
  return /^[A-Z]{1,16}$/.test(m) ? m : 'GET';
};

const carriesBody = (method: string): boolean => method !== 'GET' && method !== 'HEAD';

/**
 * 让调用方的 `AbortSignal` 能真的取消这次请求。
 *
 * ⚠️ 代理请求的**取消**发生在 sidecar 侧（我们只能放弃等待），
 *   但至少调用方不必**干等到超时**（10s 的挂起在 UI 上是「卡住」）。
 */
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error('请求已取消'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('请求已取消'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/**
 * ⭐⭐⭐ **渲染层 → 账号服务** 的唯一通道。
 *
 * 走 sidecar 的 `proxy_http_request` ⇒ 出网的是 sidecar（服务器）而不是 WebView
 * ⇒ **绕开 CORS 预检**、绕开 origin 白名单、绕开 WebView 连接池。
 *
 * @param options 请求描述
 * @returns 归一后的响应（**永不抛错**）
 */
export async function accountFetch(options: AccountFetchOptions): Promise<AccountFetchResponse> {
  const method = methodOf(options.method);
  const timeoutMs = options.timeoutMs ?? ACCOUNT_FETCH_TIMEOUT_MS;

  // ⭐ GET / HEAD 不声明 `Content-Type`：
  //   ① sidecar 的代理在**有体**时自己覆盖 `Content-Type`；
  //   ② 无体却带 `Content-Type` ⇒ 部分服务端会当成「有 JSON 体」而解析失败。
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (!carriesBody(method)) {
    delete headers['Content-Type'];
    delete headers['content-type'];
  }

  try {
    const result = await withTimeout(
      raceAbort(
        invoke<{ status: number; body: string }>('proxy_http_request', {
          req: withLocalEndpoint({
            url: options.url,
            method,
            headers,
            bodyJson: carriesBody(method) ? options.body : undefined,
            formFields: undefined,
            fileField: undefined,
          }),
        }),
        options.signal,
      ),
      timeoutMs,
      `accountFetch ${method} ${options.url}`,
    );

    const body = typeof result?.body === 'string' ? result.body : '';
    const status = typeof result?.status === 'number' ? result.status : 0;
    let json: unknown = null;
    let parseError: string | undefined;
    if (body) {
      try {
        json = JSON.parse(body);
      } catch (e) {
        parseError = e instanceof Error ? e.message : String(e);
      }
    }

    return {
      ok: status >= 200 && status < 300,
      status,
      body,
      json,
      // ⚠️ 响应**不是 JSON** 是一种真实故障（服务端回了 SPA 兜底页 / HTML 错误页）
      //   ⇒ 必须能被调用方看见，而不是变成 `json: null` 静默通过。
      ...(parseError ? { error: `账号服务响应不是合法 JSON（${parseError}）` } : {}),
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      status: 0,
      body: '',
      json: null,
      error: `无法连接到账号服务（${message}）`,
    };
  }
}
