/**
 * useDdnHubAccountSession — ddn-hub 登录态的共享读法。
 *
 * 钉的是那条**唯一**的刷新链路：登录是在系统浏览器里完成的，本窗口收不到
 * 任何通知，所以 `accountBridgeService` 在唯一写入点 `persistSession()`
 * 里广播 `clawdao:account-session-changed`，hook 订阅它。
 *
 * 这条链路一旦断掉不会抛异常，只会静默地让用户「登录成功但界面还是未登录」，
 * 所以必须同时验两端：写入端真的广播、hook 真的收到了。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const getItemMock = vi.fn();
const setItemMock = vi.fn();

vi.mock('../../services/store', () => ({
  localStore: {
    getItem: (k: string) => getItemMock(k),
    setItem: (k: string, v: unknown) => setItemMock(k, v),
  },
}));
vi.mock('../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../services/ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://ddn.test',
  getDdnHubAuthToken: () => null,
}));

const beginWebLoginMock = vi.fn();
vi.mock('../../services/accountWebLogin', () => ({
  beginWebLogin: () => beginWebLoginMock(),
}));

import { useDdnHubAccountSession } from '../useDdnHubAccountSession';
import {
  ACCOUNT_SESSION_CHANGED_EVENT,
  accountBridgeService,
  type DdnHubAccountSession,
} from '../../services/accountBridge';

/** 造一个带 `exp` 的 JWT（只读 payload，不验签）。 */
function makeJwt(expSeconds: number): string {
  const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ exp: expSeconds })}.c2ln`;
}

const SESSION: DdnHubAccountSession = {
  status: 'connected',
  displayName: 'Tester',
  email: 't@example.com',
  daoName: 'Default',
  daoId: 'dao-1',
  roleLabel: 'DAO 创建者',
  connectedAt: '2026-09-30T00:00:00.000Z',
  source: 'credentials',
  baseUrl: 'https://ddn.test',
  // ⭐ plan 141 —— 默认夹具用一枚「永不过期」的 JWT：credentialKind 缺省 =
  //   session-jwt ⇒ 走本地 exp 分支 ⇒ loggedIn=true。
  //   （旧夹具 'token-abc' 是非 JWT，plan 141 后本地判「不可用」，不再适合
  //    作为「已登录」的默认夹具；非 JWT 场景改由下面的 api-token 测试覆盖。）
  authToken: makeJwt(4102444800), // 2100-01-01
};

describe('useDdnHubAccountSession', () => {
  let getSessionSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    getItemMock.mockReset().mockResolvedValue({});
    setItemMock.mockReset().mockResolvedValue(undefined);
    beginWebLoginMock.mockReset().mockResolvedValue(undefined);
    getSessionSpy = vi
      .spyOn(accountBridgeService, 'getSession')
      .mockResolvedValue(null as DdnHubAccountSession | null);
  });

  it('reports "not logged in" after the first read, not a permanent loading state', async () => {
    const { result } = renderHook(() => useDdnHubAccountSession());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.loggedIn).toBe(false);
    expect(result.current.session).toBeNull();
  });

  it('treats a failed read as "not logged in" — it must not get stuck on loading', async () => {
    getSessionSpy.mockRejectedValue(new Error('store unavailable'));
    const { result } = renderHook(() => useDdnHubAccountSession());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.loggedIn).toBe(false);
  });

  it('picks up a session that was already stored before mount (cold start)', async () => {
    getSessionSpy.mockResolvedValue(SESSION);
    const { result } = renderHook(() => useDdnHubAccountSession());

    await waitFor(() => expect(result.current.loggedIn).toBe(true));
    expect(result.current.session?.displayName).toBe('Tester');
  });

  it('re-reads when the account service announces a change (login completed in the browser)', async () => {
    const { result } = renderHook(() => useDdnHubAccountSession());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.loggedIn).toBe(false);

    getSessionSpy.mockResolvedValue(SESSION);
    act(() => {
      window.dispatchEvent(new CustomEvent(ACCOUNT_SESSION_CHANGED_EVENT));
    });

    await waitFor(() => expect(result.current.loggedIn).toBe(true));
  });

  it('stops listening after unmount — no state updates on a dead component', async () => {
    const { result, unmount } = renderHook(() => useDdnHubAccountSession());
    await waitFor(() => expect(result.current.loading).toBe(false));
    const callsBefore = getSessionSpy.mock.calls.length;

    unmount();
    act(() => {
      window.dispatchEvent(new CustomEvent(ACCOUNT_SESSION_CHANGED_EVENT));
    });

    expect(getSessionSpy.mock.calls.length).toBe(callsBefore);
  });

  it('delegates login to the shared web-login module (never to its own flow)', async () => {
    const { result } = renderHook(() => useDdnHubAccountSession());

    await act(async () => {
      await result.current.login();
    });

    expect(beginWebLoginMock).toHaveBeenCalledTimes(1);
    expect(result.current.loginError).toBeNull();
  });

  it('surfaces a login failure instead of pretending the click worked', async () => {
    beginWebLoginMock.mockRejectedValue(new Error('没有可用的浏览器'));
    const { result } = renderHook(() => useDdnHubAccountSession());

    await act(async () => {
      await result.current.login();
    });

    expect(result.current.loginError).toBe('没有可用的浏览器');
  });

  it('clears a stale login error on the next attempt', async () => {
    beginWebLoginMock.mockRejectedValueOnce(new Error('boom'));
    const { result } = renderHook(() => useDdnHubAccountSession());

    await act(async () => {
      await result.current.login();
    });
    expect(result.current.loginError).toBe('boom');

    await act(async () => {
      await result.current.login();
    });
    expect(result.current.loginError).toBeNull();
  });
});

describe('useDdnHubAccountSession —— 凭证过期时不得再说「已连接」', () => {
  // ⭐ 真实现场（2026-11-13）：本机 JWT 的 `exp` 早已到点（TTL 7 天），
  //   实打 `/api/v1/balance` 确实回 401 —— 而账号中心顶部照样显示
  //   「已连接 · 亿检智能体」⇒ **界面状态与实际凭证有效性脱节**。
  //
  //   ⇒ `loggedIn` 必须按 **token 是否可用** 判定，而不是
  //     `Boolean(session)`（只看会话在不在）。

  let getSessionSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    getItemMock.mockReset().mockResolvedValue({});
    setItemMock.mockReset().mockResolvedValue(undefined);
    beginWebLoginMock.mockReset().mockResolvedValue(undefined);
    getSessionSpy = vi
      .spyOn(accountBridgeService, 'getSession')
      .mockResolvedValue(null as DdnHubAccountSession | null);
  });

  it('token 已过期 ⇒ loggedIn=false（不再谎称「已连接」）', async () => {
    const expired = makeJwt(Math.floor(Date.now() / 1000) - 3600);
    getSessionSpy.mockResolvedValue({ ...SESSION, authToken: expired });

    const { result } = renderHook(() => useDdnHubAccountSession());

    await waitFor(() => expect(result.current.loading).toBe(false));
    // 破坏①：改回 `Boolean(session)` ⇒ 本条会红。
    expect(result.current.loggedIn).toBe(false);
    // ⚠️ session 本身仍在（用户没有被登出）⇒ 界面要能显示「重新登录」入口。
    expect(result.current.session).not.toBeNull();
  });

  it('token 未过期 ⇒ loggedIn=true', async () => {
    const valid = makeJwt(Math.floor(Date.now() / 1000) + 3600);
    getSessionSpy.mockResolvedValue({ ...SESSION, authToken: valid });

    const { result } = renderHook(() => useDdnHubAccountSession());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.loggedIn).toBe(true);
  });

  it('⚠️ JWT 结构但读不出 exp ⇒ 仍算已登录（JWT 分支逐字保留，宁可漏判不误判）', async () => {
    // 三段结构但 payload 畸形 ⇒ JWT 分支 ⇒ 读不出 exp 就不判过期 ⇒ 不踢人。
    // 破坏②：把「读不出 exp ⇒ 判过期」写进来 ⇒ 本条会红。
    getSessionSpy.mockResolvedValue({ ...SESSION, authToken: 'aaa.!!!not-base64!!!.ccc' });

    const { result } = renderHook(() => useDdnHubAccountSession());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.loggedIn).toBe(true);
  });

  it('token 为空 ⇒ loggedIn=false（没凭证就没登录）', async () => {
    getSessionSpy.mockResolvedValue({ ...SESSION, authToken: '' });

    const { result } = renderHook(() => useDdnHubAccountSession());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.loggedIn).toBe(false);
  });
});

describe('useDdnHubAccountSession —— plan 141 凭证种类分叉', () => {
  let getSessionSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    getItemMock.mockReset().mockResolvedValue({});
    setItemMock.mockReset().mockResolvedValue(undefined);
    beginWebLoginMock.mockReset().mockResolvedValue(undefined);
    getSessionSpy = vi
      .spyOn(accountBridgeService, 'getSession')
      .mockResolvedValue(null as DdnHubAccountSession | null);
  });

  const API_TOKEN_SESSION: DdnHubAccountSession = {
    ...SESSION,
    credentialKind: 'api-token',
    authToken: 'lims_AbCdEf123456',
    tokenUuid: 'token-uuid-1',
  };

  it('⭐ lims_ 客户端凭证 ⇒ loggedIn=true（本地无 exp，信任服务端；不能被本地误判踢掉）', async () => {
    // 破坏①：hook 仍无脑用 isSessionTokenUsable（对非 JWT 返回 false）⇒ 本条红
    //   —— 那会让刚用 lims_ 登录成功的用户立刻显示「未登录」。
    getSessionSpy.mockResolvedValue(API_TOKEN_SESSION);

    const { result } = renderHook(() => useDdnHubAccountSession());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.loggedIn).toBe(true);
  });

  it('⭐ lims_ 凭证被服务端 401 清会话后 ⇒ 事件驱动 loggedIn 降级为 false', async () => {
    getSessionSpy.mockResolvedValue(API_TOKEN_SESSION);
    const { result } = renderHook(() => useDdnHubAccountSession());
    await waitFor(() => expect(result.current.loggedIn).toBe(true));

    // handleAuthFailure 清会话 → persistSession 广播 → hook 重读到 null。
    getSessionSpy.mockResolvedValue(null);
    act(() => {
      window.dispatchEvent(new CustomEvent(ACCOUNT_SESSION_CHANGED_EVENT));
    });

    await waitFor(() => expect(result.current.loggedIn).toBe(false));
  });
});

describe('accountBridgeService → session-changed event contract', () => {
  beforeEach(() => {
    getItemMock.mockReset().mockResolvedValue({});
    setItemMock.mockReset().mockResolvedValue(undefined);
  });

  // 这条是整条链路的锚：hook 订阅的事件名必须和唯一写入点广播的事件名
  // 逐字一致。对不上不会有任何报错，只会「登录后界面不更新」。
  it('clearSession persists first, then announces the change', async () => {
    const onChange = vi.fn();
    window.addEventListener(ACCOUNT_SESSION_CHANGED_EVENT, onChange);

    try {
      await accountBridgeService.clearSession();
    } finally {
      window.removeEventListener(ACCOUNT_SESSION_CHANGED_EVENT, onChange);
    }

    expect(onChange).toHaveBeenCalledTimes(1);
    // 落盘必须发生在广播之前：监听方收到事件后立刻重新读，此时必须已经
    // 读得到新值。顺序反了就是一个经典的「读到旧值」的竞态。
    expect(setItemMock).toHaveBeenCalledTimes(1);
    expect(setItemMock.mock.invocationCallOrder[0]).toBeLessThan(
      onChange.mock.invocationCallOrder[0],
    );
  });

  it('uses the same event name the hook listens on', () => {
    // 显式写死字面量：常量被改名 / 复制时这里会红，而不是等到用户登录
    // 才发现界面不更新。
    expect(ACCOUNT_SESSION_CHANGED_EVENT).toBe('clawdao:account-session-changed');
  });
});
