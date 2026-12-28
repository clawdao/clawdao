/**
 * ⭐⭐ web 形态（浏览器访问 `http://localhost:5291` / Vite preview）的登录回调闭环。
 *
 * ── 用户报障现场（2026-12-11）────────────────────────────────────────────
 * 浏览器里点「网页登录」：
 *   ① 右上角弹未捕获异常 `Cannot read properties of undefined (reading 'invoke')`
 *      —— `plugin-shell` 的 `open` 在浏览器里必抛（`__TAURI_INTERNALS__` 不存在）；
 *   ② 浏览器打开了登录页，但登录完成后**永远回不到网页端**：回跳地址是
 *      `clawdao://auth/callback`（浏览器里的死链），而消费端只听 Tauri 的
 *      deep-link / loopback 事件 —— 浏览器里两个都不存在。
 *
 * ── 修完之后的链路（这里守的就是它）────────────────────────────────────
 *   `beginWebLogin()` → ddn-hub `/auth/desktop-callback?…&redirect=<当前 web 页面>`
 *   → 登录完成后 ddn-hub 重定向回 `<当前 web 页面>?state=…&device_code=…`
 *   → **本组件读地址栏** → 校验 state（sessionStorage 单次）→ 用 device_code 换
 *     客户端专用凭证 → 落会话（accountBridge.persistSession，会派发
 *     `clawdao:account-session-changed`）→ onLoggedIn。
 *
 * ── 为什么用行为测试 ────────────────────────────────────────────────────
 *   要守的是「**地址栏参数被读到了、state 对上了、凭证换到了、参数被抹掉了**」
 *   这几件事的运行结果 —— 静态守卫只能证明代码长什么样。
 *   用 `__CLAWDAO_FORCE_WEB_MODE__` 把 `services/tauri` 拨到 web 形态，
 *   跑的是组件真实的 handleParsed / completeLogin 路径。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  loginWithClientTokenCalls: [] as Array<Record<string, unknown>>,
  loginViaCallbackCalls: [] as Array<Record<string, unknown>>,
  exchangeCalls: [] as string[],
  toasts: [] as Array<{ message: string; kind: string }>,
}));

// ⭐ deep-link 插件在浏览器里就是那句报错的来源（`invoke` undefined）。
//   这里让它「被调用就抛」，用来证明 web 分支**根本不碰**它。
const getCurrentDeepLink = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error("Cannot read properties of undefined (reading 'invoke')");
  }),
);

vi.mock('@tauri-apps/plugin-deep-link', () => ({
  getCurrent: () => getCurrentDeepLink(),
}));

vi.mock('../../../services/store', () => ({
  localStore: {
    getItem: async (key: string) => h.store.get(key) ?? null,
    setItem: async (key: string, value: unknown) => {
      h.store.set(key, value);
    },
    removeItem: async (key: string) => {
      h.store.delete(key);
    },
  },
}));

vi.mock('../../../services/desktopAuthAck', () => ({
  ackDesktopLogin: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../../services/accountClientToken', () => ({
  exchangeDeviceCodeForToken: async (code: string) => {
    h.exchangeCalls.push(code);
    return { token: 'lims_client_token', tokenUuid: 'uuid-1' };
  },
}));

const FAKE_SESSION = {
  source: 'credentials',
  authenticated: true,
  displayName: 'web-user',
  credentialKind: 'api-token',
};

vi.mock('../../../services/accountBridge', () => ({
  accountBridgeService: {
    loginWithClientToken: async (arg: Record<string, unknown>) => {
      h.loginWithClientTokenCalls.push(arg);
      return FAKE_SESSION;
    },
    loginViaCallback: async (arg: Record<string, unknown>) => {
      h.loginViaCallbackCalls.push(arg);
      return FAKE_SESSION;
    },
  },
}));

import DesktopAuthCallbackHandler from '../DesktopAuthCallbackHandler';
import { saveDesktopLoginState } from '../../../services/desktopLoginState';

const FORCE_WEB = '__CLAWDAO_FORCE_WEB_MODE__';

function setWebMode(on: boolean) {
  const g = globalThis as unknown as Record<string, unknown>;
  if (on) g[FORCE_WEB] = '1';
  else delete g[FORCE_WEB];
}

/** 模拟 ddn-hub 把浏览器重定向回来：`<web 页面>?state=…&device_code=…`。 */
function setAddressBar(search: string) {
  window.history.replaceState({}, '', `/${search}`);
}

function renderHandler() {
  const onLoggedIn = vi.fn();
  const onCloseLoginModal = vi.fn();
  render(
    <DesktopAuthCallbackHandler onLoggedIn={onLoggedIn} onCloseLoginModal={onCloseLoginModal} />,
  );
  return { onLoggedIn, onCloseLoginModal };
}

describe('⭐⭐ web 形态登录回调（地址栏）', () => {
  beforeEach(() => {
    setWebMode(true);
    h.store.clear();
    h.loginWithClientTokenCalls.length = 0;
    h.loginViaCallbackCalls.length = 0;
    h.exchangeCalls.length = 0;
    h.toasts.length = 0;
    getCurrentDeepLink.mockClear();
    window.sessionStorage.clear();
    setAddressBar('');
    window.addEventListener('app:showToast', (e) => {
      h.toasts.push((e as CustomEvent).detail);
    });
  });

  afterEach(() => {
    cleanup();
    setWebMode(false);
    setAddressBar('');
  });

  it('⭐ 地址栏里的 state + device_code 被消费 → 换客户端凭证 → onLoggedIn', async () => {
    saveDesktopLoginState('state-web-1');
    setAddressBar('?state=state-web-1&device_code=dc-web-1');

    const { onLoggedIn, onCloseLoginModal } = renderHandler();

    await waitFor(() => expect(h.loginWithClientTokenCalls.length).toBe(1));
    expect(h.exchangeCalls).toEqual(['dc-web-1']);
    expect(h.loginWithClientTokenCalls[0]).toMatchObject({
      token: 'lims_client_token',
      state: 'state-web-1',
      tokenUuid: 'uuid-1',
    });
    await waitFor(() => expect(onLoggedIn).toHaveBeenCalledWith(FAKE_SESSION));
    expect(onCloseLoginModal).toHaveBeenCalled();
  });

  it('⭐ 一次性参数被抹出地址栏（刷新不重放 / 不留在历史里）', async () => {
    saveDesktopLoginState('state-web-2');
    setAddressBar('?state=state-web-2&device_code=dc-web-2');

    renderHandler();

    await waitFor(() => expect(h.loginWithClientTokenCalls.length).toBe(1));
    expect(window.location.search).toBe('');
    expect(window.location.pathname).toBe('/');
  });

  it('⭐ web 形态**不碰** deep-link 插件（浏览器里必抛 reading invoke）', async () => {
    saveDesktopLoginState('state-web-3');
    setAddressBar('?state=state-web-3&device_code=dc-web-3');

    renderHandler();

    await waitFor(() => expect(h.loginWithClientTokenCalls.length).toBe(1));
    expect(getCurrentDeepLink).not.toHaveBeenCalled();
  });

  it('⭐ state 对不上 ⇒ 不登录（CSRF 保护），但仍把参数抹掉', async () => {
    saveDesktopLoginState('state-other');
    setAddressBar('?state=state-web-bad&device_code=dc-web-bad');

    const { onLoggedIn } = renderHandler();

    await waitFor(() => expect(h.toasts.length).toBeGreaterThan(0));
    expect(h.toasts[0].kind).toBe('error');
    expect(h.toasts[0].message).toContain('state');
    expect(h.loginWithClientTokenCalls).toHaveLength(0);
    expect(onLoggedIn).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
  });

  it('⭐ 旧协议 token 也能走通（兼容旧 ddn-hub 回跳）', async () => {
    saveDesktopLoginState('state-web-4');
    setAddressBar('?state=state-web-4&token=jwt.session.token');

    renderHandler();

    await waitFor(() => expect(h.loginViaCallbackCalls.length).toBe(1));
    expect(h.loginViaCallbackCalls[0]).toMatchObject({
      token: 'jwt.session.token',
      state: 'state-web-4',
    });
    expect(h.exchangeCalls).toHaveLength(0);
  });

  it('普通访问（地址栏没有回调参数）⇒ 什么都不做', async () => {
    const { onLoggedIn } = renderHandler();

    // 给足 microtask 时间，确认它真的没动
    await new Promise((r) => setTimeout(r, 20));
    expect(h.loginWithClientTokenCalls).toHaveLength(0);
    expect(h.loginViaCallbackCalls).toHaveLength(0);
    expect(onLoggedIn).not.toHaveBeenCalled();
    expect(getCurrentDeepLink).not.toHaveBeenCalled();
  });
});
