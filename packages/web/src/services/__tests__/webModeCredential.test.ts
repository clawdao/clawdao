/**
 * ⭐⭐⭐ **浏览器形态的凭证**守卫（2026-10-22 实测的真 bug）。
 *
 * ## 那个 bug 长什么样
 *
 * 用户实测报错：
 *   `[tauri/web] Command "org_create" failed: HTTP 403 — {"error":"Invalid token"}`
 *
 * ## 根因（精确版）
 *
 * gateway 的 `extractToken()`（`packages/clawdao/src/server/auth.ts`）**优先读
 * `Authorization` 头，其次才是会话 cookie**。
 *
 * 浏览器形态没有原生 IPC ⇒ `invoke('gateway_get_token')` 走 `webInvoke()` ⇒
 * gateway 对「原生能力命令」回 **503** ⇒ `webInvoke()` **返回一个对象**
 * （`{webMode:true, available:false, error:…}`）**而不是抛异常**
 * ⇒ 那个对象被 `storeToken()` 当 token 存进 localStorage ⇒ 落盘值是
 * **`"[object Object]"`** ⇒ 之后每个请求都发
 * `Authorization: Bearer [object Object]` ⇒ **每个 `/api/*` 都 403**。
 *
 * ## 两条不变式（这里守住）
 *
 * 1. **浏览器形态一个 `Authorization` 头都不发** —— 凭证是会话 cookie
 *    （`setSessionCookie()` 用的是同一个 `getAuthToken()` ⇒ cookie 永远等于
 *    「给这页 HTML 的那个 gateway」的 token ⇒ 一定准）。
 * 2. **桌面形态必须发** —— 跨源打 `http://127.0.0.1:5291`，`tauri.localhost`
 *    的 cookie 送不到 ⇒ 只能靠 Bearer；且它必须来自**原生 IPC**（那里拿到的
 *    一定是当前 gateway 的 token）。
 *
 * ## 第三条（本轮新增）
 *
 * **浏览器形态必须先「建立会话」** —— cookie 只有一个地方会种（gateway 发
 * HTML 时）⇒ dev 形态（vite 发 HTML）永远没有 cookie ⇒ 必须显式打一次
 * `GET /api/session`。
 *
 * ⚠️ 三条**请求路径**都要覆盖，因为它们取 token 的来源不同：
 *   · `invoke(cmd)`      → `/api/tauri/<cmd>`  → token 来自 `services/tauri.ts`
 *   · `fetchWithAuth(p)` → `/api/<path>`        → token 来自 `services/http/gatewayService.ts`
 */

// ⭐ 模块加载前就把形态钉成「浏览器形态」—— `services/tauri.ts` 的
//   `getPlatform()` 会**缓存**结果，测试里再改就来不及了。
(globalThis as unknown as Record<string, unknown>).__CLAWDAO_FORCE_WEB_MODE__ = '1';

import { describe, it, expect, vi, beforeEach } from 'vitest';

const nativeInvoke = vi.fn();
const webFetch = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => nativeInvoke(...args),
}));

function authHeaderOf(call: unknown[]): string | undefined {
  const headers = (call[1] as RequestInit | undefined)?.headers as
    | Record<string, string>
    | undefined;
  return headers?.['Authorization'];
}

function urlOf(call: unknown[]): string {
  return String((call[0] as string) ?? '');
}

/** 找出**业务**请求（不是建会话那条）。 */
function businessCall(): unknown[] {
  const call = webFetch.mock.calls.find((c) => !urlOf(c).includes('/api/session'));
  if (!call) throw new Error('没有业务请求被发出');
  return call;
}

describe('⭐ 浏览器形态：凭证是会话 cookie，不是 Authorization 头', () => {
  beforeEach(async () => {
    nativeInvoke.mockReset();
    webFetch.mockReset();
    // ⭐ 每次都返回**新的** Response（同一个对象的 body 只能读一次）
    //   而且要**按 URL 分形**：gateway 状态那条必须回 'running'
    //   （否则 `ensureGateway()` 会一直等 → 测试超时）。
    webFetch.mockImplementation((input: unknown) => {
      const url = String(input);
      if (url.includes('/api/session')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.includes('gateway_status')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ status: 'running', port: 5291, hostname: '127.0.0.1' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response('[]', { status: 200 }));
    });
    // 真实浏览器里**没有**原生 IPC ⇒ native invoke 必然失败
    nativeInvoke.mockRejectedValue(new Error('no IPC in browser'));
    // localStorage 里躺着一个**过期/被污染**的 token（上一轮会话 / Tauri 侧那个）
    localStorage.setItem('pi_gateway_token', 'stale-token-from-an-older-session');
    globalThis.fetch = webFetch as unknown as typeof fetch;
    // ⭐ 模块级「已建会话」状态要复位（`ensureWebSession` 只做一次）
    const { resetWebSession } = await import('../http/session');
    resetWebSession();
  });

  it('⭐ 路径① invoke() → /api/tauri/<cmd>：**不带** Authorization 头', async () => {
    const { invoke } = await import('../tauri');

    await invoke<unknown>('list_directory', { root: '/p', path: '.' });

    expect(webFetch).toHaveBeenCalled();
    expect(authHeaderOf(businessCall())).toBeUndefined();
  });

  it('⭐ 路径② fetchWithAuth() → /api/<path>：**不带** Authorization 头', async () => {
    const { fetchWithAuth } = await import('../http/gatewayService');

    await fetchWithAuth('/api/sessions');

    expect(webFetch).toHaveBeenCalled();
    expect(authHeaderOf(businessCall())).toBeUndefined();
  });

  it('⭐ 浏览器形态不去碰原生 IPC（也没有它可碰）', async () => {
    const { invoke } = await import('../tauri');

    await invoke<unknown>('list_directory', { root: '/p', path: '.' });

    expect(nativeInvoke).not.toHaveBeenCalled();
  });

  it('⭐⭐⭐ **先建立会话**（GET /api/session），再发业务请求', async () => {
    const { invoke } = await import('../tauri');

    await invoke<unknown>('list_directory', { root: '/p', path: '.' });

    const sessionCall = webFetch.mock.calls.find((c) => urlOf(c).includes('/api/session'));
    expect(sessionCall).toBeDefined();
    // ⭐ 会话请求必须排在业务请求**前面**（否则第一个业务请求就没 cookie）
    expect(webFetch.mock.calls.indexOf(sessionCall!)).toBeLessThan(
      webFetch.mock.calls.indexOf(businessCall()),
    );
  });

  it('⭐⭐⭐ 建会话时**清掉** localStorage 里那个不可信的 token', async () => {
    const { invoke } = await import('../tauri');

    await invoke<unknown>('list_directory', { root: '/p', path: '.' });

    expect(localStorage.getItem('pi_gateway_token')).toBeNull();
  });

  it('⭐⭐⭐ **即使** localStorage 里又冒出 token，浏览器形态也**不发** Authorization', async () => {
    // ⭐ 这一条必须**独立**于「建会话时清一次」的清理逻辑
    //   （否则清理逻辑会把回归遮住 ⇒ 守卫测不出来 ⇒ ABAB 变异验证会失败）。
    //   ⇒ 这里在**会话已建立之后**再写一个 token ⇒ 验证「浏览器形态永远不读它」。
    const { invoke } = await import('../tauri');

    await invoke<unknown>('list_directory', { root: '/p', path: '.' });
    const before = webFetch.mock.calls.length;

    localStorage.setItem('pi_gateway_token', 'stale-again');
    await invoke<unknown>('list_directory', { root: '/p', path: '.' });

    const second = webFetch.mock.calls[before];
    expect(second).toBeDefined();
    expect(authHeaderOf(second)).toBeUndefined();
  });
});
