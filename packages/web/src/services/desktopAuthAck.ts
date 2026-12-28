/**
 * desktopAuthAck — 把「这次登录到底成没成」回报给 ddn-hub（2026-10-16）。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────────────
 * 网页把 token POST 给 `127.0.0.1:<port>` 之后，**永远拿不到结果**：
 * 那个 200 只代表 Rust 收到了请求，而 state 校验、落盘、乃至失败，全都在
 * 本进程的前端里发生。于是网页只能停在「正在唤起桌面端…」——
 * 用户看到的是「点了确认，什么都没发生，也没有任何提示」。
 *
 * ⇒ 闭环由 ddn-hub 那个几十秒寿命的信箱完成：
 *     网页 register → 客户端 ack → 网页 status。
 *   本文件是**客户端这一侧**的那一次上报。
 *
 * ⚠️ 为什么必须 best effort、绝不能挡住登录 ───────────────────────────────
 *   上报失败（网络不通、服务端没起、token 还没落盘）时，用户**已经登录成功**了，
 *   这时候抛错或重试只会把一次成功的登录变成一次失败的登录。所以：
 *   任何异常都吞掉并打日志，登录路径照常走完，网页退化成它自己的过期兜底。
 *
 * ⚠️ 失败那一次大概率**没有 token 可用**：state 校验失败通常意味着本次
 *   登录还没拿到凭证，appAuth 会 401。这是有意接受的降级 ——
 *   失败上报拿不到身份就不上报，网页超时后显示「已过期」，不会给出假的成功。
 *
 * @module services/desktopAuthAck
 */

import { getAccountBaseUrl } from './ddnHubConfig';
import { getDdnHubAuthHeaders } from './accountBridge';
// ⭐⭐⭐ plan 119 —— 打账号服务的**唯一出口**（sidecar 代理 ⇒ 绕开 CORS 预检）。
import { accountFetch } from './http/accountFetch';

const ACK_TIMEOUT_MS = 3000;

export interface DesktopAuthAckInput {
  /** 本次登录的 CSRF state（与投出去的那一个必须逐字相同）。 */
  state: string;
  /** 客户端这边是否真的登录成功。 */
  ok: boolean;
  /** 失败时的一句话原因，会原样显示在网页上。 */
  message?: string;
}

/**
 * 回报一次登录结果。
 *
 * @returns 是否上报成功。**调用方不要根据它决定要不要继续登录** ——
 *          它只用于日志与排查；上报永远不参与登录成败的判定。
 */
export async function ackDesktopLogin(input: DesktopAuthAckInput): Promise<boolean> {
  const { state } = input;
  if (!state) return false;
  try {
    const headers = await getDdnHubAuthHeaders();
    if (!headers.Authorization) {
      // 典型场景：登录失败那一次，凭证还没落盘，appAuth 会拒绝它。
      console.warn('[desktopAuthAck] 没有可用凭证，跳过上报（多半是登录失败那一侧）');
      return false;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), ACK_TIMEOUT_MS);
    // ⭐⭐⭐ 2026-11-13（plan 119）：**不能直接 `fetch`**。
    //   桌面端 WebView 的 origin 是 `http://tauri.localhost`，账号服务在
    //   `https://limschain.com` ⇒ 跨源；这条 POST 带
    //   `Content-Type: application/json` + `Authorization` ⇒ 浏览器**必须**先发
    //   CORS 预检 ⇒ 账号服务不回 `Access-Control-Allow-Origin` ⇒ 预检就挂了
    //   ⇒ 上报**根本没发出去**（网页那边只能等超时 ⇒ 用户看到「已过期」）。
    //   ⇒ 改走 sidecar 代理（`accountFetch`）：出网的是 sidecar（服务器）
    //     ⇒ 不受同源策略约束。
    const res = await accountFetch({
      url: `${getAccountBaseUrl()}/api/v1/desktop-auth/handoff/ack`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: {
        state,
        ok: input.ok,
        message: input.message || '',
      },
      signal: ctrl.signal,
      timeoutMs: ACK_TIMEOUT_MS,
    });
    window.clearTimeout(timer);
    if (res.error) {
      console.warn('[desktopAuthAck] 上报未成功:', res.error);
      return false;
    }
    if (!res.ok) {
      console.warn('[desktopAuthAck] 上报未成功:', res.status);
      return false;
    }
    return true;
  } catch (e) {
    // 绝不重试、绝不上抛：登录已经结束了，这里失败不该影响任何事。
    console.warn('[desktopAuthAck] 上报失败（忽略）:', e);
    return false;
  }
}
