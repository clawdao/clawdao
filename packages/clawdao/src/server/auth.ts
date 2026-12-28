/**
 * gateway 的**鉴权与会话** —— plan 076 W1（单源化）。
 *
 * ## 这一版变了什么
 *
 * | | 迁移前 | 现在 |
 * |---|---|---|
 * | 令牌传递 | `Authorization: Bearer <token>` + `localStorage['pi_gateway_token']` | **HttpOnly cookie**（`SameSite=Strict`）为主，Bearer 仍兼容 |
 * | CORS | 通配全开 | **换成严格白名单**（同源时不起作用；W6 之后可整个删掉）⇒ 加 `Origin`/`Host` 校验防 CSRF / DNS rebinding |
 * | 无鉴权路由 | 12 条裸奔 | 逐条补上（`/api/health` 除外 —— 它是健康探针） |
 *
 * ## ⭐ 为什么 token 要改成 HttpOnly cookie
 *
 * 浏览器形态下，**前端与 gateway 同源**（gateway 托管前端静态资源）⇒
 * 浏览器会自动带上 cookie ⇒ 前端**不需要**把 token 放进 JS 可读的存储。
 *
 * 而 `localStorage` 里的 token 对**任何**跑在同源下的脚本可见
 * （包括被 XSS 注入的脚本）⇒ HttpOnly cookie 把这个面关掉。
 *
 * ⭐ 兼容性：Bearer 头**仍然接受** ——
 *   CLI（plan 076 W5 的 `clawdao agent`）、curl、EventSource（不能带自定义头）
 *   都靠它。cookie 是**新增**的一条路，不是替换。
 *
 * ## ⭐ Origin / Host 校验（防 CSRF 与 DNS rebinding）
 *
 * 危险场景：本机跑着 gateway（127.0.0.1:5291），用户开着一个**恶意网页**。
 * 恶意网页可以让浏览器 `fetch('http://127.0.0.1:5291/api/...')`。
 * - `SameSite=Strict` 让**跨站**请求不带 cookie ⇒ 第一道防线；
 * - 但 **DNS rebinding**（把恶意域名解析到 127.0.0.1）会让请求变成**同源**
 *   ⇒ cookie 会被带上 ⇒ 需要第二道防线：
 *   **校验 `Origin`/`Host` 必须是本 gateway 自己的地址**。
 *
 * ⇒ 这两条校验对**所有**写操作（以及带 cookie 的读）强制执行。
 */

import type { Context, MiddlewareHandler, Next } from 'hono';
import { randomBytes } from 'crypto';
import { existsSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from 'fs';
import { resolve as resolvePath } from 'path';

import { getClawdaoConfigHome } from './paths';
import { TAURI_WEBVIEW_ORIGINS, isTrustedAppOrigin } from './trusted-origins';

/** 会话 cookie 的名字。 */
export const SESSION_COOKIE = 'clawdao_session';

/**
 * ⭐ **「哪些 origin 算自己人」的唯一真相源已搬到 `trusted-origins.ts`。**
 *
 * 为什么搬：这张名单必须与 CORS 白名单**完全相同**，而它们原本分散在两个
 * 中间件里（`launcher.ts` 的 `ALLOWED_ORIGINS` vs 本文件的 `checkOrigin`）。
 * 两次实际事故都是「CORS 放行、围栏拒收」：
 *   · 2026-10-22 桌面端（`tauri://localhost`）
 *   · 2026-11-05 dev 桌面端（`http://127.0.0.1:6001` ⇒ gateway `:5292`，
 *     实测 `403 {"error":"Forbidden: origin/host mismatch: …"}`，响应体 86 字节）
 *
 * ⇒ 现在两个消费者都读同一份（见 `trusted-origins.ts` 的文件头）。
 */
export { TAURI_WEBVIEW_ORIGINS } from './trusted-origins';

/** 令牌落盘的位置（与迁移前一致）。 */
// ⭐ 位置与迁移前**逐字一致**（`~/.clawdao/agent-server.token`）——
//   换了位置 ⇒ 重启后令牌变了 ⇒ 前端 localStorage 里的旧令牌失效。
const TOKEN_FILE = resolvePath(getClawdaoConfigHome(), 'agent-server.token');

/**
 * 解析 bearer 令牌。
 *
 * 查找顺序：
 *   1. `PI_GATEWAY_TOKEN` 环境变量（运维覆盖，例如 Tauri 拉起时）
 *   2. 已持久化的 `~/.clawdao/.agent-server.token`（跨重启稳定）
 *   3. `CLAWDAO_AGENT_SERVER_OPEN=1` ⇒ 返回空串（**显式**的开放模式逃生门）
 *   4. 否则：生成一个新的随机令牌并持久化（0600）
 */
export function getAuthToken(): string {
  const envToken = process.env.PI_GATEWAY_TOKEN;
  if (envToken) return envToken;
  if (process.env.CLAWDAO_AGENT_SERVER_OPEN === '1') return '';
  if (existsSync(TOKEN_FILE)) {
    try {
      const persisted = readFileSync(TOKEN_FILE, 'utf-8').trim();
      if (persisted) return persisted;
    } catch (err) {
      console.warn('[gateway] failed to read persisted token:', err);
    }
  }
  const fresh = randomBytes(32).toString('hex');
  try {
    mkdirSync(resolvePath(getClawdaoConfigHome()), { recursive: true, mode: 0o700 });
    writeFileSync(TOKEN_FILE, fresh + '\n', { encoding: 'utf-8', mode: 0o600 });
    try {
      chmodSync(TOKEN_FILE, 0o600);
    } catch {
      /* best-effort */
    }
    console.log(`[gateway] generated new auth token at ${TOKEN_FILE}`);
  } catch (err) {
    console.warn('[gateway] failed to persist auth token (token only valid for this run):', err);
  }
  return fresh;
}

/** 从 `Cookie` 头里取会话 cookie 的值。 */
export function readSessionCookie(c: Context): string | null {
  const raw = c.req.header('Cookie') ?? c.req.header('cookie');
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (name === SESSION_COOKIE) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

/** 从请求里取令牌：Bearer 头优先，其次会话 cookie。 */
export function extractToken(c: Context): string | null {
  const auth = c.req.header('Authorization');
  if (auth && auth.startsWith('Bearer ')) return auth.slice('Bearer '.length).trim();
  if (auth && auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return readSessionCookie(c);
}

/**
 * 给响应**种下**会话 cookie（HttpOnly）。
 *
 * ⭐ 只在「请求本身是可信的」时候才种 —— 调用点负责先过 `originGuard`。
 */
export function setSessionCookie(c: Context): void {
  const token = getAuthToken();
  if (!token) return; // 开放模式 ⇒ 没有会话可言
  c.header(
    'Set-Cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict`,
  );
}

/**
 * `Origin` / `Host` 校验（防 CSRF 与 DNS rebinding）。
 *
 * 规则：
 *   - 没有 `Origin` 头（curl / CLI / 纯服务端调用）⇒ **放行**
 *     （那道门是给浏览器里的恶意脚本准备的，不是给命令行准备的）；
 *   - 有 `Origin` ⇒ 它必须是本 gateway 自己的 origin
 *     （同 host + 允许的端口）。
 *   - `Host` 必须是 `127.0.0.1` / `localhost` / `::1`（本机形态）。
 *
 * @returns 通过时返回 `null`；不通过时返回一段可读的拒绝理由。
 */
export function checkOrigin(c: Context): string | null {
  const origin = c.req.header('Origin');
  const host = c.req.header('Host') ?? '';

  // Host 必须是本机（gateway 只监听本机）。
  const hostName = host.replace(/:\d+$/, '');
  if (hostName && !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(hostName)) {
    return `unexpected Host header: ${host}`;
  }

  if (!origin || origin === 'null') return null;

  // ⭐⭐⭐ 应用自己的 webview / dev server origin ⇒ 放行。
  //
  //   它们**本来就不可能**等于 gateway 的 Host：
  //     · 桌面端 webview ⇒ `tauri://localhost` / `http://tauri.localhost`
  //     · dev 桌面端（Vite 发页面、`getGatewayUrl()` 在 Tauri 里返回绝对地址）
  //       ⇒ `http://127.0.0.1:6001`，而 gateway 在 dev 端口 `:5292`
  //   ⇒ 名单与 CORS 白名单同源（`trusted-origins.ts`），Host 必须是本机那条仍在。
  if (isTrustedAppOrigin(origin)) return null;

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return `malformed Origin header: ${origin}`;
  }
  const originHostName = originHost.replace(/:\d+$/, '');
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(originHostName)) {
    return `cross-origin request rejected: ${origin}`;
  }
  // 同 host 但端口不同 ⇒ 仍是跨源（典型：恶意网页起在另一个端口）。
  if (host && originHost !== host) {
    return `origin/host mismatch: origin=${originHost} host=${host}`;
  }
  return null;
}

/**
 * 鉴权中间件：Bearer 头或会话 cookie 都要能过。
 *
 * ⚠️ **不**在这里做 Origin 校验 —— 那件事由 `originGuard` 单独做，
 *   原因是「无 Origin 的命令行调用」必须能用（CLI 就是这种）。
 */
/**
 * ⭐⭐ v1.0.35 —— **鉴权中间件的契约类型**（路由注册器用它声明形参）。
 *
 * ## 为什么不能写 `Promise<void>`
 *
 * 真实实现 {@link authMiddleware} 在鉴权失败时是 `return c.json(..., 401)`
 * （Hono 里这叫「短路返回」）⇒ 真实返回类型是
 * `Promise<void | Response & TypedResponse<…>>` ⇒
 * 形参若声明成 `(c, next) => Promise<void>`，**类型就是在撒谎**
 * ⇒ 调用方只能靠 `as never` 糊过去（launcher.ts 原来就是这么写的）。
 *
 * ⇒ 这里给出**真值类型**：Hono 自己的 `MiddlewareHandler`
 * （`Promise<Response | void>` ⇒ 短路返回与放行都合法）。
 */
export type AuthMiddleware = MiddlewareHandler;

export async function authMiddleware(c: Context, next: Next) {
  const token = getAuthToken();
  if (!token) {
    // ⭐⭐ 安全审计 2026-12-07：fail-open 仅在「显式开放模式」生效。
    //   生产环境（NODE_ENV=production）即使有人误设
    //   CLAWDAO_AGENT_SERVER_OPEN=1 也**必须**拒绝，防止被诱导关鉴权。
    //   正常路径 getAuthToken() 总会生成 32B token ⇒ 此分支只在逃生门命中。
    if (process.env.NODE_ENV === 'production') {
      console.error('[auth] refusing open (unauthenticated) mode in production');
      return c.json({ error: 'Authentication is required in production' }, 503);
    }
    // 没有配置鉴权 —— 开发模式
    return next();
  }
  const provided = extractToken(c);
  if (!provided) {
    return c.json({ error: 'Missing Authorization header or session cookie' }, 401);
  }
  if (provided !== token) {
    return c.json({ error: 'Invalid token' }, 403);
  }
  return next();
}

/**
 * Origin/Host 守卫 —— 用在**所有**会改状态的路由前面。
 *
 * ⭐ 为什么它和 `authMiddleware` 分开：
 *   「你是谁」（鉴权）与「你从哪来」（来源）是**两个**判据。
 *   合成一个之后，CLI（无 Origin）会被误伤，或者浏览器的 CSRF 防护被稀释。
 */
export async function originGuard(c: Context, next: Next) {
  const reason = checkOrigin(c);
  if (reason) {
    return c.json({ error: `Forbidden: ${reason}` }, 403);
  }
  return next();
}

/**
 * 「写操作」的标准守卫 = Origin 校验 + 鉴权。
 *
 * ⭐ 顺序有意为之：**先验来源再验身份** ——
 *   一个 CSRF 尝试根本不该走到「令牌无效」那一步（那会把 401/403 的语义搅乱）。
 */
export async function writeGuard(c: Context, next: Next) {
  const reason = checkOrigin(c);
  if (reason) {
    return c.json({ error: `Forbidden: ${reason}` }, 403);
  }
  return authMiddleware(c, next);
}
