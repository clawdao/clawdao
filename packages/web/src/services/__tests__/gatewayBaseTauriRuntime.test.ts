/**
 * ⭐⭐⭐ **`getGatewayUrl()` 在 Tauri runtime 里必须给绝对地址**（2026-10-22 实测）。
 *
 * ## 那个 bug 长什么样
 *
 * plan 076 W1 之前的实现**永远**返回绝对地址（`http://127.0.0.1:5291`）
 * ⇒ 桌面端一直是对的。W1 改成「**http(s) 页面 ⇒ 相对路径**」⇒ 而
 * **Windows 的 Tauri webview 的 origin 恰好是 `http://tauri.localhost`**
 * （协议也是 http:）⇒ 被误判成「同源」⇒ 相对路径打到了 **webview 自己**。
 *
 * 实测（WebView2 远程调试，页面自己报告的事实）：
 *   · `fetch('/api/health')` → **200 text/html + `<!DOCTYPE html>`**
 *     ⇒ 那是 Tauri 资源协议的 **SPA 兜底 index.html**，不是 gateway 的 JSON；
 *   · `fetch('http://127.0.0.1:5291/api/health')` → **200 application/json** ✔
 *   · 页面 `performance` 里**所有** `/api/*` 请求的 URL 都是
 *     `http://tauri.localhost/api/...` ⇒ **每一个**都拿到了 HTML。
 *
 * ⇒ 后果：桌面端**每一个** gateway 承载的命令都坏掉，而 UI 看着正常
 *   （引导页是静态资源）⇒ 「装出来能跑」是假的。
 *
 * ⇒ macOS/Linux 没暴露，是因为它们的 webview 协议是 `tauri:`（不是 http:）
 *   ⇒ 老逻辑「不是 http(s) ⇒ 绝对地址」刚好蒙对。
 *
 * ## 修法
 *
 * **只要在 Tauri runtime 里就用绝对地址** —— 与 `location.protocol` 无关。
 * （W6 之后 webview 会加载 `http://127.0.0.1:5291` ⇒ 绝对地址恰好等于页面
 *   自身 origin ⇒ 仍是同源请求 ⇒ 这条规则在 W6 之后继续成立。）
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';

type TauriWindow = Window & { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };

const ORIGINAL = {
  internals: (window as TauriWindow).__TAURI_INTERNALS__,
  tauri: (window as TauriWindow).__TAURI__,
};

async function loadModule() {
  const mod = await import('../http/gatewayBase');
  return mod;
}

describe('⭐ getGatewayUrl() —— Tauri runtime 必须给绝对地址', () => {
  beforeEach(() => {
    delete (window as TauriWindow).__TAURI_INTERNALS__;
    delete (window as TauriWindow).__TAURI__;
  });

  afterEach(() => {
    (window as TauriWindow).__TAURI_INTERNALS__ = ORIGINAL.internals;
    (window as TauriWindow).__TAURI__ = ORIGINAL.tauri;
  });

  it('⭐⭐ 浏览器形态（http(s) 页面、无 Tauri）⇒ 相对路径（同源）', async () => {
    const { getGatewayUrl } = await loadModule();
    // jsdom 默认页面是 http://localhost/ ⇒ protocol = 'http:'
    expect(window.location.protocol).toBe('http:');
    expect(getGatewayUrl()).toBe('');
  });

  it('⭐⭐⭐ **Tauri runtime（Windows 的 http://tauri.localhost）⇒ 绝对地址**', async () => {
    (window as TauriWindow).__TAURI_INTERNALS__ = { invoke: () => Promise.resolve(null) };
    const { getGatewayUrl } = await loadModule();
    const url = getGatewayUrl();
    expect(url).toBe('http://127.0.0.1:5291');
    // ⭐ 必须是**绝对**地址（相对路径会打到 webview 自己 ⇒ 拿到 index.html）
    expect(url.startsWith('http://')).toBe(true);
  });

  it('⭐⭐ `__TAURI__`（withGlobalTauri）也算 Tauri runtime', async () => {
    (window as TauriWindow).__TAURI__ = {};
    const { getGatewayUrl } = await loadModule();
    expect(getGatewayUrl()).toBe('http://127.0.0.1:5291');
  });

  it('⭐⭐ 端口/主机被刷新过 ⇒ 绝对地址跟着变（manifest 端口不是默认值时）', async () => {
    (window as TauriWindow).__TAURI_INTERNALS__ = { invoke: () => Promise.resolve(null) };
    const { getGatewayUrl, cacheGatewayEndpoint } = await loadModule();
    cacheGatewayEndpoint(18790, '127.0.0.1');
    expect(getGatewayUrl()).toBe('http://127.0.0.1:18790');
    // 复位，免得影响别的测试文件（模块状态在本文件内共享）
    cacheGatewayEndpoint(5291, '127.0.0.1');
  });
});
