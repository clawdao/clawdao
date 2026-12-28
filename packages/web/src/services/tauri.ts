/**
 * services/tauri.ts — Sub-Plan F-3 U2
 *
 * Unified Tauri IPC adapter with Web-mode shim.
 *
 * ## Mode detection
 *
 * - **Tauri mode**: `window.__TAURI_INTERNALS__` is set by the Tauri webview
 *   at startup. Uses native `invoke()` — no network round-trip.
 *
 * - **Web mode**: No Tauri present (pure `pnpm build:web` → `pnpm preview`).
 *   Tauri commands are forwarded over HTTP to the Pi Gateway sidecar
 *   (http://127.0.0.1:5291/api/tauri/<cmd>), which proxies them to the
 *   Rust backend via a local HTTP client.
 *
 * ## Web mode requirement
 *
 * Web mode requires the Agent Server sidecar to be running. The sidecar
 * is started by the Tauri app (gateway_start command, see Rust
 * commands/gateway.rs) when it boots.
 * If running standalone (no Tauri ever started), start it manually:
 *
 *   cd packages/clawdao && bun src/server/launcher.ts
 *
 * Then `pnpm preview` can be used without Tauri.
 */
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
// ⭐⭐⭐ plan 090 W1：**事件面**（listen / emit / emitTo）也收敛到这一个文件。
//   除本文件外，非测试源码**不许**再直连 `@tauri-apps/api/event` —— 守卫
//   `scripts/check-no-tauri-bypass.mjs` 会拦（plan 090 §2 W5）。
//   ⚠️ 浏览器形态的降级实现在文件末尾（同页事件总线），不是 no-op。
import {
  listen as tauriListen,
  emit as tauriEmit,
  emitTo as tauriEmitTo,
  type UnlistenFn,
  type Event as TauriEvent,
} from '@tauri-apps/api/event';
export type { UnlistenFn };
// ⭐ plan 076 W1：base URL 收敛到 `getGatewayUrl()`（单一事实来源）——
//   同源时返回**相对路径**（空串），跨源时返回绝对地址。
import { getGatewayUrl } from './http/gatewayBase';
import { ensureWebSession } from './http/session';
// ⭐⭐ v1.0.34 / plan 093 —— 命令调用**必须**有上限（WKWebView 连接池
//   被 SSE 占满时，fetch 会「排队等一个永远不来的 socket」⇒ Promise
//   永不 settle ⇒ 右栏文件夹「永远转圈、零报错」）。
import { SidecarTimeoutError, withTimeout } from './http/sidecarTimeout';
// ⭐⭐ v1.0.36 / plan 135 —— **原生旁路通道**：fs 命令族不再走渲染进程的 fetch。
import { invokeViaNativeIpc } from './http/sidecarCmd';
// ⭐⭐⭐ v1.0.34 / plan 119 —— **sidecar 就绪闸门**（启动竞态）。
//   独立成文件：闸门要问**原生**状态 ⇒ 不能与 `invoke()` 的路由表互相依赖
//   （循环依赖）⇒ 放在 `http/` 下、只依赖 `window.__TAURI_INTERNALS__`。
import {
  ensureSidecarReady,
  invalidateSidecarReady,
  getLocalServiceStatus,
} from './http/sidecarReady';
// ⛔ 自动生成（scripts/gen-gateway-commands.mjs）—— 别手改
import { GATEWAY_HOSTED_COMMANDS, GATEWAY_NATIVE_BYPASS_COMMANDS } from './gatewayCommands';

// ── mode detection ────────────────────────────────────────────────────

type Platform = 'tauri' | 'web' | 'unknown';

let _platform: Platform = 'unknown';

function detectPlatform(): Platform {
  if (typeof window === 'undefined') return 'unknown';

  // ⭐⭐ plan 076 W1：**测试环境**（vitest）直接走**原生 invoke**。
  //
  //   为什么需要：源码现在都走这个集中抽象，而抽象层靠
  //   `window.__TAURI_INTERNALS__` 判断形态 ⇒ jsdom 里没有这个标记 ⇒
  //   会被判定成「web 形态」⇒ 去发**真实 HTTP**（实测：测试挂住 / 断言落空）。
  //
  //   ⭐ 为什么**不**在 setup 里塞一个全局 `window.__TAURI_INTERNALS__` 标记：
  //   别的代码会用「`__TAURI_INTERNALS__ in window`」判断**是不是真在 Tauri 里**
  //   （例如 `modelRunner.checkGpuCapacity` 会据此**跳过** GPU 探测）⇒
  //   全局塞标记会改变那些语义 ⇒ 实测打挂 `modelRunner.test.ts`。
  //
  //   ⭐ 要测 web 形态的测试：设 `window.__CLAWDAO_FORCE_WEB_MODE__ = true`。
  if (import.meta.env?.MODE === 'test') {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (window as any).__CLAWDAO_FORCE_WEB_MODE__ ? 'web' : 'tauri';
  }

  // Tauri webview always sets this
  if (window.__TAURI_INTERNALS__) return 'tauri';

  // Tauri 2.x also sets window.__TAURI__
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if ((window as any).__TAURI__) return 'tauri';

  // In a pure browser environment, fall through to web mode
  return 'web';
}

function getPlatform(): Platform {
  if (_platform !== 'unknown') return _platform;
  _platform = detectPlatform();
  console.debug(`[tauri] Platform detected: ${_platform}`);
  return _platform;
}

// ── Web mode HTTP shim ───────────────────────────────────────────────

const GATEWAY_BASE = getGatewayUrl();

/**
 * ⭐⭐ v1.0.34 / plan 093 —— 网关命令的**超时上限**。
 *
 * 取 20s：与 `services/http/sidecarPost.ts` 的 IPC 通道同量级 ⇒ 两条
 * 通道的失败语义一致（都在 20s 内给出可见的错误，而不是静默挂死）。
 *
 * ⚠️ 这个数字**不是**「命令该跑多久」的上限 —— 它是「**排不到 socket
 * 就不该再等**」的兜底。真跑得久的命令（fs 扫描大目录）走的是同一
 * 通道，但它们要么在 20s 内返回，要么用户看到明确报错。
 */
export const GATEWAY_COMMAND_TIMEOUT_MS = 20_000;

/**
 * ⭐⭐ 命令路由（plan 076 W3/W4）。
 *
 * **业务逻辑归 sidecar，Rust 退化为壳** ⇒ 前端每条命令都要知道「现在该问谁」：
 * - sidecar 已实现 ⇒ **走 gateway**（HTTP）
 * - 还没实现 ⇒ **走 Tauri 原生 IPC**（Rust 那边还在）
 *
 * ⭐ 路由表是**构建期生成的静态常量**（`services/gatewayCommands.ts`），
 *   **不是运行时拉取** —— 因为 `postSidecarJson` 那条 IPC 通道存在的全部理由
 *   就是「**不要走 fetch**」（WKWebView 每主机连接池 6 条，SSE 占满后 fetch
 *   会排队等一个永远不来的 socket）。
 *   单一事实来源仍然成立：常量由 `scripts/gen-gateway-commands.mjs` 从 sidecar
 *   的注册表生成，并有守卫断言两者不漂移。
 *
 * ⭐ 两条容错（**都不许让桌面端白屏**）：
 *   1. gateway 回 **501**（该命令其实还没搬过去）⇒ 回退原生 IPC；
 *   2. gateway 回 **404**（路由对不上）⇒ 回退原生 IPC。
 */

/**
 * Get the auth token for Pi Gateway requests.
 * Falls back to localStorage if Tauri invoke is not available.
 *
 * ⭐⭐⭐ **绝对不能走 `invoke()`**（2026-10-22 实测的真 bug）：
 *
 *   `invoke('gateway_get_token')` 会按**路由表**把命令改道到 gateway
 *   （`POST /api/tauri/gateway_get_token`）⇒ 而那条 HTTP 路由
 *   **过 authMiddleware（要 token）** ⇒ 为了拿 token 又去拿 token
 *   ⇒ **自己依赖自己 ⇒ 无限递归**。
 *
 *   实测症状（Windows）：渲染进程同步死循环，以 ~500 MB/s 分配
 *   （1s 551MB → 7s 3189MB），10 秒内被 Chromium OOM 杀掉
 *   ⇒ 桌面端窗口永远白着；A12 的 IPC 探针（模块加载期就跑）永远报不回来
 *   ⇒ 日志里「IPC 自检未通过 ⇒ 页面没加载」。
 *   浏览器形态同样中招（`invoke` 的 web 分支同样会代理回 gateway）。
 *
 *   ⇒ 正确做法：**绕开路由表**，直接走底层原生 IPC；浏览器形态压根不需要
 *     token（gateway 发 HTML 时已经种下 HttpOnly 会话 cookie，plan 076 W1）。
 *
 * ⭐⭐⭐ **浏览器形态必须「一个 Authorization 头都不发」**（2026-10-22 实测）：
 *
 *   用户实测报错 `[tauri/web] Command "org_create" failed: HTTP 403 —
 *   {"error":"Invalid token"}`。
 *
 *   根因（**精确版**，2026-10-22 用 CDP + 裸 HTTP 复现）：浏览器形态没有原生
 *   IPC ⇒ `invoke('gateway_get_token')` 走 `webInvoke()` ⇒ gateway 对
 *   「原生能力命令」回 **503** ⇒ `webInvoke()` **返回一个对象**
 *   （`{webMode:true, available:false, error:…}`）**而不是抛异常**
 *   ⇒ 那个对象被当成 token ⇒ 落进 localStorage 的值是 **`"[object Object]"`**
 *   ⇒ 之后每个请求都发 `Authorization: Bearer [object Object]`。
 *   而 gateway 的 `extractToken()` **优先读 Authorization 头**（其次才是
 *   会话 cookie）⇒ 那个**垃圾 Bearer 盖掉了本来有效的 cookie** ⇒ 每个
 *   /api/* 都 403 `Invalid token`（用户实测报错）。
 *
 *   ⇒ 而 cookie 一定是准的：`setSessionCookie()` 用的是**同一个**
 *     `getAuthToken()` ⇒ cookie 永远等于「给这页 HTML 的那个 gateway」的 token。
 *
 *   ⇒ 所以浏览器形态：**不发 Authorization**（让 cookie 说话）。
 *     桌面形态：必须发（跨源打 127.0.0.1:5291，tauri.localhost 的 cookie 送不到）
 *     ⇒ 走原生 IPC 取，那里拿到的 token 一定是当前这个 gateway 的。
 */
async function getWebAuthToken(): Promise<string | null> {
  // ⭐ 浏览器形态：会话 cookie 负责鉴权 ⇒ **不要**发 Authorization 头。
  //   （发了反而会用一个可能过期的 localStorage token 盖掉有效 cookie ⇒ 403。）
  if (getPlatform() === 'web') return null;
  try {
    // ⭐ 底层原生出口（不走 `invoke` 的路由表）—— 与 A12 探针同一个做法。
    const it = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string) => Promise<unknown> } })
      .__TAURI_INTERNALS__;
    if (it && typeof it.invoke === 'function') {
      const token = await it.invoke('gateway_get_token');
      return typeof token === 'string' ? token : null;
    }
    return null;
  } catch {
    return null;
  }
}


/**
 * Forward a Tauri command to the Pi Gateway sidecar via HTTP.
 * The sidecar has a Rust HTTP client that calls the Rust backend directly
 * (bypassing the Tauri IPC layer since we're not in a Tauri context).
 *
 * If the sidecar is not running, this throws with a clear message.
 */
async function webInvoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  // ⭐⭐⭐ v1.0.34 / plan 119 —— **先等 sidecar 就绪**（启动竞态）。
  //   冷启动时渲染层比 sidecar 先跑 ⇒ 不等的话，一串 `/api/tauri/*`
  //   全部连接被拒（用户实测 2026-11-13）。
  const readiness = await ensureSidecarReady();
  if (!readiness.ready) {
    throw new Error(
      `[tauri/web] 本地服务（sidecar）没起来${readiness.reason ? '：' + readiness.reason : ''}。` +
        `请重启桌面端；若反复出现，多半是本地服务端口被别的 ClawDao 实例占着。`,
    );
  }

  // ⭐⭐⭐ 浏览器形态：**先确保有会话**（2026-10-22）。
  //   浏览器形态的凭证是 HttpOnly 会话 cookie ⇒ 页面自己读不到 ⇒ 必须由
  //   gateway 主动种下来（`GET /api/session`）⇒ dev 形态尤其需要（那边
  //   HTML 是 vite 发的，gateway 从来没种过 cookie）。
  //   桌面形态**不要**走这条（桌面用 Bearer，且不该多发一个请求）。
  if (getPlatform() === 'web') {
    await ensureWebSession();
  }

  const url = `${GATEWAY_BASE}/api/tauri/${encodeURIComponent(cmd)}`;
  const token = await getWebAuthToken();

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  let response: Response;
  try {
    // ⭐⭐ v1.0.34 / plan 093 —— **必须有上限**。
    //
    // ⚠️ 为什么（用户 2026-11-06 截图：右栏「运营管理」文件夹点开**永远
    //   转圈**，像是挂了）：
    //   WKWebView 的 `fetch` 在**每主机连接池被占满**时**不会报错、不会
    //   失败**，它只是**排队等一个永远不来的 socket** ⇒ Promise 永远
    //   不 settle ⇒ 调用方的 `await` 永远挂着 ⇒ 树节点的 `loading`
    //   永远为 true ⇒ **spinner 永远转**、**零报错**。
    //   而 sidecar 对每个会话 topic 持有一条**常驻 SSE** ⇒ 6 个 topic
    //   就把 6 条的池占满 ⇒ 之后的 `fetch` 全部排队等死。
    //
    // ⇒ 上限把「静默死界面」变成**可见的失败**（仓内已有同款结论：
    //   `services/http/sidecarTimeout.ts` / `services/http/sidecarPost.ts`）。
    response = await withTimeout(
      fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(args ?? {}),
      }),
      GATEWAY_COMMAND_TIMEOUT_MS,
      `[tauri/web] ${cmd}`,
    );
  } catch (err) {
    // ⭐⭐⭐ v1.0.34 / plan 119 —— 连接层失败 ⇒ **作废就绪闸门**：
    //   sidecar 可能刚刚掉了（闸门是「曾经就绪」时缓存的）⇒
    //   下一次调用要**重新探**，而不是拿着一份过期的「就绪」继续发请求。
    invalidateSidecarReady();
    if (err instanceof SidecarTimeoutError) {
      throw new Error(
        `[tauri/web] Command "${cmd}" timed out after ${GATEWAY_COMMAND_TIMEOUT_MS}ms ` +
        `(sidecar 无响应或连接池被占满)。`,
      );
    }
    throw new Error(
      `[tauri/web] Failed to reach Agent服务 at ${GATEWAY_BASE}. ` +
      `Is the sidecar running? Start it with:\n` +
      `  cd packages/clawdao && bun src/server/launcher.ts\n` +
      `Original error: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!response.ok) {
    let detail = '';
    try { detail = await response.text(); } catch { /* ignore */ }
    // Distinguish web-mode unavailable commands from actual errors
    if (response.status === 503) {
      console.debug(`[tauri/web] Command "${cmd}" is Tauri-only: ${detail}`);
      // ⭐ plan 090 —— 这个形状是**契约**（`webModeNoSentinel.test.ts` 的 G3
      //   逐字钉死），**不许**改成抛错、也不许当业务数据读。
      //   识别它请用 `isNativeUnavailableResult()`（下面，与生产者同文件）。
      const unavailable: NativeUnavailableResult = {
        webMode: true,
        available: false,
        error: `Command "${cmd}" requires Tauri native runtime`,
      };
      return unavailable;
    }
    // ⭐⭐⭐ v1.0.33 fix-16 —— **web 模式**下 501 / 404 必须**抛错**，绝不能吐哨兵。
    //
    // 旧实现在这里返回 `{__fallbackToNative:true, status, detail}` ——
    // 那是**桌面形态专用**的控制流对象：桌面端拿到它就回退到原生 IPC
    // （Rust 那边还在）⇒ 路由表过期时桌面端不会整个坏掉。
    //
    // ⚠️ 但**浏览器形态没有原生 IPC 可回退** ⇒ 这个对象**没有消费者**
    //   ⇒ 它被**当成业务返回值**吐给了调用方 ⇒ 调用方拿它当数据用
    //   ⇒ 实测（2026-10-23 用户反馈）：`get_clawdao_home` 回 501 ⇒
    //   `getWorkspacePath()` 拿到一个**对象** ⇒ 被当成「工作区根目录」
    //   存进 redux ⇒ 渲染 `{rootPath}` ⇒ **React error #31**
    //   ⇒ 整个「空间」页面白屏。
    //
    // ⇒ web 模式没有「回退」可言 ⇒ 501（命令还没搬）/ 404（路由对不上）
    //   都是**真错误**，必须**抛**出去，让调用方 catch 得到，
    //   而不是把一个内部形状混进业务数据里。
    //
    // ⭐ 桌面形态**保持原样**（回退原生 IPC）—— 那条路仍然有效。
    if (response.status === 501 || response.status === 404) {
      if (getPlatform() === 'web') {
        const what =
          response.status === 501
            ? `命令 "${cmd}" 还没有在 gateway 侧实现（501）`
            : `gateway 没有 "${cmd}" 这条路由（404）`;
        throw new Error(
          `[tauri/web] ${what}。` +
            `浏览器形态没有原生 IPC 可回退 ⇒ 这条命令在 web 形态下不可用。` +
            (detail ? ` 详情：${detail}` : ''),
        );
      }
      // 桌面形态：回退到原生 IPC（Rust 那边还在）⇒
      // 路由表过期 / gateway 换了版本时，桌面端不会整个坏掉。
      return { __fallbackToNative: true, status: response.status, detail };
    }
        // ⭐⭐⭐ v1.0.33 fix-20 —— 桌面形态下 401 / 403 往往是**「本地服务没起来」**，
    // 不是鉴权问题。
    //
    // 实测（2026-10-23 用户报「HTTP 403 — {"error":"Invalid token"}」）：
    //   真因是**端口 18791 被另一个 ClawDao 实例占着** ⇒ 桌面端起不来自己的
    //   sidecar ⇒ 它仍发**自己那套** token ⇒ 而 18791 上跑的是**别人的**
    //   gateway（token 不同）⇒ 403。
    //   ⇒ 用户看到「Invalid token」会以为要去查鉴权 —— 真因（端口被占）
    //   **完全看不出来**。
    //
    // ⇒ 桌面形态下 401/403 先问一句「我的 sidecar 起来了吗？」
    //   （原生命令 `gateway_get_status` ⇒ `ServiceInfo.error` 里
    //   存着 Rust 侧写的**真因**：端口被谁占着、为什么拒绝接管）。
    //   起来 ⇒ 保留原文（那才是真的鉴权问题）；没起来 ⇒ 报**人话**。
    if (response.status === 401 || response.status === 403) {
      const local = await getLocalServiceStatus();
      if (local && local.status !== 'running') {
        const why = local.error ? `：${local.error}` : '';
        throw new Error(
          `[tauri/web] 本地服务（sidecar）没起来${why}。` +
            `桌面端需要独占本地服务端口 ⇒ 请先关掉占用它的另一个 ClawDao 实例` +
            `（例如后台跑着的 clawdao gateway），再重启桌面端。` +
            (detail ? ` （gateway 原始回执：${detail}）` : ''),
        );
      }
    }
    throw new Error(`[tauri/web] Command "${cmd}" failed: HTTP ${response.status}${detail ? ` — ${detail}` : ''}`);
  }

  return response.json();
}

// ── 503 契约形状的唯一识别口径（plan 090）─────────────────────────────

/**
 * 「这条命令需要 Tauri 原生运行时」的契约形状（gateway 回 503 时 `webInvoke` 的产物）。
 *
 * ⭐ 它是**契约**而不是内部控制流哨兵（`webModeNoSentinel.test.ts` 的 G3 钉死）⇒
 *   **不许**改成抛错；但也**不许**被当业务数据读 —— 比如
 *   `status?.status` 会得到 `undefined`（这个对象里没有 `status` 字段）。
 *
 * ⭐⭐ 为什么识别谓词要和生产者放**同一个文件**：形状变了（加字段 / 改名）
 *   必须让所有读者一起变。历史上 `{__fallbackToNative,…}`（fix-16）就是
 *   「生产者改了、读者不知道」⇒ 对象被当成工作区根目录 ⇒ React #31 白屏。
 */
export interface NativeUnavailableResult {
  webMode: true;
  available: false;
  error: string;
}

/** ⭐ 503 契约形状的**唯一**判据（不认 `webMode:false`、不认只有 `error` 的对象）。 */
export function isNativeUnavailableResult(value: unknown): value is NativeUnavailableResult {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return rec.webMode === true && rec.available === false;
}

/**
 * ⭐⭐⭐ **载荷归一**（v1.0.34 / fix-118）——「原生能力哨兵」**不是业务数据**。
 *
 * ## 那个 bug 长什么样
 *
 * 2026-11-13 用户实测：**浏览器形态**下老板页一挂载就弹
 * 「未捕获异常 / Promise 拒绝 — `action.payload is not iterable`」。
 *
 * ## 根因（四层，缺一层都不会炸成那样）
 *
 * 1. `im_gateway_list_statuses` 查的是 `state.im_gateway`（**Rust 托管**的
 *    IM 网关运行时）⇒ 它在 sidecar 的 `NATIVE_ONLY_COMMANDS` 名单里
 *    ⇒ 浏览器形态 gateway **回 503**；
 * 2. `webInvoke()` 对 503 **返回** `{webMode:true, available:false, error}`
 *    哨兵（**不抛错** —— 那是 plan 090 的既有契约，G3 逐字钉死）；
 * 3. `invoke()` 把哨兵当返回值交给调用方 ⇒ thunk 把它当**数组**返回
 *    ⇒ `action.payload` = 一个**对象**；
 * 4. reducer 里 `for (const status of action.payload)` ⇒ 对象不可迭代
 *    ⇒ `TypeError` ⇒ **整个老板页挂掉**。
 *
 * ⇒ 归一点就在 **2 → 3** 的边界上：`invoke()` 的返回值**可能**是控制流对象，
 *   期待**数据**的调用方必须自己归一。
 *
 * ## 为什么放这里（不在各调用点各写一遍）
 *
 * 哨兵的**形状**只有这一处知道（见上面 `isNativeUnavailableResult` 的注释：
 * 「形状变了必须让所有读者一起变」）⇒ 归一函数必须跟着它一起变。
 *
 * ⭐ 这两个函数是**消费侧**的归一，不是「新的哨兵形状」——
 *   它们对**任何**非数组 / 非对象都归一（不是只认哨兵）⇒ 顺带兜住
 *   `undefined`、`null`、后端回了个对象等同类问题。
 */

/**
 * 期待**数组**的载荷归一：不是数组（含哨兵 / undefined / null）⇒ 空数组。
 *
 * ⚠️ 调用方**必须**用它，而不是直接 `for (const x of action.payload)` ——
 *   那正是本 bug 的现场。
 */
export function toDataArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/**
 * 期待**单个对象**的载荷归一：哨兵 / null / undefined / 数组 ⇒ `null`。
 *
 * ⚠️ 哨兵**必须**归成 `null`（而不是「一个假的对象」）：
 *   它会被存进 `state.xxx[key]` ⇒ 下游读 `status?.status` 拿到 `undefined`
 *   ⇒ 界面把「没数据」当成「数据不对」。
 */
export function toDataObject<T>(value: unknown): T | null {
  if (isNativeUnavailableResult(value)) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as T;
}

// ── public API ───────────────────────────────────────────────────────

/**
 * Invoke a Tauri command. In Tauri mode this calls the native IPC layer.
 * In Web mode it forwards to the Pi Gateway sidecar via HTTP.
 *
 * Usage: `import { invoke } from '@/services/tauri';`
 */
export async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const platform = getPlatform();

  if (platform === 'tauri') {
    // ⭐ plan 076 W3/W4：**业务命令已由 sidecar 托管** ⇒ 走 gateway。
    //   （浏览器形态本来就只有这一条路 ⇒ 两种形态**同一条代码路径**。）
    //
    // ⭐ **测试环境默认走原生 IPC**：vitest 里没有真 gateway，
    //   走 HTTP 只会得到连接错误 ⇒ 大量既有测试（它们断言的是
    //   「前端用正确的参数调了这条命令」）会假红。
    //   ⇒ 路由本身由 `tauriCommandRouting.test.ts` 单独验证 ——
    //     那个测试显式设 `window.__CLAWDAO_FORCE_GATEWAY_ROUTING__ = true`。
    const forceGatewayRouting =
      typeof window !== 'undefined' &&
      !!(window as unknown as Record<string, unknown>).__CLAWDAO_FORCE_GATEWAY_ROUTING__;
    const inTestWithoutOptIn =
      import.meta.env?.MODE === 'test' && !forceGatewayRouting;

    // ⭐⭐⭐ v1.0.36 / plan 135 —— **原生旁路**（先于 gateway 路由判定）。
    //
    //   这批命令（fs 族 + 宿主信息族）在桌面形态下**必须**走 Rust 原生 IPC
    //   ⇒ Rust 用**自己独立的连接池** ⇒ 渲染进程的 WKWebView 每主机 6 条
    //   连接池被 SSE 占满时，它们照样通。
    //
    //   ⭐ 真机 2026-11-20：webview 对 `127.0.0.1:5291` 恰好 6 条 ESTABLISHED
    //   （逐连接字节差分显示全是 SSE 心跳）⇒ 池 6/6 占满 ⇒ 走 fetch 的
    //   `list_directory` **排队等一个永不到来的 socket** ⇒ 右栏「空间」的
    //   目录树永远转圈、零报错。
    //
    //   ⚠️ 浏览器形态**不受影响**（web 分支不查这张表 ⇒ 仍走 gateway 的 HTTP）。
    if (GATEWAY_NATIVE_BYPASS_COMMANDS.has(cmd) && !inTestWithoutOptIn) {
      // ⭐⭐ plan 119 的**就绪闸门**同样适用（冷启动竞态）：
      //   渲染层可能比 sidecar 先跑 ⇒ 不等的话，每一条命令都会被**连接被拒**。
      //   （探针只问 **Rust 内存里的状态** ⇒ 不碰网络 ⇒ 不会踩连接池。）
      const readiness = await ensureSidecarReady();
      if (!readiness.ready) {
        throw new Error(
          `[tauri/ipc] 本地服务（sidecar）没起来${readiness.reason ? '：' + readiness.reason : ''}。` +
            '请重启桌面端；若反复出现，多半是本地服务端口被别的 ClawDao 实例占着。',
        );
      }
      const outcome = await invokeViaNativeIpc(cmd, args, {
        // 原生出口（绕开路由表）—— 与 `gateway_post` 那条通道同一个道理。
        nativeInvoke: (c, a) => invokeNative(c, a),
        // IPC 不可用时的回落（老桌面端 / dev 形态）⇒ 命令从未到达 sidecar ⇒ 安全。
        fallback: (c, a) => webInvoke(c, a),
      });
      if (outcome.kind === 'ok') return outcome.value as T;
      if (outcome.kind === 'native-unavailable') {
        // ⭐ 与 `webInvoke` 的 503 契约**同形**（`isNativeUnavailableResult` 认它）。
        return {
          webMode: true,
          available: false,
          error: outcome.message,
        } as T;
      }
      throw new Error(outcome.message);
    }

    if (GATEWAY_HOSTED_COMMANDS.has(cmd) && !inTestWithoutOptIn) {
      const result = await webInvoke(cmd, args);
      // gateway 说「这条命令我还没有」⇒ 回退原生 IPC（Rust 那边还在）。
      if (
        result &&
        typeof result === 'object' &&
        (result as Record<string, unknown>).__fallbackToNative === true
      ) {
        return tauriInvoke<T>(cmd, args);
      }
      return result as T;
    }
    return tauriInvoke<T>(cmd, args);
  }

  if (platform === 'web') {
    // Log first occurrence to help debugging
    console.warn(`[tauri] Running in Web mode — command "${cmd}" proxied via HTTP`);
    return webInvoke(cmd, args) as Promise<T>;
  }

  throw new Error(
    `[tauri] invoke("${cmd}") called in a non-browser environment. ` +
    `This module is only designed for browser/renderer contexts.`,
  );
}

/**
 * ⭐⭐⭐ **原生 IPC 出口** —— 绕开命令路由表，直接打 Tauri。
 *
 * `invoke()` 的路由表把**大部分**命令改道到 gateway（HTTP）。但有两条命令
 * **必须**走原生 IPC，路由表对它们是有害的：
 *
 * - `gateway_get_token` —— **自依赖**（那条 HTTP 路由本身要 token ⇒ 无限递归
 *   ⇒ 渲染进程 OOM）；见上面 `getWebAuthToken()` 的注释；
 * - `get_app_version` —— **启动竞态 + 鉴权**（2026-10-24 用户实测：桌面端
 *   mount 时 sidecar 还没起来 ⇒ 版本号永远 `'0.0.0'` ⇒ 而更新检查被那个
 *   哨兵值挡住 ⇒ 「检测更新」从来没跑过）。详见 `services/appVersion.ts`。
 *
 * ⇒ 版本号这类「**当前二进制自己的属性**」必须从原生 IPC 取 —— 它既不依赖
 *   sidecar 起来没有，也不依赖 HTTP 与鉴权。
 *
 * 浏览器形态**没有**原生 IPC ⇒ 这里直接抛错（调用方负责回退到 gateway 路由）。
 */
export async function invokeNative<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (getPlatform() !== 'tauri') {
    throw new Error(
      `[tauri] invokeNative("${cmd}") 只能在 Tauri runtime 里调用；` +
        `浏览器形态请走 invoke()（gateway 代理）。`,
    );
  }
  return tauriInvoke<T>(cmd, args);
}

/**
 * Check whether we're in Tauri or Web mode.
 * Useful for conditional UI (e.g. hide Tauri-specific controls in Web mode).
 */
export function isTauriMode(): boolean {
  return getPlatform() === 'tauri';
}

export function isWebMode(): boolean {
  return getPlatform() === 'web';
}

/** The base URL of the Pi Gateway sidecar (web mode only). */
export function getGatewayBase(): string {
  return GATEWAY_BASE;
}

// ── Tauri event bridge (Web mode) ────────────────────────────────────

/**
 * Subscribe to a Tauri event in Web mode by connecting to the sidecar's
 * SSE stream. Returns an unsubscribe function (no-op in Tauri mode since
 * native event system is used).
 *
 * In Tauri mode, use `@tauri-apps/api/event` directly.
 */
export async function subscribeTauriEventWeb(
  eventName: string,
  callback: (payload: unknown) => void,
): Promise<() => void> {
  if (getPlatform() !== 'web') {
    return () => {}; // no-op in Tauri mode
  }

  const url = `${GATEWAY_BASE}/api/tauri/events/${encodeURIComponent(eventName)}`;
  try {
    const response = await fetch(url, {
      headers: { Accept: 'text/event-stream' },
    });
    if (!response.ok) {
      console.warn(`[tauri] Event subscription failed for "${eventName}": HTTP ${response.status}`);
      return () => {};
    }

    const reader = response.body?.getReader();
    if (!reader) return () => {};

    const decoder = new TextDecoder();
    let buffer = '';

    const processEvents = () => {
      // Parse SSE lines: "data: {...}\n\n"
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('data: ')) {
          try {
            const payload = JSON.parse(line.slice(6));
            callback(payload);
          } catch { /* ignore malformed lines */ }
        }
      }
    };

    // Start reading loop
    const read = async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          processEvents();
        }
      } catch {
        // Stream closed
      }
    };
    read();

    return () => {
      reader.cancel();
    };
  } catch (err) {
    console.warn(`[tauri] Event subscription error for "${eventName}":`, err);
    return () => {};
  }
}

// ── Tauri 事件面：唯一出口（plan 090 W1）─────────────────────────────
//
// ## 为什么必须收敛
//
// 2026-11-05 用户实测：`yarn dev:desktop` 起着，另开浏览器访问 `:6001`
// ⇒ 右下角连弹 4 条「未捕获异常 / Promise 拒绝」，栈顶是
// `listen → transformCallback → window.__TAURI_INTERNALS__` 为 undefined。
// 根因：**24 个源码文件**直接 `import … from '@tauri-apps/api/event'`，
// 浏览器里没有 `__TAURI_INTERNALS__` ⇒ 每次挂载必抛（async ⇒ unhandledrejection
// ⇒ 崩溃采集 E3）。`invoke` 早就收敛了（plan 076 W1），**事件面漏了**。
//
// ## 浏览器形态的语义：同页事件总线（不是 no-op）
//
// 这些事件里有一批是**同一窗口内**的 emit → listen（市场安装任务、语音握手、
// `session:activated` …）⇒ 浏览器只有**一个窗口**，同页总线**语义等价**；
// 而 no-op 会让这些流程「静默哑掉」——比抛错更难查。
//
// ⚠️ 为什么**不**用 `subscribeTauriEventWeb()`（本文件上面那个 SSE 版）：
// 它是**每事件一条 SSE** ⇒ 直接撞 plan 076 §3.6.31 的
// 「同 origin 并发连接 ≤ 6 / 全仓只许 1 处开 SSE」守卫
// （`sse-connection-budget.test.ts`）。而这些事件在浏览器里**本来就不存在**
// （由 Rust / 托盘 / 多窗口发出）⇒ 不该去后端要。

type AnyEventHandler = (event: TauriEvent<unknown>) => void;

const webEventBus = new Map<string, Set<AnyEventHandler>>();
let webEventSeq = 0;

function dispatchWebEvent(event: string, payload: unknown): void {
  const handlers = webEventBus.get(event);
  if (!handlers || handlers.size === 0) return;
  // 快照一份：handler 里 unlisten 自己不该打断本轮派发。
  const envelope: TauriEvent<unknown> = { event, id: ++webEventSeq, payload };
  for (const handler of [...handlers]) {
    try {
      handler(envelope);
    } catch (err) {
      // 单个订阅者炸了不许连累其它订阅者 / 不许污染 emit 的调用方。
      console.error(`[tauri] web 形态事件 "${event}" 的订阅者抛错：`, err);
    }
  }
}

/**
 * 订阅一个 Tauri 事件 —— **全仓唯一入口**。
 *
 * - Tauri 形态：原样转给原生（行为零变化）。
 * - 浏览器形态：同页事件总线（见上面的说明），`unlisten` 真实生效。
 */
export async function listen<T = unknown>(
  event: string,
  handler: (event: TauriEvent<T>) => void,
): Promise<UnlistenFn> {
  if (getPlatform() === 'tauri') {
    return tauriListen<T>(event, handler);
  }
  const wrapped = handler as AnyEventHandler;
  let set = webEventBus.get(event);
  if (!set) {
    set = new Set<AnyEventHandler>();
    webEventBus.set(event, set);
  }
  set.add(wrapped);
  return () => {
    const current = webEventBus.get(event);
    if (!current) return;
    current.delete(wrapped);
    if (current.size === 0) webEventBus.delete(event);
  };
}

/**
 * 广播一个 Tauri 事件 —— **全仓唯一入口**（浏览器形态 = 同页派发）。
 */
export async function emit<T = unknown>(event: string, payload?: T): Promise<void> {
  if (getPlatform() === 'tauri') {
    return tauriEmit(event, payload);
  }
  dispatchWebEvent(event, payload);
}

/**
 * 定向广播一个 Tauri 事件 —— **全仓唯一入口**。
 *
 * ⭐ 浏览器形态只有一个窗口 ⇒ `target` 被忽略（同页派发即语义等价）。
 * ⚠️ 参数类型直接取原生实现的第一参（`EventTarget | string`），不手抄。
 */
export async function emitTo<T = unknown>(
  target: Parameters<typeof tauriEmitTo>[0],
  event: string,
  payload?: T,
): Promise<void> {
  if (getPlatform() === 'tauri') {
    return tauriEmitTo(target, event, payload);
  }
  dispatchWebEvent(event, payload);
}

// ── type augmentation ─────────────────────────────────────────────────

declare global {
  interface Window {
    __TAURI_INTERNALS__?: {
      invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
    };
    // Tauri 2.x sets this too
    __TAURI__?: {
      invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
    };
  }
}