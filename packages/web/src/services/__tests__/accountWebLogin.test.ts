/**
 * accountWebLogin — 「唯一登录入口」的发起端。
 *
 * 这段流程是 plan 065 E-1 里唯一与安全相关的客户端代码：state 是一次性
 * CSRF token，桌面端不校验它就等于把登录回调敞开给人伪造。所以这里
 * 钉死三件事 —— state 必须落 sessionStorage、必须出现在 URL 里、
 * loopback 端口拿不到时不能把 `port=0` 发出去。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const openMock = vi.fn();
const invokeMock = vi.fn();
const getAccountBaseUrlMock = vi.fn(() => 'https://ddn.test');
// ⭐ 形态开关：`isWebMode()` 的唯一判据（services/tauri）。
//   桌面端 = false（默认）；浏览器形态 = true。
const webMode = { on: false };

vi.mock('@tauri-apps/plugin-shell', () => ({ open: (url: string) => openMock(url) }));
vi.mock('../tauri', () => ({
  invoke: (cmd: string, ...rest: unknown[]) => invokeMock(cmd, ...rest),
  isWebMode: () => webMode.on,
}));
vi.mock('../ddnHubConfig', () => ({
  getAccountBaseUrl: () => getAccountBaseUrlMock(),
}));

import { beginWebLogin, buildWebLoginUrl, getWebLoginRedirect } from '../accountWebLogin';
import { consumeDesktopLoginState } from '../desktopLoginState';
import { parseWebAuthCallback } from '../authCallback';

function lastUrl(): URL {
  return new URL(openMock.mock.calls.at(-1)![0]);
}

describe('beginWebLogin', () => {
  beforeEach(() => {
    webMode.on = false;
    openMock.mockReset().mockResolvedValue(undefined);
    invokeMock.mockReset().mockResolvedValue(45123);
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('opens the ddn-hub desktop-callback page with the loopback redirect', async () => {
    await beginWebLogin();

    const url = lastUrl();
    expect(url.origin).toBe('https://ddn.test');
    expect(url.pathname).toBe('/auth/desktop-callback');
    expect(url.searchParams.get('redirect')).toBe('clawdao://auth/callback');
    expect(url.searchParams.get('port')).toBe('45123');
  });

  it('persists a single-use state that the deep-link callback can consume', async () => {
    await beginWebLogin();

    const state = lastUrl().searchParams.get('state')!;
    expect(state).toBeTruthy();
    // The whole point of the state: the callback must present the same value
    // we just handed to the browser, and only once.
    expect(consumeDesktopLoginState(state)).toBe(true);
    expect(consumeDesktopLoginState(state)).toBe(false);
  });

  it('mints a fresh state on every attempt (no replay across logins)', async () => {
    await beginWebLogin();
    const first = lastUrl().searchParams.get('state')!;
    await beginWebLogin();
    const second = lastUrl().searchParams.get('state')!;

    expect(second).not.toBe(first);
  });

  it('emits a base64url state — never +, / or = that would need escaping', async () => {
    await beginWebLogin();
    const state = lastUrl().searchParams.get('state')!;

    expect(state).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(state.length).toBe(22); // 16 bytes → 22 base64url chars, no padding
  });

  // ⭐ plan 141（T5）—— 一次性 device_code：网页端拿它去服务端换「客户端专用凭证」。
  it('⭐ puts a fresh base64url device_code in the URL (32 bytes → 43 chars)', async () => {
    await beginWebLogin();
    const deviceCode = lastUrl().searchParams.get('device_code')!;

    expect(deviceCode).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(deviceCode.length).toBe(43); // 32 bytes → 43 base64url chars, no padding
  });

  it('⭐ mints a fresh device_code on every attempt (one-time authorization)', async () => {
    await beginWebLogin();
    const first = lastUrl().searchParams.get('device_code')!;
    await beginWebLogin();
    const second = lastUrl().searchParams.get('device_code')!;

    expect(second).not.toBe(first);
  });

  it('⭐ device_code is distinct from state (two independent one-time values)', async () => {
    await beginWebLogin();
    const url = lastUrl();
    expect(url.searchParams.get('device_code')).not.toBe(url.searchParams.get('state'));
  });

  it('omits `port` entirely when the loopback server did not start', async () => {
    // port=0 would tell ddn-hub to POST to 127.0.0.1:0 — a guaranteed failure
    // that looks like a login bug. Omitting it lets ddn-hub fall back to the
    // clawdao:// deep-link path instead.
    invokeMock.mockResolvedValue(0);
    await beginWebLogin();

    expect(lastUrl().searchParams.has('port')).toBe(false);
    expect(lastUrl().searchParams.get('redirect')).toBe('clawdao://auth/callback');
  });

  it('still opens the browser when the port probe throws', async () => {
    invokeMock.mockRejectedValue(new Error('rust not ready'));
    await beginWebLogin();

    expect(openMock).toHaveBeenCalledTimes(1);
    expect(lastUrl().searchParams.has('port')).toBe(false);
    // The state must still be saved, otherwise the callback is unusable.
    expect(consumeDesktopLoginState(lastUrl().searchParams.get('state')!)).toBe(true);
  });

  it('falls back to window.open when the shell plugin cannot open a URL', async () => {
    openMock.mockRejectedValue(new Error('no handler'));
    const winOpen = vi.fn();
    vi.stubGlobal('open', winOpen);
    window.open = winOpen;

    // Must not reject: a silent throw here would leave the user staring at
    // a button that did nothing, with no way to recover.
    await expect(beginWebLogin()).resolves.toBeUndefined();
    expect(winOpen).toHaveBeenCalledTimes(1);
    expect(winOpen.mock.calls[0][0]).toContain('/auth/desktop-callback');
  });
});

/**
 * ⭐⭐ web 形态（浏览器访问 `http://localhost:5291` / Vite preview）。
 *
 * ── 用户报障现场 ──────────────────────────────────────────────────────
 * 浏览器里点「网页登录」：
 *   ① 右上角弹未捕获异常 `Cannot read properties of undefined (reading 'invoke')`
 *      —— `plugin-shell` 的 `open` 走 `@tauri-apps/api/core` 的 invoke，
 *      而浏览器里 `window.__TAURI_INTERNALS__` 是 undefined；
 *   ② 浏览器虽然开了登录页，但登录完**永远回不到网页端**
 *      —— `redirect=clawdao://auth/callback` 在浏览器里是死链。
 *
 * ── 这里钉死的不变式 ──────────────────────────────────────────────────
 *   1. web 形态**不碰** plugin-shell（不然就抛那条例外）、不探测 loopback 端口；
 *   2. 回跳地址指向**当前 web 页面自身**（同一标签页，`_self`）——
 *      state 存在 sessionStorage（标签页级），开新标签就永远校验不过；
 *   3. 闭环能走通：把 ddn-hub 的回跳 URL 交给 `parseWebAuthCallback`，
 *      拿回的 state/device_code 与发出去的一致，且 state 只能消费一次。
 */
describe('beginWebLogin · ⭐ web 形态（无 Tauri 原生壳）', () => {
  beforeEach(() => {
    webMode.on = true;
    openMock.mockReset().mockResolvedValue(undefined);
    invokeMock.mockReset().mockResolvedValue(45123);
    sessionStorage.clear();
  });

  afterEach(() => {
    webMode.on = false;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('⭐ 不调 plugin-shell（浏览器里必抛 reading invoke）、不探 loopback 端口', async () => {
    const winOpen = vi.fn();
    vi.stubGlobal('open', winOpen);
    window.open = winOpen;

    await expect(beginWebLogin()).resolves.toBeUndefined();

    expect(openMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
    expect(winOpen).toHaveBeenCalledTimes(1);
  });

  it('⭐ 回跳指向当前 web 页面，且在同一标签页打开（_self）', async () => {
    const winOpen = vi.fn();
    vi.stubGlobal('open', winOpen);
    window.open = winOpen;

    await beginWebLogin();

    const url = new URL(winOpen.mock.calls[0][0]);
    expect(url.origin).toBe('https://ddn.test');
    expect(url.pathname).toBe('/auth/desktop-callback');
    expect(url.searchParams.get('redirect')).toBe(
      `${window.location.origin}${window.location.pathname}`,
    );
    // 浏览器里没有 loopback 端口 ⇒ 绝不能带 port（带 0 或 NaN 都是错）
    expect(url.searchParams.has('port')).toBe(false);
    expect(winOpen.mock.calls[0][1]).toBe('_self');
  });

  it('⭐ 闭环：回跳 URL 能被 parseWebAuthCallback 解析回同一份 state / device_code', async () => {
    const winOpen = vi.fn();
    vi.stubGlobal('open', winOpen);
    window.open = winOpen;

    await beginWebLogin();
    const loginUrl = new URL(winOpen.mock.calls[0][0]);
    const redirect = loginUrl.searchParams.get('redirect')!;
    const state = loginUrl.searchParams.get('state')!;
    const deviceCode = loginUrl.searchParams.get('device_code')!;

    // ddn-hub `/auth/desktop-callback` 干的事：`location.replace(\`${redirect}?state=…&device_code=…\`)`
    const backUrl = `${redirect}?state=${state}&device_code=${deviceCode}`;
    expect(parseWebAuthCallback(backUrl)).toEqual({ state, deviceCode });
    // state 仍然只消费一次（同一次登录只能对上一次）
    expect(consumeDesktopLoginState(state)).toBe(true);
    expect(consumeDesktopLoginState(state)).toBe(false);
  });

  it('⭐ 回跳地址不带查询串（ddn-hub 会自己拼 ?state=…）', () => {
    expect(getWebLoginRedirect()).toBe(`${window.location.origin}${window.location.pathname}`);
    expect(getWebLoginRedirect()).not.toContain('?');
    const built = new URL(buildWebLoginUrl('st-1', 'dc-1'));
    expect(built.searchParams.get('redirect')).toBe(getWebLoginRedirect());
  });
});
