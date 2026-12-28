/**
 * gateway base URL 的**唯一事实来源** —— plan 076 W1（单源化）。
 *
 * ## 为什么单独一个文件
 *
 * ⭐ 因为**它必须不受任何 mock 影响**。
 *
 * `services/http/gatewayService.ts` 在测试里经常被整体 mock 掉
 * （`vi.mock('.../gatewayService', () => ({ fetchWithAuth }))` 之类）。
 * 若 `getGatewayUrl` 住在那里，任何**间接**用到它的模块都会在测试里
 * 撞上 `getGatewayUrl is not a function` —— 实测（2026-10-21）改 import 那一步
 * 一次性打挂 7 个测试文件。
 *
 * ⇒ 把它单独放一个**没有依赖、不会被人 mock**的小模块：
 *   谁需要 base URL 就 import 它，与 gatewayService 的 mock 完全解耦。
 *
 * ## 语义
 *
 * | 页面形态 | origin | 返回值 | 理由 |
 * |---|---|---|---|
 * | **浏览器形态**（目标形态） | `http://127.0.0.1:5291` | `''`（相对） | gateway 自己托管前端 ⇒ 同源 ⇒ 不需要 CORS |
 * | **dev 形态** | `http://127.0.0.1:6001`（Vite） | `''`（相对） | Vite 加了 `/api` 反向代理 ⇒ 同样同源 |
 * | **Tauri 生产形态**（W6 之前） | `tauri://localhost`（macOS/Linux）<br>`http://tauri.localhost`（**Windows**） | `http://127.0.0.1:5291` | 与 gateway 跨源 ⇒ 必须绝对地址 |
 *
 * W6 会把 Tauri webview 改成加载 `http://127.0.0.1:5291` ⇒ 那时最后一行也消失。
 *
 * ⭐⭐⭐ **2026-10-22 实测的真 bug（Windows 专属）**：
 *
 *   W1 之前这里的实现**永远**返回绝对地址（`http://127.0.0.1:5291`）⇒
 *   桌面端一直是对的。W1 改成「**http(s) 页面 ⇒ 相对路径**」⇒ 而 **Windows 的
 *   Tauri webview 的 origin 恰好是 `http://tauri.localhost`（协议也是 http:）**
 *   ⇒ 被误判成「同源」⇒ 相对路径打到了 **webview 自己**。
 *
 *   实测（WebView2 远程调试抓的页面事实）：
 *     `fetch('/api/health')` → **200 text/html + `<!DOCTYPE html>`**
 *         ⇒ 拿到的是 Tauri 资源协议的 **SPA 兜底 index.html**，不是 gateway 的 JSON；
 *     `fetch('http://127.0.0.1:5291/api/health')` → **200 application/json** ✔
 *     ⇒ 页面 `performance` 里**所有** `/api/*` 请求的 URL 都是
 *       `http://tauri.localhost/api/...` ⇒ **每一个**都拿到了 HTML。
 *
 *   ⇒ 后果：桌面端**每一个** gateway 承载的命令都坏掉（`org_list` / `stage_get` /
 *     `/api/sessions` …），而 UI 看着正常（引导页是静态资源，不依赖 gateway）
 *     ⇒ **「装出来能跑」是假的**。
 *
 *   ⇒ macOS/Linux 没暴露，是因为它们的 webview 协议是 `tauri:`（不是 http:）
 *     ⇒ 老逻辑「不是 http(s) ⇒ 绝对地址」刚好蒙对。
 *
 *   ⇒ 修法：**只要在 Tauri runtime 里，就用绝对地址** —— 与协议无关。
 *     （W6 之后 webview 会加载 `http://127.0.0.1:5291` ⇒ 绝对地址恰好等于
 *      页面自身 origin ⇒ 仍是同源请求 ⇒ 这条规则在 W6 之后继续成立。）
 *
 * ## ⭐ dev 与 prod 用**不同端口**（2026-10-23）
 *
 *   用户实测：本机跑着**生产版**（sidecar 在 5291），再开 `yarn dev:desktop`
 *   ⇒ **生产版被杀了**。根因是两侧**共用同一个端口** ⇒ dev 启动时走
 *   「端口被占 ⇒ 清掉占用者」⇒ 生产实例也是「自家进程」⇒ 放行 ⇒ 被杀。
 *
 *   ⇒ 现在：**生产 5291 / 开发 5292**（唯一数据源是
 *   `packages/clawdao/manifest.json` 的 `ports` 块；TS 侧常量见
 *   `@clawdao/clawdao/shared/gateway-ports`）。
 *
 *   ⇒ 本文件的 `DEFAULT_GATEWAY_PORT` 必须**跟着构建形态变**：
 *   dev 构建（vite dev server）⇒ 5292（打 dev 的 sidecar），
 *   生产构建 ⇒ 5291。
 */

import { DEV_GATEWAY_PORT, PROD_GATEWAY_PORT } from '@clawdao/clawdao/shared/gateway-ports';

/**
 * ⭐ 当前构建是不是「开发态」。
 *
 * 判据用 `import.meta.env.MODE`（**不是** `import.meta.env.DEV`）：
 * - `MODE === 'development'` ⇒ vite dev server（`yarn dev` / `yarn dev:desktop`）
 * - `MODE === 'production'`  ⇒ `vite build`（桌面端 bundle / npm 包托管的前端）
 * - `MODE === 'test'`        ⇒ vitest
 *
 * ⚠️ 不用 `DEV` 的原因：`DEV` 在 vitest 里**也是 true** ⇒ 测试会拿到
 * **开发端口** ⇒ 「生产形态的契约」（5291）在测试里就测不到了。
 */
const IS_DEV_BUILD = import.meta.env.MODE === 'development';

/**
 * ⭐ 构建期注入的 gateway 端口（由 `vite.config.ts` 注入）。
 *
 * 值 = `.env*` 覆盖层 → manifest 默认（与 Rust 侧同一套规则）⇒
 * **用户改了 `.env` 里的端口，前端第一次请求就打到正确的端口**
 * （不用等 `gateway_status` 回填才纠正）。
 *
 * ⚠️ `typeof` 守卫：万一 define 缺失（不在 vite 里跑），落回常量兜底
 *    而不是抛 ReferenceError 把整个前端带崩。
 */
declare const __CLAWDAO_GATEWAY_PORT__: number | undefined;

const INJECTED_GATEWAY_PORT: number | null =
  typeof __CLAWDAO_GATEWAY_PORT__ === 'number' ? __CLAWDAO_GATEWAY_PORT__ : null;

/**
 * gateway 的默认端口（与 `packages/clawdao/manifest.json` 的 `ports` 块一致）。
 *
 * ⚠️ 这是**兜底默认值** —— 真正的端口由 `gateway_status` 运行时回填
 * （见 `cacheGatewayEndpoint`）⇒ 端口被改过 / 被环境变量覆盖时，
 * 第一次状态轮询之后就会用真实端口。
 */
export const DEFAULT_GATEWAY_PORT =
  INJECTED_GATEWAY_PORT ?? (IS_DEV_BUILD ? DEV_GATEWAY_PORT : PROD_GATEWAY_PORT);

/** gateway 的默认主机。 */
export const DEFAULT_GATEWAY_HOST = '127.0.0.1';

/** 运行时可被 `refreshGatewayUrl()` 更新（端口未必是默认值）。 */
let _cachedPort: number | null = null;
let _cachedHostname: string | null = null;

/** 由 gatewayService 在轮询到状态后写入。 */
export function cacheGatewayEndpoint(port: number, hostname: string): void {
  _cachedPort = port;
  _cachedHostname = hostname || DEFAULT_GATEWAY_HOST;
}

/** 当前应该拼在 `/api/...` 前面的 base。 */
export function getGatewayUrl(): string {
  // ⭐⭐⭐ **Tauri runtime ⇒ 绝对地址**（2026-10-22 实测的 Windows 退化，详见文件头）。
  //   判据用 `__TAURI_INTERNALS__` / `__TAURI__`（与 `services/tauri.ts` 的
  //   `detectPlatform()` 同源）⇒ **不依赖 location.protocol**（Windows 的
  //   webview 是 `http:`，靠 protocol 判断就会误判成同源）。
  if (isTauriRuntime()) {
    return absoluteGatewayUrl();
  }
  if (typeof window !== 'undefined') {
    const proto = window.location?.protocol;
    if (proto === 'http:' || proto === 'https:') {
      // 同源 ⇒ 相对路径（空串前缀）。
      return '';
    }
  }
  return absoluteGatewayUrl();
}

/** 是否跑在 Tauri runtime 里（webview / 桌面端）。 */
function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
  return !!(w.__TAURI_INTERNALS__ || w.__TAURI__);
}

/** gateway 的绝对地址（跨源形态用）。 */
function absoluteGatewayUrl(): string {
  const port = _cachedPort ?? DEFAULT_GATEWAY_PORT;
  const hostname = _cachedHostname ?? DEFAULT_GATEWAY_HOST;
  return `http://${hostname}:${port}`;
}
