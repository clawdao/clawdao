// Desktop web-login state — single-use CSRF token stored while the
// system browser is showing ddn-hub's login page. Consumed (and
// removed) when the callback arrives.
//
// ponytail: sessionStorage over localStorage so a second Tauri window
// can't replay an in-flight callback. 5-min cap so a stale link
// (browser still open hours later) doesn't accidentally log in.
//
// ⚠️ ponytail 2026-10-10：读的时候**只有 state 匹配才允许清除**。
// 原来的实现是「先 removeItem 再比对」—— 也就是**任何一次读取都会销毁
// 当前待用的 state**，哪怕传进来的是一个根本不匹配的 state。
//
// 这在真实流程里是必然踩的：用户点一次登录会新开一个回调页标签，只要
// 之前点过（回调页还开着 / macOS Launch Services 重放 `getCurrent()`），
// 就会有多张回调页各自 POST 一次。**先落地的那张陈旧回调会把本次登录的
// state 吃掉并返回 false**，随后真正匹配的那张再读时 sessionStorage 已空
// → 又返回 false → 登录永远不成立，而且没有任何报错（错误提示走的是
// `app:showToast`，而那个事件全仓没有监听方，见 AppToastHost）。
//
// 单次使用语义没有削弱：真正匹配的那次仍然会 removeItem，pending state
// 也仍受 5 分钟 TTL 约束。

const STATE_KEY = 'clawdao:desktop-login-state';
const TIMEOUT_MS = 5 * 60 * 1000;

interface StoredState {
  state: string;
  savedAt: number;
}

/**
 * 生成一次性 CSRF state（16 字节随机数 → base64url，无 padding）。
 *
 * ⭐ **单一机制**：网页登录（`services/accountWebLogin`）与应用市场 webview
 *   授权（`services/marketplaceAuthBridge`）**共用**这一个生成器。
 *
 *   为什么不能各写一份：state 是「这次回调对应哪次登录」的**锚点**，
 *   两份实现的编码/长度一旦漂移，回调就会在 CSRF 校验处**静默失配**
 *   （用户看到的是「登录回调已过期或 state 不匹配」，而真实原因是编码不同）。
 *
 *   与 `services/accountClientToken.createDeviceCode` 同款编码，
 *   区别只在熵（16 字节 vs 32 字节）。
 */
export function createDesktopAuthState(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function saveDesktopLoginState(state: string): void {
  const payload: StoredState = { state, savedAt: Date.now() };
  sessionStorage.setItem(STATE_KEY, JSON.stringify(payload));
}

export function consumeDesktopLoginState(state: string): boolean {
  const raw = sessionStorage.getItem(STATE_KEY);
  if (!raw) {
    return false;
  }

  let parsed: StoredState;
  try {
    parsed = JSON.parse(raw) as StoredState;
  } catch {
    // 存的不是合法 JSON —— 清掉，别让它一直挡着下一次登录。
    sessionStorage.removeItem(STATE_KEY);
    return false;
  }

  if (typeof parsed.state !== 'string' || typeof parsed.savedAt !== 'number') {
    sessionStorage.removeItem(STATE_KEY);
    return false;
  }

  if (Date.now() - parsed.savedAt > TIMEOUT_MS) {
    // 过期的是「本次登录」，清掉合理。
    sessionStorage.removeItem(STATE_KEY);
    return false;
  }

  if (parsed.state !== state) {
    // ⚠️ 传进来的是**别的**回调（陈旧标签页 / deep-link 重放）。
    // 它无权销毁本次登录的 pending state —— 原样留着不动。
    return false;
  }

  // 匹配上了：这时才消费，单次使用。
  sessionStorage.removeItem(STATE_KEY);
  return true;
}

export function clearDesktopLoginState(): void {
  sessionStorage.removeItem(STATE_KEY);
}
