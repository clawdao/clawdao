/**
 * ⭐⭐⭐ **token 引导的自依赖循环**守卫（2026-10-22 实测的真 bug）。
 *
 * ## 那个 bug 长什么样
 *
 * 前端 `services/tauri.ts` 的 `getWebAuthToken()` 要拿 gateway 的 token。
 * 它调 `invoke('gateway_get_token')`；而 `invoke` 会按**路由表**决定
 * 「这条命令该问 gateway 还是问 Tauri」。plan 076 W3 把这条命令搬进了 sidecar
 * ⇒ 路由表把它标成「gateway 托管」⇒ 于是走 HTTP
 * `POST /api/tauri/gateway_get_token` ⇒ **而那条 HTTP 路由过 authMiddleware
 * （要 token）** ⇒ 前端为了拿 token 又去拿 token ⇒ **自己依赖自己 ⇒ 无限递归**。
 *
 * 实测症状（Windows，桌面端 + 浏览器端都中招）：
 *   · 渲染进程**同步**死循环，内存以 ~500 MB/s 增长（1s 551MB → 7s 3189MB）
 *   · 10 秒内被 Chromium OOM 杀掉 ⇒ 桌面端窗口永远白着；浏览器端是
 *     「此页面存在问题 / 错误代码: Out of Memory」
 *   · A12 的 IPC 探针（模块加载期就跑）永远报不回来 ⇒ 日志里
 *     「IPC 自检**未通过**（页面没回报探针 ⇒ IPC 没注入 / 页面没加载）」
 *   · 页面永远停在 index.html 里的**静态内联 splash**（「正在初始化…」）
 *
 * ## 两条不变式（这里守住）
 *
 * 1. `gateway_get_token` 必须是**原生能力**（不能是「gateway 托管」）
 *    —— 取 token 的命令不能走需要 token 的通道。
 * 2. 取 token 的代码路径**不得**经过 `invoke()`（那条函数会按路由表改道）
 *    —— 必须直接走底层原生 IPC；浏览器形态压根不需要 token
 *    （gateway 发 HTML 时已种下 HttpOnly 会话 cookie）。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { TAURI_NATIVE_ONLY_COMMANDS, GATEWAY_HOSTED_COMMANDS } from '../gatewayCommands';

// ── 受控环境 ────────────────────────────────────────────────────────
const nativeInvoke = vi.fn();
const tauriFetch = vi.fn();
const serviceGetGatewayToken = vi.fn().mockResolvedValue('service-token');

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => nativeInvoke(...args),
}));

// 如果 tauri.ts 又回头去 import gatewayService，这条 spy 会被抓到 ⇒ 红灯。
vi.mock('../http/gatewayService', () => ({
  getGatewayToken: (...args: unknown[]) => serviceGetGatewayToken(...args),
}));

describe('⭐ token 引导：取 token 不能走「需要 token 的通道」', () => {
  beforeEach(() => {
    nativeInvoke.mockReset();
    tauriFetch.mockReset();
    serviceGetGatewayToken.mockReset();
    (window as any).__TAURI_INTERNALS__ = { invoke: nativeInvoke };
    (window as any).__CLAWDAO_FORCE_GATEWAY_ROUTING__ = true;
    globalThis.fetch = tauriFetch as unknown as typeof fetch;
  });

  afterEach(() => {
    delete (window as any).__TAURI_INTERNALS__;
    delete (window as any).__CLAWDAO_FORCE_GATEWAY_ROUTING__;
  });

  it('⭐ 路由表把 gateway_get_token 归为「原生能力」（不是 gateway 托管）', () => {
    expect(TAURI_NATIVE_ONLY_COMMANDS.has('gateway_get_token')).toBe(true);
    expect(GATEWAY_HOSTED_COMMANDS.has('gateway_get_token')).toBe(false);
  });

  it('⭐ invoke("gateway_get_token") 走**原生 IPC**，不发 HTTP（= 不会自依赖）', async () => {
    nativeInvoke.mockResolvedValue('tok-123');
    const { invoke } = await import('../tauri');

    const token = await invoke<string | null>('gateway_get_token');

    expect(token).toBe('tok-123');
    expect(nativeInvoke).toHaveBeenCalled();
    expect(nativeInvoke.mock.calls[0]?.[0]).toBe('gateway_get_token');
    // ⭐ 关键断言：**没有**发 HTTP ⇒ 没有「用 token 的通道取 token」的自依赖。
    expect(tauriFetch).not.toHaveBeenCalled();
  });

  it('⭐ 取 token 的路径**不经过** gatewayService（否则就是那条递归链）', async () => {
    nativeInvoke.mockResolvedValue('tok-456');
    const { invoke } = await import('../tauri');

    await invoke<string | null>('gateway_get_token');

    expect(serviceGetGatewayToken).not.toHaveBeenCalled();
  });

  it('⭐⭐ 走 gateway 的命令：token 必须来自**原生 IPC**，且不绕 gatewayService', async () => {
    // ⭐ 这条才是真正踩到 `getWebAuthToken()` 的路径 ——
    //   `webInvoke()` 每次发请求前都要先拿 token。
    nativeInvoke.mockResolvedValue('tok-789');
    tauriFetch.mockResolvedValue(
      new Response(JSON.stringify([{ name: 'a.txt' }]), { status: 200 }),
    );
    const { invoke } = await import('../tauri');

    // ⚠️ v1.0.36 / plan 135：示例命令从 `list_directory` 换成 `org_list` ——
    //   `list_directory` 现在属于**原生旁路表**（桌面形态走 Rust 原生 IPC，
    //   **不经过** `webInvoke()` ⇒ 也就不会走 `getWebAuthToken()`）⇒
    //   用它测「走 gateway 的命令 token 必须来自原生 IPC」已经测不到这条路径。
    // ⭐⭐ v1.0.39 / plan 186 W1：`employee_list` **也**进了旁路表（员工命令族整族
    //   走原生 IPC）⇒ 「非旁路」的样本再换一个 ⇒ `org_list`。
    const out = await invoke<unknown>('org_list', {});

    expect(out).toEqual([{ name: 'a.txt' }]);
    // ① 请求确实走了 gateway
    const called = tauriFetch.mock.calls.map((c) => String(c[0]));
    expect(called.some((u) => u.includes('/api/tauri/org_list'))).toBe(true);
    // ② ⭐ 但 token 是从**原生 IPC**拿的（`gateway_get_token`）
    const tokenCalls = nativeInvoke.mock.calls.filter((c) => c[0] === 'gateway_get_token');
    expect(tokenCalls.length).toBe(1);
    // ③ ⭐ 关键：**没有**经过 gatewayService.getGatewayToken（那正是递归链的一环）
    expect(serviceGetGatewayToken).not.toHaveBeenCalled();
  });
});
