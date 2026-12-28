/**
 * accountWebLogin — 「唯一登录入口」的发起端。
 *
 * Planning: clawdao docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md
 *   §0.0 Δ21 (E-1), ADR-045（账号与凭证模型）。
 *
 * ── 为什么把它从 App.tsx 抽出来 ────────────────────────────────────────────
 * E-1 要在首启向导里再放一个「登录 DDN 账号领 100 万算力」的按钮。如果把
 * App.tsx 里那段 `handleLoginWeb` 复制一份过去，就是第二套认证流程 ——
 * 两边的 state 生成、loopback 端口探测、失败兜底迟早会漂移
 * （coding-standards §10 单一机制）。所以这里只保留**一份**实现，
 * App 与向导都调它。
 *
 * ── 完整链路 ──────────────────────────────────────────────────────────────
 *   1. 生成一次性 CSRF state → `saveDesktopLoginState`（sessionStorage），
 *      并生成一次性 `device_code` → 交给服务端换**客户端专用凭证**
 *   2. 探测 Rust 起的 127.0.0.1 随机端口（`get_desktop_auth_port`）
 *   3. 系统浏览器打开 `${baseUrl}/auth/desktop-callback?state=…&device_code=…&port=…`
 *   4. 用户在浏览器完成登录 → ddn-hub 走 loopback 回调（macOS 递归崩溃
 *      的绕行方案，详见 Rust `auth_loopback.rs` 顶部注释）
 *   5. `DesktopAuthCallbackHandler` 消费 state + device_code，
 *      **用 device_code 换一张服务端签发的客户端专用凭证**再落盘
 *      —— **注意：那一半不在这里**，调用方必须确保该组件已挂载。
 *
 * ⭐ plan 141 —— 为什么多了一个 `device_code`：
 *   旧链路网页端把**自己的会话 JWT** 直接交给桌面端 ⇒ 两端共用一张票
 *   ⇒ 网页端 token 一过期，桌面端所有接口同时哑掉，而界面还写着「已连接」。
 *   新链路的浏览器只负责**授权**，凭证由服务端**专为桌面端**签发
 *   （`lims_` API 访问令牌）⇒ 浏览器那张票**永不进入桌面端**。
 *
 * ⭐⭐ web 形态（浏览器访问 :5291 / Vite preview，没有 Tauri 原生壳）——
 *   上面 2~4 步全部不成立：`get_desktop_auth_port` 问不到端口、`plugin-shell`
 *   的 `open` 在浏览器里**必抛** `Cannot read properties of undefined
 *   (reading 'invoke')`（`__TAURI_INTERNALS__` 不存在）、`clawdao://` deep-link
 *   更是什么都不会发生（回调永远回不来）
 *   ⇒ 用户看到的就是「登录永远不成功」。
 *   ⇒ web 形态走**同标签页**的回跳：`redirect` 指向**当前 web 页面自身**
 *     （`<origin><pathname>`），ddn-hub 登录完成后重定向回来，
 *     `DesktopAuthCallbackHandler` 读地址栏消费它。
 *   ⚠️ 必须同标签页（不能开新标签）：`state` 存在 sessionStorage（标签页级）
 *     —— 开新标签的话回跳页读不到刚存的 state ⇒ 永远校验失败。
 *   ⚠️ ddn-hub 侧 `/auth/desktop-callback` 目前只接受 `clawdao://` 的 redirect
 *     （`sanitizeRedirect`）⇒ 需服务端把 web 回跳源加入白名单，详见
 *     plan 141 / 交接说明。
 *
 * ⚠️ 第 5 步是关键约束：首启向导是 App 的早返回分支，原来
 * `DesktopAuthCallbackHandler` 挂在主壳层里，向导期间根本没挂载 ——
 * 在向导里点「登录」会打开浏览器，但 token 永远回不来。
 * v1.0.32 Δ21 已把 handler 一并挂进该分支。
 *
 * @module services/accountWebLogin
 */

import { open } from '@tauri-apps/plugin-shell';
import { invoke, isWebMode } from './tauri';
import { saveDesktopLoginState, createDesktopAuthState } from './desktopLoginState';
import { getAccountBaseUrl } from './ddnHubConfig';
// ⭐ plan 141 —— 一次性 `device_code`（用来换客户端专用凭证）。
import { createDeviceCode } from './accountClientToken';

/** 打不开系统浏览器时退化到 window.open，避免登录静默失败。 */
async function openInSystemBrowser(url: string): Promise<void> {
  try {
    await open(url);
  } catch (e) {
    console.error('[accountWebLogin] shell open failed, falling back to window.open:', e);
    window.open(url, '_blank');
  }
}

/**
 * ⭐ web 形态的回跳地址 —— **当前 web 页面自身**（同源同路径，不带查询串）。
 *
 * ddn-hub 会把 `?state=…&device_code=…` **追在后面**（`${redirect}?…`）
 * ⇒ 这里不能带查询串，否则会拼成 `…?x=1?state=…`。
 * 路径取当前 `pathname`：web 产物用相对 base（`base: './'`）⇒ 可能挂在
 * 子路径下，回跳到根路径会丢资源。
 */
export function getWebLoginRedirect(): string {
  const { origin, pathname } = window.location;
  return `${origin}${pathname}`;
}

/**
 * ⭐ web 形态的登录页 URL：
 * `…/auth/desktop-callback?state=…&device_code=…&redirect=<当前 web 页面>`。
 *
 * 抽成导出函数是为了可单测 —— 它就是这个形态的「回跳契约」。
 */
export function buildWebLoginUrl(state: string, deviceCode: string): string {
  const params = new URLSearchParams({
    state,
    device_code: deviceCode,
    redirect: getWebLoginRedirect(),
  });
  return `${getAccountBaseUrl()}/auth/desktop-callback?${params.toString()}`;
}

/**
 * 发起 ddn-hub 网页登录。resolve 只代表「浏览器已打开」，不代表登录成功 ——
 * 成功与否由 `DesktopAuthCallbackHandler` 收到回调后触发
 * `clawdao:account-session-changed` 事件来告知。
 */
export async function beginWebLogin(): Promise<void> {
  const state = createDesktopAuthState();
  saveDesktopLoginState(state);

  // ⭐ plan 141 —— 一次性 `device_code`：服务端用它把「这次授权」和
  //   「为这台桌面端新签的凭证」对上（凭据只交一次、取走即废）。
  //   它**不是**凭证本身 ⇒ 出现在 URL 里不构成泄露（授权凭据是网页端会话）。
  const deviceCode = createDeviceCode();

  // ⭐ web 形态（浏览器里跑的 ClawDao，没有 Tauri 原生壳）：
  //   不问 loopback 端口（问不到）、不走 plugin-shell（必抛 `reading 'invoke'`）、
  //   也不指望 `clawdao://`（浏览器什么都没发生）⇒ 直接用**当前标签页**
  //   跳到 ddn-hub，并让回跳指向当前 web 页面。
  if (isWebMode()) {
    window.open(buildWebLoginUrl(state, deviceCode), '_self');
    return;
  }

  // v1.0.31 — 把 Rust 起的 127.0.0.1 随机端口告诉 ddn-hub，登录成功它直接
  // fetch POST 回调，彻底绕开 tauri-plugin-deep-link 的 macOS 递归崩溃。
  // port=0 表示服务没起来（Rust 启动失败），ddn-hub 走 clawdao:// 老路径。
  let port = 0;
  try {
    port = await invoke<number>('get_desktop_auth_port');
  } catch (e) {
    console.warn('[accountWebLogin] get_desktop_auth_port failed:', e);
  }

  const params = new URLSearchParams({
    state,
    device_code: deviceCode,
    redirect: 'clawdao://auth/callback',
  });
  if (port > 0) {
    params.set('port', String(port));
  }

  await openInSystemBrowser(`${getAccountBaseUrl()}/auth/desktop-callback?${params.toString()}`);
}
