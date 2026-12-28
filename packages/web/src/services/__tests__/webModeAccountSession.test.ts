/**
 * ⭐⭐ web 形态（浏览器访问 `http://localhost:5291` / preview）：会话**真的能落盘**。
 *
 * ── 为什么需要这组测试（用户报障的第三段）──────────────────────────────
 * 光有「回调被读到」还不够 —— `persistSession()`（会话唯一写入点）是通过
 * `localStore` 落盘的，而 `localStore` 原来是 `tauri-plugin-store` 的薄封装：
 * 浏览器里 `window.__TAURI_INTERNALS__` 不存在 ⇒ 每次 `setItem` 都抛
 * `Cannot read properties of undefined (reading 'invoke')`
 * ⇒ **登录回调消费完成，会话依然写不进去** ⇒ 界面永远停在「未登录」。
 *
 * 修法：`localStore` 在 web 形态换后端（localStorage，见 services/store.ts）——
 * 换的是**后端**，不是第二套存储机制（ADR-045：凭证只有一处保管）。
 *
 * ── 这里守的不变式 ──────────────────────────────────────────────────────
 *   1. web 形态下 `loginWithClientToken` 能把会话写进 localStorage，
 *      且**完全不碰** plugin-store（碰了就抛 —— 那正是报障里那条异常）；
 *   2. 写完之后 `clawdao:account-session-changed` 被派发（界面靠它切到已登录）；
 *   3. 写进去的会话 `getSession()` 读得回来（刷新页面也还记得）。
 *
 * ⚠️ 之所以敢在测试里把 `@tauri-apps/plugin-store` 做成「一调就炸」：
 *   若实现失手退回桌面后端，这组测试会**立刻红**，而不是悄悄绿。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const pluginStoreCalls = vi.hoisted(() => ({ load: 0 }));

vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: async () => {
      pluginStoreCalls.load += 1;
      throw new TypeError("Cannot read properties of undefined (reading 'invoke')");
    },
  },
}));

const requestDdnHubMock = vi.fn();
vi.mock('../http/ddnHubApi', () => ({
  requestDdnHub: (...args: unknown[]) => requestDdnHubMock(...args),
}));
vi.mock('../ddnHubConfig', () => ({ getAccountBaseUrl: () => 'https://ddn.test' }));

import { accountBridgeService, ACCOUNT_SESSION_CHANGED_EVENT } from '../accountBridge';
import { localStore, WEB_STORE_PREFIX } from '../store';

const FORCE_WEB = '__CLAWDAO_FORCE_WEB_MODE__';

function setWebMode(on: boolean) {
  const g = globalThis as unknown as Record<string, unknown>;
  if (on) g[FORCE_WEB] = '1';
  else delete g[FORCE_WEB];
}

/** ddn-hub 三个接口的最小成功响应（`syncCredentialSession` 会打这三个）。 */
function mockDdnHubOk() {
  requestDdnHubMock.mockImplementation(async (opts: { path: string }) => {
    if (opts.path.startsWith('/api/v1/auth/session')) {
      return { user: { username: 'webuser', currentDaoId: 'dao-1' } };
    }
    if (opts.path.startsWith('/api/v1/user/profile')) {
      return { user: { username: 'webuser', nickname: '网页用户' } };
    }
    if (opts.path.startsWith('/api/v1/user/daos')) {
      return { items: [{ daoId: 'dao-1', daoName: '测试组织', isCurrent: true }], total: 1 };
    }
    return {};
  });
}

describe('⭐⭐ web 形态：会话落盘 + 广播', () => {
  let changed: string[] = [];

  beforeEach(() => {
    setWebMode(true);
    pluginStoreCalls.load = 0;
    requestDdnHubMock.mockReset();
    window.localStorage.clear();
    changed = [];
    window.addEventListener(ACCOUNT_SESSION_CHANGED_EVENT, () => changed.push('changed'));
  });

  afterEach(() => {
    setWebMode(false);
    window.localStorage.clear();
  });

  it('⭐ loginWithClientToken 把会话写进 localStorage，且不碰 plugin-store', async () => {
    mockDdnHubOk();

    const session = await accountBridgeService.loginWithClientToken({
      token: 'lims_client_token',
      state: 'state-web-1',
      tokenUuid: 'uuid-1',
    });

    expect(session.displayName).toBeTruthy();
    // ⭐ 桌面后端一次都没被碰过（碰了必然抛 reading 'invoke'）
    expect(pluginStoreCalls.load).toBe(0);

    // ⭐ 真的落进 localStorage（键带前缀，值是 JSON）
    const raw = window.localStorage.getItem(`${WEB_STORE_PREFIX}auth_state`);
    expect(raw).toBeTruthy();
    const stored = JSON.parse(raw!) as { ddnHub?: { authToken?: string } };
    expect(stored.ddnHub?.authToken).toBe('lims_client_token');
  });

  it('⭐ 落盘后派发 clawdao:account-session-changed（界面靠它切到已登录）', async () => {
    mockDdnHubOk();

    await accountBridgeService.loginWithClientToken({
      token: 'lims_client_token',
      state: 'state-web-2',
    });

    expect(changed.length).toBeGreaterThan(0);
  });

  it('⭐ 会话读得回来（刷新页面后 getSession 仍然有会话）', async () => {
    mockDdnHubOk();

    await accountBridgeService.loginWithClientToken({
      token: 'lims_client_token',
      state: 'state-web-3',
    });
    const reread = await accountBridgeService.getSession();

    expect(reread?.displayName).toBeTruthy();
    expect(reread?.authToken).toBe('lims_client_token');
  });

  it('⭐ 登出（clearSession）也能落盘 —— 不会因为写不进去把「已登录」卡住', async () => {
    mockDdnHubOk();
    await accountBridgeService.loginWithClientToken({
      token: 'lims_client_token',
      state: 'state-web-4',
    });

    await accountBridgeService.clearSession();

    expect(await accountBridgeService.getSession()).toBeNull();
    expect(pluginStoreCalls.load).toBe(0);
  });

  it('web 形态 localStore 直接读写（getItem / setItem / removeItem）', async () => {
    await localStore.setItem('some_key', { a: 1 });
    expect(await localStore.getItem('some_key')).toEqual({ a: 1 });
    expect(window.localStorage.getItem(`${WEB_STORE_PREFIX}some_key`)).toBe('{"a":1}');

    await localStore.removeItem('some_key');
    expect(await localStore.getItem('some_key')).toBeNull();
  });
});
