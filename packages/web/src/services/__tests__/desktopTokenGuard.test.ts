/**
 * ⭐⭐⭐ **桌面形态的 token 形状守卫**（2026-10-22 实测的真 bug）。
 *
 * ## 那个 bug 长什么样
 *
 * `invoke('gateway_get_token')` 在**浏览器形态**下会拿到一个**对象**
 * （`{webMode:true, available:false, error:…}` —— gateway 对「原生能力命令」
 * 回 503，而 `webInvoke()` 对 503 是**返回对象**而不是抛异常）⇒
 * 那个对象被 `storeToken()` 当 token 存进 localStorage ⇒ 落盘值是
 * **`"[object Object]"`** ⇒ 之后每个请求都发
 * `Authorization: Bearer [object Object]` ⇒ gateway 直接 403。
 *
 * ## 这里守住的
 *
 * **任何形状不对的 token 都不许进 localStorage，也不许被当成凭证发出去。**
 *
 * （浏览器形态那条链路由 `webModeCredential.test.ts` 守；这里是**桌面形态**
 *  的同一类防线 —— 桌面形态的 token 来自原生 IPC，形状也可能是对象。）
 */

// ⚠️ **不要**设 `__CLAWDAO_FORCE_WEB_MODE__` ⇒ 测试环境默认就是 'tauri' 形态
//   （见 `services/tauri.ts` 的 `detectPlatform()`：MODE==='test' 时，
//    没设 force-web 标记 ⇒ 'tauri'）。

import { describe, it, expect, vi, beforeEach } from 'vitest';

const nativeInvoke = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => nativeInvoke(...args),
}));

const TOKEN_KEY = 'pi_gateway_token';

describe('⭐ 桌面形态：形状不对的 token 一律不落地、不外发', () => {
  beforeEach(() => {
    nativeInvoke.mockReset();
    localStorage.clear();
  });

  it('⭐⭐⭐ 原生 IPC 回**对象** ⇒ 拿不到 token，且 localStorage 不被污染', async () => {
    // gateway 对「原生能力命令」的回执对象（浏览器形态会拿到它，桌面形态同理）
    nativeInvoke.mockResolvedValue({ webMode: true, available: false, error: 'nope' });

    const { getGatewayToken } = await import('../http/gatewayService');
    const token = await getGatewayToken();

    expect(token).toBeNull();
    // ⭐ localStorage 里**不能**出现 "[object Object]"
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('⭐⭐ 原生 IPC 回**真字符串** ⇒ 正常拿到并落地', async () => {
    nativeInvoke.mockResolvedValue('a-real-token');

    const { getGatewayToken } = await import('../http/gatewayService');
    const token = await getGatewayToken();

    expect(token).toBe('a-real-token');
    expect(localStorage.getItem(TOKEN_KEY)).toBe('a-real-token');
  });
});
