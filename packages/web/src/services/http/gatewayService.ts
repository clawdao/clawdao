/**
 * services/http/gatewayService.ts — Sub-Plan F-3 U1
 *
 * TypeScript client that talks to the Pi HTTP Gateway running as a
 * Bun sidecar (http://127.0.0.1:5291). The sidecar is managed by Tauri
 * (gateway_start/stop/status commands), and this module provides
 * a typed API for the rest of the app to call.
 *
 * ## Architecture
 *
 *   React App ──invoke──> Tauri (Rust)
 *                            │
 *                            ├── gateway_start   (spawn Bun sidecar)
 *                            ├── gateway_status   (check if running)
 *                            └── gateway_get_token (get auth token)
 *
 *   React App ──fetch──> Bun sidecar (:5291)
 *                            │
 *                            ├── POST /api/employee/:id/prompt   (CEO uses id='ceo')
 *                            └── GET  /api/mcp/tools
 *
 * ## Why two layers?
 * - Tauri manages the sidecar lifecycle (restart on crash, etc.)
 * - HTTP layer is the actual API surface (token auth, REST routing)
 * - The renderer can also call the sidecar directly (bypassing Tauri)
 *   when running in dev mode with `pnpm dev:web`
 */
import { invoke, isWebMode } from '@/services/tauri';
// ⭐⭐⭐ v1.0.34 / plan 119 —— 原生状态探针（问 Rust，不依赖 sidecar 自己）。
import { getLocalServiceStatus } from './sidecarReady';
// v1.0.33 — 超时错误与上限工具在独立文件（`sidecarTimeout.ts`），
// 这样 `sidecarPost.ts`（IPC 通道）也能用，两边不产生循环依赖。
import { SidecarTimeoutError } from './sidecarTimeout';
import { cacheGatewayEndpoint, getGatewayUrl, DEFAULT_GATEWAY_PORT } from './gatewayBase';
// ⭐⭐⭐ 浏览器形态的会话建立（2026-10-22）—— 凭证是 HttpOnly cookie。
import { ensureWebSession, TOKEN_STORAGE_KEY } from './session';
// ⭐ v1.0.37 / plan 147 —— 待答问题清单的**类型**（真值在 store 切片里）。
//   type-only ⇒ 编译后即被抹掉，不引入运行时依赖。
import type { PendingQuestion } from '@/store/slices/askQuestion.slice';

export interface GatewayInfo {
  status: 'stopped' | 'starting' | 'running' | 'error';
  port: number;
  hostname: string;
  pid: number | null;
  token: string | null;
  startedAt: string | null;
  error: string | null;
}

export interface GatewayStartResult {
  success: boolean;
  info: GatewayInfo | null;
  error: string | null;
}

// v1.0.25-pi Stage 4 — removed CeoPromptRequest/Response and
// EmployeePromptRequest/Response. They were the request/response
// shapes for the deleted promptCeo/promptEmployee wrappers, which
// had zero production callers (CEO chat uses createCeoSessionViaAgentServer,
// employee chat uses employeeAdapter.execute). No external imports.

export interface AgentEvent {
  type: string;
  timestamp: string;
  payload: unknown;
}

// ── Tauri command wrappers ───────────────────────────────────────────

/** Cached token to avoid repeated Tauri invoke calls. */
let _cachedToken: string | null = null;
/** Flag to track if we've confirmed Tauri is unavailable. */
let _tauriUnavailable = false;
/** Invalidate cached token on next fetch (token mismatch detected). */
let _tokenInvalid = false;

/**
 * Store the token in localStorage for persistence across page reloads.
 * Also used as fallback when Tauri invoke fails (browser mode).
 *
 * ⭐⭐⭐ **只接受字符串**（2026-10-22 实测的真 bug）。
 *
 *   浏览器形态下 `invoke('gateway_get_token')` 走 `webInvoke()` ⇒
 *   gateway 对「原生能力命令」回 **503** ⇒ `webInvoke()` **返回一个对象**
 *   （`{webMode:true, available:false, error:…}`，见 `services/tauri.ts`）
 *   而不是抛异常。
 *
 *   ⇒ 那个对象被当 token 存进 localStorage ⇒ `String(obj)` = **`"[object Object]"`**
 *   ⇒ 之后每个请求都发 `Authorization: Bearer [object Object]`
 *   ⇒ gateway 的 `extractToken()` **优先读 Bearer**（其次才是 cookie）
 *   ⇒ **每个 `/api/*` 都 403 `Invalid token`**（用户实测报错）。
 *
 *   ⇒ 这里挡住：**非字符串一律不存**（也不进 `_cachedToken`）。
 *
 * ⭐⭐ **这里是唯一的形状闸门**（2026-10-22，ABAB 变异验证逼出来的）：
 *   之前「非字符串」这条判据在**两个地方**各写了一份 ⇒ 改掉其中一份，
 *   另一份还在 ⇒ **守卫测不出来**（变异验证时两处都不转红）。
 *   ⇒ 收敛成一处：`storeToken()` **返回净化后的值**，调用方只认它的返回值。
 *
 * @returns 净化后的 token（非字符串 ⇒ null）。
 */
function storeToken(token: string | null): string | null {
  if (token !== null && typeof token !== 'string') {
    console.warn('[gatewayService] 拒绝存一个非字符串 token（多半是「需要原生运行时」的回执对象）');
    token = null;
  }
  _cachedToken = token;
  _tokenInvalid = false;
  if (token) {
    try {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } catch {
      // localStorage not available (e.g. private browsing, storage full)
    }
  }
  return token;
}

/** Invalidate cached token to force refresh from Tauri on next request. */
function invalidateToken(): void {
  _cachedToken = null;
  _tokenInvalid = true;
  try {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Retrieve the token from localStorage (fallback when Tauri unavailable).
 */
function getStoredToken(): string | null {
  if (_cachedToken) return _cachedToken;
  try {
    const stored = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (stored) _cachedToken = stored;
    return stored;
  } catch {
    return null;
  }
}

/**
 * ⭐⭐⭐ v1.0.34 fix-54 —— **绕过闩锁**再问一次原生 IPC 取 token。
 *
 * ## 为什么需要它
 *
 * `getGatewayToken()` 在 `_tauriUnavailable` 为真时**只读 localStorage**
 * （那是它被闩死时的兜底）。⇒ 一旦闩锁被误置位（fix-54 修的就是这个），
 * 原生 IPC 这条**权威**通道就再也走不上了。
 *
 * ⇒ 这里**直接**问原生 IPC（不经过 `getGatewayToken()` 的闩锁判断），
 *   拿到就落地（`storeToken` 是唯一的落地出口 ⇒ 形状闸门仍然生效）。
 *
 * ⚠️ 只在**桌面形态**有意义（浏览器形态压根没有原生 IPC）。
 */
async function fetchTokenFromNative(): Promise<string | null> {
  try {
    const token = await invoke<string | null>('gateway_get_token');
    // ⭐ 形状闸门在 `storeToken` 里（唯一出口）⇒ 这里只认它的返回值
    if (typeof token !== 'string' || !token) return null;
    return storeToken(token);
  } catch {
    return null;
  }
}

/** Start the Bun sidecar. Idempotent — returns existing info if already running. */
export async function startGateway(): Promise<GatewayStartResult> {
  console.debug('[gatewayService] Calling agent_server_start');
  const result = await invoke<GatewayStartResult>('gateway_start');
  console.debug('[gatewayService] agent_server_start result:', result);
  // Cache the token if the gateway started successfully
  if (result.success && result.info?.token) {
    storeToken(result.info.token);
  }
  cacheUrl(result.info);
  return result;
}

/** Stop the Bun sidecar. */
export async function stopGateway(): Promise<void> {
  return invoke('gateway_stop');
}

/** Get current gateway status. */
export async function getGatewayStatus(): Promise<GatewayInfo> {
  // If we already know Tauri is unavailable, fall back to direct HTTP check.
  // The Bun sidecar may still be running even if Tauri invoke is down.
  if (_tauriUnavailable) {
    return await httpFallbackStatus();
  }
  try {
    const result = await invoke<GatewayInfo>('gateway_status');
    console.debug('[gatewayService] agent_server_status:', JSON.stringify(result));
    // Cache the token from status info
    if (result.token) {
      storeToken(result.token);
    }
    cacheUrl(result);
    return result;
  } catch (e) {
    console.debug('[gatewayService] agent_server_status error:', e);
    // Fall back to direct HTTP check — the sidecar may still be running
    // ⭐⭐⭐ v1.0.34 fix-54 —— **这里不再闩死 `_tauriUnavailable`**。
    //
    //   `gateway_status` 是** gateway 托管**命令 ⇒ 桌面端它走的是 **HTTP**
    //   ⇒ sidecar 还没 bind 端口时**必然**失败 —— 那是**启动竞态**，
    //   **不是**「原生 IPC 坏了」。
    //
    //   而 `_tauriUnavailable` 的语义是「**原生 IPC 不可用**」⇒
    //   用一次 HTTP 失败去闩死它 ⇒ `getGatewayToken()` 从此**再也不问原生 IPC**
    //   ⇒ 只读 localStorage ⇒ 一旦 localStorage 是空的（重装 / 清缓存 /
    //   换 WebView2 profile）⇒ **整个会话都没有 token**
    //   ⇒ 所有 `/api/*` 401 ⇒「Agent服务 鉴权失败」。
    //
    //   ⭐ 真机取证（2026-11-02）：重装后 WebView2 的 localStorage 被清空，
    //   而 sidecar 启动竞态让第一次 `gateway_status` 必失败 ⇒ 闩锁置位 ⇒
    //   渲染层**从来没拿到过 token**（`hasToken: false` + localStorage 无此键）。
    //
    //   ⇒ 闩锁**只能**由「原生 IPC 自己失败」置位（见 `getGatewayToken()`）。
    //
    //   Fall back to direct HTTP check — the sidecar may still be running
    //
    // ⭐⭐⭐ v1.0.34 / plan 119 —— **先问原生**（Rust 才是生命周期的真正主人）：
    //   `gateway_status` 走 HTTP ⇒ **sidecar 没起来时它必然失败**
    //   ⇒ 界面只会看到「连接被拒 ⇒ 看起来像停着」，
    //   而 Rust 那边知道**真因**（例如「端口 18791 被别的进程占着」）。
    //   ⇒ 桌面形态拿不到 HTTP 状态时，改问原生 `gateway_get_status`。
    const native = await getLocalServiceStatus();
    if (native?.status) {
      return {
        status: native.status as GatewayInfo['status'],
        port: native.port ?? _cachedPort ?? DEFAULT_GATEWAY_PORT,
        hostname: native.hostname ?? _cachedHostname ?? '127.0.0.1',
        pid: native.pid ?? null,
        token: native.token ?? null,
        startedAt: native.startedAt ?? null,
        error: native.error ?? null,
      };
    }
    return await httpFallbackStatus();
  }
}

/**
 * Probe the sidecar via direct HTTP (no Tauri invoke).
 * Used as fallback when Tauri is unavailable but the Bun sidecar is still up.
 */
async function httpFallbackStatus(): Promise<GatewayInfo> {
  try {
    const res = await fetch(`${getGatewayUrl()}/api/health`, {
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) {
      // Sidecar is reachable — treat as running in open/dev mode (no token required)
      // Read the port we just successfully connected to (could be the dev port
      // 5292 or the prod port 5291, depending on the build).
      const inferredPort = Number(new URL(res.url).port) || DEFAULT_GATEWAY_PORT;
      return {
        status: 'running',
        port: inferredPort,
        hostname: '127.0.0.1',
        pid: null,
        token: null, // open mode — no auth
        startedAt: null,
        error: null,
      };
    }
  } catch {
    // Connection refused or timeout — sidecar is truly not running
  }
  return {
    status: 'stopped',
    port: _cachedPort ?? DEFAULT_GATEWAY_PORT,
    hostname: _cachedHostname ?? '127.0.0.1',
    pid: null,
    token: null,
    startedAt: null,
    error: null,
  };
}

/** Get the auth token (generated on first start). Returns null if not started. */
export async function getGatewayToken(): Promise<string | null> {
  // ⭐⭐⭐ **浏览器形态：一个 token 都不返回**（2026-10-22 实测）。
  //
  //   用户实测报错 `[tauri/web] Command "org_create" failed: HTTP 403 —
  //   {"error":"Invalid token"}`。
  //
  //   根因（**精确版**，2026-10-22 用 CDP + 裸 HTTP 复现）：浏览器形态没有原生
  //   IPC ⇒ `invoke('gateway_get_token')` 走 `webInvoke()` ⇒ gateway 对
  //   「原生能力命令」回 **503** ⇒ `webInvoke()` **返回一个对象**
  //   （`{webMode:true, available:false, error:…}`）**而不是抛异常**
  //   ⇒ 那个对象被 `storeToken()` 当 token 存进 localStorage ⇒ 落盘值是
  //   **`"[object Object]"`** ⇒ 之后每个请求都发
  //   `Authorization: Bearer [object Object]`
  //   ⇒ gateway 的 `extractToken()` **优先读 Authorization 头**（其次才是
  //   会话 cookie）⇒ 那个**垃圾 Bearer 盖掉了本来有效的 cookie** ⇒ 每个
  //   `/api/*` 都 403 `Invalid token`。
  //
  //   ⇒ 浏览器形态的凭证是**会话 cookie**（`setSessionCookie()` 用的是同一个
  //     `getAuthToken()` ⇒ cookie 永远等于「给这页 HTML 的那个 gateway」的
  //     token ⇒ 一定准）⇒ 这里必须返回 null，让 cookie 说话。
  if (isWebMode()) return null;

  // CRITICAL: If token was invalidated (sidecar restarted), refresh FIRST
  // before returning any cached token. This prevents stale token reuse.
  if (_tokenInvalid) {
    _tokenInvalid = false;
    try {
      const token = await invoke<string | null>('gateway_get_token');
      // ⭐ 形状闸门在 `storeToken` 里（唯一出口）⇒ 这里只认它的返回值
      return storeToken(token);
    } catch {
      _tauriUnavailable = true;
      return getStoredToken();
    }
  }

 // If we already know Tauri is unavailable, use stored token if any,
  // otherwise return null (sidecar may be in open/dev mode)
  if (_tauriUnavailable) {
    return getStoredToken();
  }

  // Use cached token if available (avoid invoke call)
  if (_cachedToken) {
    return _cachedToken;
  }

  try {
    const token = await invoke<string | null>('gateway_get_token');
    // ⭐ 形状闸门在 `storeToken` 里（唯一出口）⇒ 这里只认它的返回值
    return storeToken(token);
  } catch {
    // Mark Tauri as unavailable to avoid repeated failures
    _tauriUnavailable = true;
    console.debug('[gatewayService] Tauri invoke unavailable, falling back to stored token');
    return getStoredToken();
  }
}

/** Restart (stop + start) the gateway. */
export async function restartGateway(): Promise<GatewayStartResult> {
  const result = await invoke<GatewayStartResult>('gateway_restart');
  // Clear the cached token - it will be refreshed on next getGatewayToken() call
  _cachedToken = null;
  if (result.success && result.info?.token) {
    storeToken(result.info.token);
  }
  return result;
}

/**
 * Explicitly set the auth token (e.g., from a login response).
 * Use this when the token is obtained through an external flow.
 */
export function setGatewayToken(token: string): void {
  storeToken(token);
}

/**
 * ⭐ v1.0.33 / fix-33 —— **作废缓存的 token**（下次请求时重新从原生 IPC 取）。
 *
 * 什么时候需要它：**sidecar 被重启过**的时候。
 * Rust 侧 `stop()` 会删掉持久化的 token 文件 ⇒ 重启后 sidecar 拿到的是
 * **新 token** ⇒ 渲染层手里那份旧的 ⇒ 每个请求都 403。
 *
 * ⭐ 启动闸门（`onboarding/serviceGate.ts`）在「主动拉起一次」之后必须调它 ——
 *   否则「服务起不来 → 拉起 → 服务起来了但 token 变了」⇒ 首启判定永远
 *   拉不到组织（403）⇒ 欢迎页永远不放行。
 */
export function invalidateGatewayToken(): void {
  invalidateToken();
}

// ── HTTP client ───────────────────────────────────────────────────────

/** Cached port (set by `getGatewayStatus` / `startGateway`). */
let _cachedPort: number | null = null;
/** Cached hostname. */
let _cachedHostname: string | null = null;

/** Update the cached URL pieces when gateway status changes. */
function cacheUrl(info: GatewayInfo | null | undefined): void {
  if (info && info.status === 'running' && info.port) {
    cacheGatewayEndpoint(info.port, info.hostname || '127.0.0.1');
  }
}

/**
 * Returns the URL the renderer should hit when calling the sidecar
 * directly (bypassing Tauri). Reads the live port from `getGatewayStatus`
 * — the manifest-driven launcher may bind to a port other than the
 * historical 5291 default.
 *
 * ponytail: synchronously falls back to 5291 (the historical default
 * port, kept by `agent-server/manifest.json` `ports.default` so the
 * agent-server doesn't collide with server-runtime on 18790) so callers
 * that don't await `getGatewayStatus` still get a usable URL on first
 * call. The cache is updated after every status poll, so the URL
 * becomes accurate within ~3 s of boot.
 */
/**
 * ⭐ plan 076 W1：`getGatewayUrl` 的实现住在 `gatewayBase.ts` —— 那里**不会被 mock**。
 *
 *   理由：gatewayService 在测试里经常被整体 mock；base URL 若住在里面，
 *   任何间接用到它的模块都会在测试里炸（实测一次性打挂 7 个测试文件）。
 *
 *   这里保留 re-export，是为了不破坏既有 import 面。
 */
export { getGatewayUrl, DEFAULT_GATEWAY_PORT, DEFAULT_GATEWAY_HOST } from './gatewayBase';

/** Force-refresh the cached URL by polling the gateway status. */
export async function refreshGatewayUrl(): Promise<void> {
  try {
    const info = await getGatewayStatus();
    cacheUrl(info);
  } catch {
    // leave cache as-is
  }
}

/**
 * Boot gate — the renderer fires a burst of sidecar calls on mount
 * (`/api/active-sessions`, `/api/sessions`, `/model`, `/entries`,
 * `/token-count`) while Rust is still spawning the sidecar. Ungated, every
 * one of them lands before the port is bound and WebKit logs "Could not
 * connect to the server." (2026-09-12 packaged build). Gating here covers
 * every caller instead of adding an `await ensureGateway()` to each.
 *
 * Only the first request of a page load waits; after that the sidecar is
 * up (or the boot failed) and later stop/restart decisions stay with the
 * explicit `stopGateway` / `restartGateway` callers. A failed boot is
 * swallowed so the request keeps its existing error behaviour.
 */
let _bootGate: Promise<void> | null = null;

function gatewayBootGate(): Promise<void> {
  if (!_bootGate) {
    _bootGate = ensureGateway().then(
      () => {},
      () => {},
    );
  }
  return _bootGate;
}

/**
 * v1.0.33 — `fetchWithAuth` 的可选参数。
 *
 * `timeoutMs` 是**显式开启**的，不是默认值：仓里有正当的长请求
 * （`/api/llm/chat` 的流式生成可以跑好几分钟），给它们套一个
 * 默认上限会直接打断主链路。只有「短、必须有回音」的请求才自己
 * 声明超时。
 */
export interface FetchWithAuthOptions extends RequestInit {
  /**
   * 本次请求的硬上限（毫秒）。超时后 fetch 被 abort，Promise 以
   * `TimeoutError` 拒绝 —— 名字刻意**不是** `AbortError`，免得被
   * 上层当成用户点了「停止」。
   */
  timeoutMs?: number;
}

export async function fetchWithAuth(
  path: string,
  options: FetchWithAuthOptions = {},
): Promise<Response> {
  const { timeoutMs, signal: callerSignal, ...rest } = options;
  await gatewayBootGate();

  // ⭐⭐⭐ **浏览器形态：先确保有会话**（2026-10-22）。
  //   浏览器形态的凭证是 HttpOnly 会话 cookie ⇒ 页面读不到 ⇒ 必须由 gateway
  //   主动种（`GET /api/session`）⇒ 尤其 dev 形态（那边 HTML 是 vite 发的，
  //   gateway 从来没种过 cookie）⇒ 不建会话就必然 401。
  //   桌面形态**不建会话**（桌面走 Bearer，且不该多发一个请求）。
  if (isWebMode()) {
    await ensureWebSession();
  }

  // Helper to get fresh token (skips cache if token was invalidated)
  const getFreshToken = async (): Promise<string | null> => {
    // If token was invalidated, refresh from Tauri first
    if (_tokenInvalid) {
      _tokenInvalid = false;
      try {
        const token = await invoke<string | null>('gateway_get_token');
        // ⭐ 形状闸门在 `storeToken` 里（唯一出口）⇒ 这里只认它的返回值
        return storeToken(token);
      } catch {
        _tauriUnavailable = true;
        return getStoredToken();
      }
    }
    return getGatewayToken();
  };

  let token: string | null = null;
  try {
    token = await getFreshToken();
  } catch {
    // Sidecar not running / token not available yet
  }

  // path may already be a full URL
  const fullUrl = path.startsWith('http') ? path : `${getGatewayUrl()}${path}`;
  // ponytail: 不再逐请求打印 URL / token 前缀。fetchWithAuth 被 token
  // 轮询按秒调用，这两行会把 console 刷满；真要诊断时下面 401/403 分支
  // 已经带上了 url + hasToken，而 token 前缀本就不该进日志。

  // ⭐⭐⭐ v1.0.33 / fix-45 —— **只有带请求体时才声明 Content-Type**。
  //
  //   为什么：无请求体的请求（GET / HEAD）带上 `Content-Type: application/json`
  //   ⇒ 这个头**不在 CORS 安全名单里**（安全名单只认
  //   `application/x-www-form-urlencoded` / `multipart/form-data` / `text/plain`）
  //   ⇒ 跨源场景（Tauri webview ⇒ `http://127.0.0.1:5291`）会**强制触发一次
  //   CORS 预检（OPTIONS）** ⇒ 每个请求变成两次往返。
  //
  //   而按秒轮询的端点（`/api/cron/pending`、`/api/memory/cron/pending`）正是
  //   跨源形态下最频繁的调用 ⇒ 白白多一倍往返 + 预检缓存到期后的额外 OPTIONS。
  //
  //   ⇒ 带体才声明；`rest.headers` 仍然最后展开 ⇒ 调用方显式指定时依旧优先。
  const hasBody = rest.body !== undefined && rest.body !== null;
  const headers: Record<string, string> = {
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(rest.headers as Record<string, string>),
  };

  if (!token) {
    // ⚠️ 浏览器形态**没有 token 是正常的**（凭证是 HttpOnly 会话 cookie，
    //   页面读不到）⇒ 别在这里刷警告，免得掩盖桌面形态的真问题。
    if (!isWebMode()) {
      console.warn('[fetchWithAuth] No auth token available — request may fail with 401');
    }
  }

  // v1.0.33 — 超时用独立的 AbortController，**不动调用方自己的 signal**
  // （`/api/llm/chat` 的「停止」走的就是它，两者的语义必须分开）。
  const controller = new AbortController();
  const timer =
    timeoutMs && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  const doFetch = () =>
    fetch(fullUrl, {
      ...rest,
      headers,
      signal: controller.signal,
    });

  let response: Response;
  try {
    response = await doFetch();
  } catch (err) {
    if (timer) clearTimeout(timer);
    // 自己的超时 → 抛可辨识的 TimeoutError；调用方的取消 → 原样抛
    // AbortError（上层靠它区分「用户点了停止」）。
    if (timeoutMs && controller.signal.aborted && !callerSignal?.aborted) {
      throw new SidecarTimeoutError(`${path} timed out after ${timeoutMs}ms`);
    }
    throw err;
  }

  // Detect token mismatch (sidecar restarted with new token)
  // 403 "Invalid token" means our cached token is stale
  if (response.status === 403) {
    let detail = '';
    try {
      const body = await response.clone().json();
      detail = body?.error || '';
    } catch {
      detail = await response.clone().text().catch(() => '');
    }
    if (detail.includes('Invalid token')) {
      // ⭐⭐⭐ **浏览器形态：不能用「换 token 重试」这条路**（2026-10-22 实测）。
      //   浏览器形态的凭证是**会话 cookie**；`gateway_get_token` 是**原生能力**
      //   ⇒ 浏览器里 invoke 它必然失败 ⇒ 「换 token 重试」只会再抛一次。
      //   ⇒ 这里的 403 说明**会话 cookie 与 gateway 的 token 不匹配**
      //   （多半是页面加载之后 gateway 换过 token）⇒ 只能让用户刷新页面。
      if (isWebMode()) {
        console.warn('[fetchWithAuth] 403 Invalid token (browser mode) — the session cookie is stale; please reload the page.');
        throw new Error('[fetchWithAuth] 会话已失效（gateway 重启过），请刷新页面重试。');
      }
      console.warn('[fetchWithAuth] Invalid token detected, retrying with fresh token...');
      invalidateToken();

      // Retry with fresh token
      try {
        const newToken = await invoke<string | null>('gateway_get_token');
        storeToken(newToken);
        headers['Authorization'] = `Bearer ${newToken}`;
        response = await doFetch();
      } catch (retryErr) {
        console.error('[fetchWithAuth] Retry failed:', retryErr);
      }
    }
  }

  // ⭐⭐⭐ v1.0.34 fix-54 —— **401 自愈**：请求**没带凭据**（或凭据已作废）
  // ⇒ 重取一次 token 再重试。
  //
  //   ## 那个 bug 长什么样（2026-11-02 真机）
  //
  //   渲染层**从来没拿到过 token** ⇒ 每个 `/api/*` 都 401
  //   ⇒ 界面上表现为「Agent服务 鉴权失败」、控制台每 2 秒刷一次红字。
  //
  //   真因是**两道保险同时失效**：
  //   ① `getGatewayStatus()` 用一次 HTTP 失败把 `_tauriUnavailable` 闩死
  //      ⇒ `getGatewayToken()` 再也不问原生 IPC；
  //   ② localStorage 里那份兜底 token 又**恰好是空的**（重装清掉了 profile）。
  //
  //   ⇒ 这条 401 自愈就是**第二道保险**：不管上游怎么坏，
  //     只要**原生 IPC 还活着**，这里就能把 token 捞回来并重试成功。
  //
  //   ⚠️ 浏览器形态**不做**（它的凭证是 HttpOnly 会话 cookie，
  //     没有 token 可取；cookie 失效只能让用户刷新页面）。
  if (response.status === 401 && !isWebMode()) {
    const fresh = await fetchTokenFromNative();
    if (fresh && fresh !== token) {
      headers['Authorization'] = `Bearer ${fresh}`;
      token = fresh;
      response = await doFetch();
    }
  }

  if (timer) clearTimeout(timer);

  // Log auth failures for debugging
  if (response.status === 401) {
    console.warn('[fetchWithAuth] 401 Unauthorized — token may be invalid or expired', {
      url: fullUrl,
      hasToken: !!token,
    });
  }

  return response;
}

// ── public API ───────────────────────────────────────────────────────

/** Health check — does not require auth. */
export async function gatewayHealth(): Promise<{ status: string; timestamp: string }> {
  const res = await fetch(`${getGatewayUrl()}/api/health`);
  if (!res.ok) throw new Error(`Health check failed: ${res.status}`);
  return res.json();
}

// v1.0.25-pi Stage 4 — removed `promptCeo` / `promptEmployee` here.
// Both were one-shot, non-streaming wrappers around the same HTTP
// endpoints that `agent-server.ts → createAgentServerSession` already calls
// with real SSE streaming. Zero production callers (CEO chat uses
// `createCeoSessionViaAgentServer` in ceo-chat-service.ts; employee chat
// uses employeeAdapter.execute). Re-exports cleared in http/index.ts too.

/** List MCP tools (placeholder — F-2). */
export async function listMcpTools(): Promise<{ tools: unknown[]; total: number }> {
  const res = await fetchWithAuth('/api/mcp/tools');
  if (!res.ok) throw new Error(`Failed to list MCP tools: ${res.status}`);
  return res.json();
}

/**
 * plan 039 (v1.0.29) — fetch the tool set currently registered on
 * an employee's session. Response shape (sidecar `launcher.ts`):
 *   { tools: Array<{
 *       name: string;
 *       kind: 'native' | 'extension' | 'mcp';
 *       serverId?: string;
 *       description?: string;
 *       active: boolean;
 *     }> }
 *
 * The renderer caches the result in the `sessionToolsSlice`
 * (see `store/slices/sessionToolsSlice.ts`) so the CEO 老板页
 * can render a passive "extension tools" badge without an HTTP
 * round-trip per render.
 *
 * `employeeId` is the same value used by `createAgentServerSession`
 * (CEO passes `'ceo'`; employee chat passes the employee id).
 * On HTTP error the function swallows + returns an empty list so
 * the renderer can render a graceful "tools unavailable" state
 * instead of crashing the chat surface.
 */
export interface SessionToolInfo {
  name: string;
  kind: 'native' | 'extension' | 'mcp';
  serverId?: string;
  description?: string;
  active: boolean;
}

export async function getSessionTools(
  employeeId: string,
): Promise<{ tools: SessionToolInfo[] }> {
  try {
    const res = await fetchWithAuth(
      `/api/employee/${encodeURIComponent(employeeId)}/tools`,
    );
    if (!res.ok) {
      // The endpoint intentionally returns 200 + empty list on
      // any failure (see sidecar launcher.ts); a non-2xx here
      // is an actual transport error (offline, auth, etc).
      // Surface as empty so the renderer can degrade gracefully.
      return { tools: [] };
    }
    const data = (await res.json()) as { tools?: SessionToolInfo[] };
    return { tools: data.tools ?? [] };
  } catch {
    return { tools: [] };
  }
}

/**
 * v1.0.26-pi — disk-truth session list (plan 18 stage 3). The shape
 * matches `SessionManager.list()` from `@earendil-works/pi-coding-agent`:
 * every JSONL file under `~/ClawDao/sessions/` shows up here (the
 * legacy `~/.clawdao/sessions/` is one-shot migrated by the sidecar's
 * `migrateLegacySessionsDir()` at startup), plus `active` flags the
 * ones currently held in the sidecar's process memory.
 */
export interface SessionListItem {
  key: string;
  name?: string;
  path: string;
  cwd: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
  active: boolean;
  /** CEO 会话专用：绑定的应用 id（`sessions/ceo/session-projects.json`）。 */
  projectId?: string | null;
  /**
   * v1.0.35+：绑定的项目文件夹绝对路径。Path 是磁盘上的真身 —— 项目列表
   * （localStorage）被清空或重置后，path 仍能找回项目；UUID 是 app handle，
   * 清缓存就废。FE 显示用 path 优先查 localStorage 项目列表，找不到再
   * fallback 到 projectId。旧 row 不会带此字段。
   */
  projectPath?: string | null;
  /**
   * ⭐ v1.0.33 / fix-52 —— 会话身份三件套（后端 `SessionListRow` 早就返回了，
   * 前端类型一直没声明 ⇒ `loadSessions` 只能靠本地 Tauri Store 的绑定）。
   *
   * `role === 'employee'` 时 `ownerId` 就是员工 id ⇒ 直接当 `characterId` 用，
   * 不再需要「前端自己建过这个会话」才认得出员工（「员工数据缺失」的根因）。
   */
  sessionId?: string;
  ownerId?: string;
  role?: 'ceo' | 'employee';
  legacyId?: string;
  canonicalKey?: string;
}
/** ⭐ v1.0.33 / fix-52 —— 派工快照（进行中 + 最近完成）。 */
export interface DispatchRow {
  dispatchId: string;
  sessionKey: string;
  employeeId: string;
  employeeName: string;
  /**
   * ⭐ v1.0.33 / fix-53 —— 员工**任务会话** key（`clawdao:employee:<id>:<sid>`）。
   * 派工现在一单一会话 ⇒ 这个 key 每个 dispatchId 都不同。
   */
  employeeSessionKey?: string;
  /** ⭐ fix-53 —— 任务会话继承的应用（侧栏分组 / 点击跳转兜底）。 */
  projectId?: string;
  projectPath?: string;
  taskTitle: string;
  startedAt: string;
  status: 'running' | 'queued' | 'done' | 'failed';
  endedAt?: string;
  error?: string;
}

export async function listActiveDispatches(): Promise<{ dispatches: DispatchRow[] }> {
  const res = await fetchWithAuth('/api/dispatches/active');
  if (!res.ok) throw new Error(`Failed to list dispatches: ${res.status}`);
  return res.json();
}

/**
 * ⭐⭐ v1.0.37 / plan 147 —— **全局待答问题清单**。
 *
 * ## 为什么需要它
 *
 * 弹窗事件只发到**提问所在会话**的 topic，而桌面端只为**当前打开的会话**
 * 持有 SSE ⇒ 用户不在那个员工任务会话时**收不到事件** ⇒ 弹窗不出现
 * （真机 2026-11-24：员工明说「弹窗没送到你那边」）。
 *
 * ⇒ sidecar 把待答问题变成一份**可拉取的清单** ⇒ 前端据此
 *   ① 复用已有的弹窗队列把弹窗**补画出来**（不新增弹窗 UI）；
 *   ② 在员工 Tab / 应用分组 / 会话标题上**逐级**显示「有问题需要回答」。
 *
 * ⭐ 类型定义在 `askQuestion.slice.ts`（= 前端状态的那一份真值），
 *   这里只做**传输**（type-only import ⇒ 不引入运行时依赖）。
 */
export async function listPendingQuestions(): Promise<{ questions: PendingQuestion[] }> {
  const res = await fetchWithAuth('/api/ask-user-question/pending');
  if (!res.ok) throw new Error(`Failed to list pending questions: ${res.status}`);
  return res.json();
}

export async function listSessions(): Promise<{ sessions: SessionListItem[] }> {
  const res = await fetchWithAuth('/api/sessions');
  if (!res.ok) throw new Error(`Failed to list sessions: ${res.status}`);
  return res.json();
}

/** v1.0.26-pi — rename a session by writing a session_info entry. */
export async function renameSession(sessionKey: string, name: string): Promise<{ success: boolean; sessionKey: string; name: string }> {
  const res = await fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionKey)}/name`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) {
    // ⭐ v1.0.33 / fix-36 —— 带上 `status`：调用方要区分
    //   404（会话还没落盘 ⇒ 只有内存改名，不算失败）与真正的错误。
    //   只抛一句 message 的话，调用方只能靠字符串猜状态码。
    const err = new Error(`Failed to rename session: ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/** v1.0.34+ 应用 ↔ 会话 1 对 1：把会话绑定的 projectId 持久化。
 *  v1.0.35+ 同时写 projectPath（项目文件夹绝对路径）。Path 是磁盘上的
 *  真身 —— localStorage 项目列表被清空或重置后，path 仍能找回项目；
 *  UUID 是 app handle，清缓存就废。
 *  旧调用（只传 projectId）继续兼容。
 *  projectId=null 表示显式解绑。 */
export async function setSessionProject(
  sessionKey: string,
  projectId: string | null,
  projectPath?: string | null,
): Promise<{ success: boolean; sessionKey: string; projectId: string | null; projectPath: string | null }> {
  const res = await fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionKey)}/project`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, projectPath }),
  });
  if (!res.ok) throw new Error(`Failed to set session project: ${res.status}`);
  return res.json();
}

/** v1.0.26-pi — plan 18 stage 4: disk-truth message IO via SessionManager. */
export async function getSessionEntries(sessionKey: string): Promise<{ sessionKey: string; entries: unknown[] }> {
  const res = await fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionKey)}/entries`);
  if (!res.ok) throw new Error(`Failed to get session entries: ${res.status}`);
  return res.json();
}

export async function appendSessionMessage(sessionKey: string, message: {
  id: string;
  role: 'user' | 'agent' | 'system';
  content: string;
  timestamp: string;
  agentId?: string | null;
  agentName?: string | null;
}): Promise<{ success: boolean; sessionKey: string; id: string }> {
  const res = await fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionKey)}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(message),
  });
  if (!res.ok) throw new Error(`Failed to append session message: ${res.status}`);
  return res.json();
}

/**
 * ⭐ v1.0.34 / plan 109 —— 往会话 JSONL 追加一条 **custom 消息**。
 *
 * ## 为什么不用 `appendSessionMessage`
 *
 * `appendSessionMessage` 写的是**普通 assistant 消息** ⇒ 它会**参与 LLM 上下文**
 * （CEO 下一轮会把它当成一条对话内容读），而且它是「裸文件追加」——
 * 会话正忙时可能把消息插到「assistant 工具调用」与「工具结果」中间
 * ⇒ provider 校验消息顺序时会拒绝（侧写 `pi-runtime.ts` 的 `appendSessionCustomMessage`
 * 头注把这条坑写得很清楚）。
 *
 * ⇒ 这里走 sidecar 的 `appendSessionCustomMessage`：会话**空闲**时立刻追加，
 * **正忙**时排队到回合结束 ⇒ 顺序永远合法。
 *
 * ## 落什么
 *
 * `customType` 用来区分用途（重载时前端按它决定要不要渲染）：
 * - `dispatch-report` —— 派工回报（侧写自己写的，前端读）
 * - `task-report` —— 任务开始 / 完成 / 失败通知（前端写的）
 */
export async function appendSessionCustomMessage(
  sessionKey: string,
  customType: string,
  text: string,
): Promise<{ success: boolean; sessionKey: string; customType: string }> {
  const res = await fetchWithAuth(
    `/api/sessions/${encodeURIComponent(sessionKey)}/custom-message`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customType, text }),
    },
  );
  if (!res.ok) throw new Error(`Failed to append session custom message: ${res.status}`);
  return res.json();
}

/**
 * v1.0.34 — 删除会话。
 *
 * ⭐ `timeoutMs` 是**可选**的（默认不设 ⇒ 其他调用方行为不变）：
 *   桌面端（Tauri macOS WKWebView）在 sidecar 卡住 / 进程半死时，这个
 *   DELETE 会**永远不返回** ⇒ 界面上「点了删除没反应」且**没有任何后续**
 *   （无成功、无失败）⇒ 调用方只能靠显式超时把失败**变成**一条可展示的
 *   错误。⚠️ 不要给所有请求加默认超时 —— 流式生成那些正当长请求会被打断。
 */
export async function deleteSessionOnDisk(
  sessionKey: string,
  options: { timeoutMs?: number } = {},
): Promise<{ success: boolean; sessionKey: string; deleted: boolean }> {
  const res = await fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionKey)}`, {
    method: 'DELETE',
    timeoutMs: options.timeoutMs,
  });
  if (!res.ok) throw new Error(`Failed to delete session: ${res.status}`);
  return res.json();
}

// ── v1.0.27-pi — plan 19 stage 3: full SessionManager API ───────────
//
// Thin wrappers around the new `/api/sessions/:key/{fork,clone,compact,
// tree,branch,model,export,share}` routes. Each helper resolves the
// sidecar's JSON shape directly so the FE doesn't have to know about
// the HTTP layer.

export async function forkSessionAt(
  sessionKey: string,
  leafId: string,
): Promise<{ success: boolean; newSessionKey: string }> {
  const res = await fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionKey)}/fork`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ leafId }),
  });
  if (!res.ok) throw new Error(`Failed to fork session: ${res.status}`);
  return res.json();
}

export async function cloneSessionViaGateway(
  sessionKey: string,
): Promise<{ success: boolean; newSessionKey: string }> {
  const res = await fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionKey)}/clone`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!res.ok) throw new Error(`Failed to clone session: ${res.status}`);
  return res.json();
}

export async function compactSessionViaGateway(
  sessionKey: string,
  summary: string,
  firstKeptEntryId: string,
  tokensBefore: number,
): Promise<{ success: boolean }> {
  const res = await fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionKey)}/compact`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ summary, firstKeptEntryId, tokensBefore }),
  });
  if (!res.ok) throw new Error(`Failed to compact session: ${res.status}`);
  return res.json();
}

/**
 * v1.0.33 / plan 075 W2 —— **真压缩**入口（`/api/sessions/:key/compact-now`）。
 *
 * ⭐ 与自动压缩、药丸手动压缩**同一条代码路径**（侧写
 * `compactSessionWithSummary` → Pi SDK `session.compact()` ⇒ LLM 生成真摘要）。
 *
 * ⚠️ 老的 `compactSessionViaGateway`（`/compact`）是**占位压缩**：摘要写死成
 * 调用方传的字符串、`firstKeptEntryId` 由调用方手挑 ⇒ 压缩出来的是
 * 「对话已压缩」而不是真摘要，且切点随手挑 ⇒ 与自动压缩语义不一致。
 * ⇒ `/compact` 斜杠命令已改走本函数（消灭第三套语义）。
 *
 * @param contextWindow 不传 ⇒ 侧写按「会话当前绑定的模型」自己解析窗口
 */
export async function compactNowViaGateway(
  sessionKey: string,
  contextWindow?: number,
): Promise<{
  success: boolean;
  sessionKey: string;
  tokensBefore: number;
  tokensAfter: number;
  percentBefore: number;
  percentAfter: number;
}> {
  const res = await fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionKey)}/compact-now`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(contextWindow ? { contextWindow } : {}),
  });
  if (!res.ok) {
    let detail = '';
    try {
      detail = JSON.stringify(await res.json());
    } catch {
      /* 响应体不是 JSON ⇒ 留空 */
    }
    throw new Error(`Failed to compact session: ${res.status}${detail ? ` ${detail}` : ''}`);
  }
  return res.json();
}

export async function recordModelChangeViaGateway(
  sessionKey: string,
  provider: string,
  modelId: string,
): Promise<{ success: boolean }> {
  const res = await fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionKey)}/model`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider, modelId }),
  });
  if (!res.ok) throw new Error(`Failed to record model change: ${res.status}`);
  return res.json();
}

export async function getSessionTreeViaGateway(sessionKey: string): Promise<{ sessionKey: string; tree: unknown[] }> {
  const res = await fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionKey)}/tree`);
  if (!res.ok) throw new Error(`Failed to get session tree: ${res.status}`);
  return res.json();
}

export async function getSessionBranchViaGateway(
  sessionKey: string,
  fromId?: string,
): Promise<{ sessionKey: string; branch: unknown[] }> {
  const q = fromId ? `?fromId=${encodeURIComponent(fromId)}` : '';
  const res = await fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionKey)}/branch${q}`);
  if (!res.ok) throw new Error(`Failed to get session branch: ${res.status}`);
  return res.json();
}

export async function exportSessionViaGateway(
  sessionKey: string,
): Promise<{ key: string; name?: string; entries: unknown[] }> {
  const res = await fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionKey)}/export`);
  if (!res.ok) throw new Error(`Failed to export session: ${res.status}`);
  return res.json();
}

// ── auto-start helper ─────────────────────────────────────────────────

/**
 * Ensure the gateway is running. Call this before any API usage.
 * Safe to call multiple times — it's idempotent.
 */
export async function ensureGateway(): Promise<GatewayInfo> {
  // Bounded wait for `starting`. Rust spawns the sidecar on a background
  // thread so the GUI comes up immediately; the renderer mounts in
  // parallel and sees `starting` for a second or two. The old version
  // waited 500 ms ONCE and returned whatever it saw — callers then fired
  // their request at a port that wasn't bound yet (2026-09-12 packaged
  // build: six boot fetches → WebKit "Could not connect to the server").
  const deadline = Date.now() + 15_000;
  for (;;) {
    const status = await getGatewayStatus();
    if (status.status === 'running') return status;
    if (status.status === 'stopped' || status.status === 'error') {
      const result = await startGateway();
      if (!result.success) {
        throw new Error(`Failed to start gateway: ${result.error}`);
      }
      return result.info!;
    }
    if (Date.now() >= deadline) return status; // still starting — give up
    await new Promise(r => setTimeout(r, 300));
  }
}