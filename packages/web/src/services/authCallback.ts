// authCallback — pure parser for `clawdao://auth/callback?state=…&token=…`
// deep-link URLs. Extracted so it can be unit-tested without React or the
// Tauri runtime.
//
// ⭐ plan 141 —— 回调里现在有**两种**凭证载体：
//   · `device_code`（**新协议**）：桌面端拿它去服务端换一张**客户端专用凭证**
//     （`lims_`）⇒ 浏览器的会话 JWT 永不进桌面端；
//   · `token`（**旧协议**）：网页端直接把自己的会话 JWT 交给桌面端。
//     仅为了兼容**还没升级的旧客户端**保留；旧客户端退役后删除。
//
// ⇒ 解析规则：`state` 必须有；`token` 与 `device_code` **至少有一个**。
//   两个都有时**优先 `device_code`**（新协议优先，避免拿到旧路径那张票）。
//
// ponytail: 两种回跳形态共用这一份参数校验 ——
//   · `parseAuthCallback`      —— 桌面端的 `clawdao://auth/callback?…`（deep-link）；
//   · `parseWebAuthCallback`   —— ⭐ web 形态（浏览器访问 :5291 / preview）的
//     `http(s)://<web 页面>?state=…&device_code=…`（ddn-hub 登录完成后重定向回来，
//     见 services/accountWebLogin）。
//     ⚠️ web 形态**没有** deep-link、没有 loopback 端口 ⇒ 回调只能回到
//     当前 web 页面自身，把参数放在地址栏里。
// 两者唯一差别是「URL 长什么样」；`state` / 凭证载体的校验规则**必须同一条**
// （否则两种形态的 CSRF 判定会漂移 ⇒ coding-standards §10 单一机制）。
// 纯函数、无 Tauri 依赖；长度 / 控制字符 / 超长参数一律拒绝。

export interface ParsedAuthCallback {
  state: string;
  /** 旧协议：网页端会话 JWT。 */
  token?: string;
  /** 新协议：一次性 device_code（用它换客户端专用凭证）。 */
  deviceCode?: string;
}

const MAX_URL_LENGTH = 2048;
const MAX_STATE_LENGTH = 256;
const MAX_TOKEN_LENGTH = 1024;
const MAX_DEVICE_CODE_LENGTH = 256;

/**
 * 参数校验 —— 两种回跳形态**共用的唯一一份**。
 *
 * 规则：`state` 必须有；`token`（旧协议）与 `device_code`（新协议）至少有一个；
 * 两个都有时优先 `device_code`。
 */
function parseCallbackParams(params: URLSearchParams): ParsedAuthCallback | null {
  const state = params.get('state') ?? '';
  const token = params.get('token') ?? '';
  const deviceCode = params.get('device_code') ?? '';
  if (!state) {
    return null;
  }
  if (state.length > MAX_STATE_LENGTH) {
    return null;
  }
  if (token.length > MAX_TOKEN_LENGTH || deviceCode.length > MAX_DEVICE_CODE_LENGTH) {
    return null;
  }
  // ⭐ state 之外**至少要有一个**凭证载体 —— 两个都没有 ⇒ 这不是一次登录回调。
  if (!token && !deviceCode) {
    return null;
  }

  // 新协议优先：两个都在时走 device_code。
  if (deviceCode) {
    return { state, deviceCode };
  }
  return { state, token };
}

export function parseAuthCallback(raw: unknown): ParsedAuthCallback | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL_LENGTH) {
    return null;
  }
  if (/[\r\n\t\0]/.test(raw)) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  if (url.protocol !== 'clawdao:') {
    return null;
  }

  // clawdao://auth/callback?…
  if (url.hostname !== 'auth') {
    return null;
  }
  if (url.pathname.replace(/^\/+/, '').replace(/\/+$/, '') !== 'callback') {
    return null;
  }

  return parseCallbackParams(url.searchParams);
}

/**
 * ⭐ web 形态的回跳解析：`http(s)://<web 页面>?state=…&device_code=…`。
 *
 * 与 `parseAuthCallback` 的差别只有「URL 长相」：协议必须是 http(s)，
 * 路径**不做限制**（web 产物用相对 base，可能挂在任意子路径下）——
 * 地址栏里那串参数本身就是判据（`state` + 凭证载体，规则同上）。
 */
export function parseWebAuthCallback(raw: unknown): ParsedAuthCallback | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL_LENGTH) {
    return null;
  }
  if (/[\r\n\t\0]/.test(raw)) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }

  return parseCallbackParams(url.searchParams);
}
