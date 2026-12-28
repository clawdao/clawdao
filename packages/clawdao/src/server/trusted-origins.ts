/**
 * `trusted-origins.ts` —— **「哪些浏览器 origin 算自己人」的唯一真相源**。
 *
 * ## 为什么必须只有一份
 *
 * gateway 对「来源」有**两套判据**，分属两个中间件：
 *
 * | 判据 | 在哪 | 它回答的问题 |
 * |---|---|---|
 * | **CORS 白名单**（`ALLOWED_ORIGINS`） | `launcher.ts` 的 `cors()` | 「浏览器**能不能读**我的响应」 |
 * | **来源围栏**（`checkOrigin`） | `auth.ts` 的 `originGuard` / `writeGuard` | 「这个请求**算不算**本机的请求」 |
 *
 * 两者**语义不同**，但「谁是自己人」这个**名单必须相同** ——
 * 否则就会出现「CORS 允许它读、围栏却把它 403 掉」的自相矛盾。
 *
 * ⭐ 这个坑本仓踩过**两次**，都是同一个形状：
 *
 * 1. **2026-10-22（桌面端）**：webview 的 origin 是 `tauri://localhost` /
 *    `http://tauri.localhost` ⇒ 永远不等于 gateway 的 Host ⇒ 围栏拒收 ⇒
 *    桌面端调任何 `originGuard` 路由都 403。当时在 `checkOrigin` 里**补了一张**
 *    `TAURI_WEBVIEW_ORIGINS` 表（判断对齐了，但**名单还是两份**）。
 * 2. **2026-11-05（dev 桌面端，本次）**：页面由 Vite 发到
 *    `http://127.0.0.1:6001`，但 `getGatewayUrl()` 在 Tauri runtime 里**永远**
 *    返回绝对地址（`gatewayBase.ts` 有 Windows 实测定下的规矩）⇒ 请求直接打到
 *    gateway 的**开发端口 5292** ⇒ `Origin: http://127.0.0.1:6001` vs
 *    `Host: 127.0.0.1:5292` ⇒ 命中「同 host 不同端口也算跨源」那条规则 ⇒
 *    `403 {"error":"Forbidden: origin/host mismatch: origin=127.0.0.1:6001 host=127.0.0.1:5292"}`
 *    （用户实测：`GET /api/memory/cron/pending`，响应体**恰好 86 字节** ⇒ 可逐字对上）。
 *    而 `http://127.0.0.1:6001` **本来就在** CORS 白名单里 ⇒ 又是判据不一致。
 *
 * ⇒ 结论：**名单只留一份**，CORS 与 `checkOrigin` 都从这里取。
 *
 * ## ⭐ 为什么不改前端（让 dev 桌面端走 Vite 的 `/api` 反代）
 *
 * 那需要 `getGatewayUrl()` 在「Tauri runtime **且** 页面在 6001」时返回相对路径
 * —— 等于重新引入「按协议/端口猜形态」的分叉，而 `gatewayBase.ts` 的整段注释
 * 就是在说这条路会错（Windows 的 `http://tauri.localhost` 被猜成同源 ⇒ 每个
 * `/api/*` 都拿到 SPA 的 `index.html`）。服务器侧对齐名单是**一处改动、
 * 覆盖所有路由**，不新增形态判断。
 *
 * ## ⚠️ 安全性：多信任一个 origin 意味着什么
 *
 * `http://127.0.0.1:6001` 只可能是**本机的 Vite dev server**：
 *   · 远程页面**无法**把自己的 origin 说成它（`Origin` 由浏览器赋值）；
 *   · 想在这个 origin 上放内容，攻击者得先拿到本机 6001 端口
 *     —— 那已经是「本机代码执行」，gateway 的 token 早就暴露了；
 *   · 而且 CORS 白名单**早就**给了它同等信任（能读响应体）。
 *
 * ⚠️ 仍然**不**放开「任意本机端口」：白名单是**枚举**，不是 `127.0.0.1:*`。
 *   `origin/host mismatch` 那条规则对**不在名单里**的本机端口照旧生效
 *   （守卫见 `__tests__/trusted-origins.test.ts` 的 G2）。
 */

/**
 * Vite dev server 的端口（**dev 桌面端页面的 origin 端口**）。
 *
 * ⚠️ 三个地方必须一致（守卫 `trusted-origins.test.ts` 的 G4 会读源码比对）：
 *   · 这里
 *   · `packages/web/vite.config.ts` 的 `server.port`（`strictPort: true`）
 *   · `apps/desktop/src-tauri/tauri.conf.json` 的 `build.devUrl`
 */
export const DEV_FRONTEND_PORT = 6001;

/**
 * ⭐⭐⭐ **Tauri webview 的 origin**（2026-10-22 实测）。
 *
 * 桌面端 webview 的 origin **永远不等于** gateway 自己的 origin：
 *   · macOS/Linux：自定义协议 `tauri://localhost`
 *   · **Windows**：`http://tauri.localhost`（WebView2 只认 http/https origin）
 */
export const TAURI_WEBVIEW_ORIGINS: ReadonlySet<string> = new Set([
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
]);

/**
 * **Vite dev 前端的 origin**（2026-11-05 实测的 dev 桌面端 403）。
 *
 * 页面在 `:6001`，gateway 在 dev 端口 `:5292` ⇒ 跨源，但**是自家形态**。
 */
export const VITE_DEV_ORIGINS: ReadonlySet<string> = new Set([
  `http://127.0.0.1:${DEV_FRONTEND_PORT}`,
  `http://localhost:${DEV_FRONTEND_PORT}`,
]);

/**
 * 应用自己那几个 **webview / dev server** origin（与端口无关的那些）。
 *
 * ⭐ `checkOrigin()` 用它放行；CORS 白名单也把它们算进去。
 *
 * @param origin 请求的 `Origin` 头（原样，未规范化）
 * @returns 是「自己人」⇒ true
 */
export function isTrustedAppOrigin(origin: string): boolean {
  return TAURI_WEBVIEW_ORIGINS.has(origin) || VITE_DEV_ORIGINS.has(origin);
}

/**
 * CORS 白名单（**枚举**，不是通配）。
 *
 * @param gatewayPort gateway 当前监听的端口（dev ⇒ 5292 / prod ⇒ 5291）
 *   —— ⚠️ 必须用**运行时端口**：写死 5291 会让「gateway 托管前端」在 dev 下
 *   被自己的 CORS 拦掉（2026-10-23 实测）。
 * @returns 可被 CORS 放行的 origin 集合
 */
export function buildAllowedOrigins(gatewayPort: number): Set<string> {
  return new Set([
    // gateway 自己托管前端时，页面 origin 就是它（浏览器形态 ⇒ 同源，其实用不上 CORS）
    `http://127.0.0.1:${gatewayPort}`,
    `http://localhost:${gatewayPort}`,
    // app 自己的 webview / dev server origin（与端口无关）
    ...TAURI_WEBVIEW_ORIGINS,
    ...VITE_DEV_ORIGINS,
  ]);
}
