/**
 * ⭐⭐⭐ **浏览器形态的会话建立**（2026-10-22 实测的真洞）。
 *
 * ## 为什么需要这个文件
 *
 * plan 076 W1 把浏览器形态的凭证定成**会话 cookie**（`clawdao_session`）⇒
 * 前端**不再**发 `Authorization` 头。
 *
 * ⇒ 但 cookie **只有一个地方会种**：`static.ts` 的 `setSessionCookie()` ——
 *   而它**只在 gateway 自己发 HTML 时**才被调用。
 *
 * ⇒ 所以：
 *   · **gateway 托管前端**（浏览器形态的目标形态）⇒ 有 cookie ✔
 *   · **dev 形态**（vite 在 6001，HTML 由 vite 发，API 代理到 5291）
 *     ⇒ **永远没有 cookie** ⇒ 只靠 cookie 鉴权 ⇒ 401。
 *
 * ⇒ 这里补一条显式的「建立会话」：浏览器形态启动时打一次
 *   `GET /api/session`（sidecar 的那条路由）⇒ gateway 种下 cookie
 *   ⇒ 之后所有同源 `/api/*` 自动带上。
 *
 * ## 顺带修掉的历史遗留
 *
 * `localStorage['pi_gateway_token']` 这个 key 在浏览器形态下**曾经**被写成
 * `"[object Object]"`（原因见 `gatewayService.ts` 的 `storeToken`）⇒ 任何
 * 还在读它的老代码（`scriptRunner.ts`）都会发出
 * `Authorization: Bearer [object Object]` ⇒ gateway 直接 403。
 *
 * ⇒ 这里在建会话时**顺手清掉**它（自愈已中招的浏览器）。
 *
 * ⚠️ 只在**浏览器形态**做（桌面形态的 localStorage 是另一个 origin，
 *   `tauri.localhost` ≠ `127.0.0.1:5291` ⇒ 两边互不影响）。
 */

import { getGatewayUrl } from './gatewayBase';


/** localStorage 里那个历史 token 的 key（浏览器形态**不再**用它鉴权）。 */
export const TOKEN_STORAGE_KEY = 'pi_gateway_token';

/** 建会话的 promise（只做一次；失败了下次重来）。 */
let _sessionPromise: Promise<void> | null = null;

/**
 * ⭐ 建会话（浏览器形态）。
 *
 * · **幂等**：同一次页面生命周期里只真正发一次请求。
 * · **失败不抛**：建不上会话不该把业务请求一起拖死 ⇒ 真正的错误
 *   （401/403）由调用方自己撞到。
 * · **失败可重试**：promise 置空 ⇒ 下次调用会再试。
 */
export function ensureWebSession(): Promise<void> {
  if (!_sessionPromise) {
    _sessionPromise = (async () => {
      purgeStaleGatewayToken();
      const res = await fetch(`${getGatewayUrl()}/api/session`, { credentials: 'include' });
      if (!res.ok) {
        throw new Error(`[session] 建立会话失败：HTTP ${res.status}`);
      }
    })().catch((err) => {
      // 允许下次重试（gateway 可能还没起来）。
      _sessionPromise = null;
      console.debug('[session] 建立会话失败（下次会重试）:', err);
    });
  }
  return _sessionPromise;
}

/** ⭐ 清掉 localStorage 里那个**不可信**的 token（见文件头）。 */
export function purgeStaleGatewayToken(): void {
  try {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // localStorage 不可用（隐私模式 / 配额满）⇒ 无所谓。
  }
}

/** ⭐ 测试用：重置「已建会话」的状态。 */
export function resetWebSession(): void {
  _sessionPromise = null;
}
