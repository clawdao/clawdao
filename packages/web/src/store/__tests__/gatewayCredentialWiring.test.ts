/**
 * 凭证接线契约 —— 官方算力的请求**真的带上了登录 token 吗**。
 *
 * ⚠️ 这个测试是为一个**已经发生过的缺陷**写的。
 *
 * 缺陷：`fetchOfficialModels` / `fetchOfficialGatewayBalance` /
 * `fetchOfficialGatewayUsage` 三处都调了无参的 `getDdnHubAuthToken()`，
 * 而那个函数的 `localStorage['ddnHubToken']` 回落分支
 * **全仓从来没有一处写入过**。桌面端真正的凭证在 Tauri `store.bin` 的
 * `auth_state.ddnHub.authToken` 里。
 *
 * 后果：token 永远是空串 → `/v1/models` 永远「未登录」、
 * `/v1/balance` 与 `/v1/usage` 永远 `return null`。
 * **整个客户端网关在运行时是死的，而当时 55 个相关测试全绿** ——
 * 因为它们全都 mock 了 token 源。
 *
 * 所以这个测试的原则是：**能不 mock 就不 mock**。
 * 它让真实的 accountBridge 从真实的 store 里读凭证，只 mock 网络出口，
 * 然后断言 `Authorization` 头里确实是那个凭证。
 * 这样「凭证读错地方」这一类缺陷会直接变红。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

import { getDdnHubSessionToken, ACCOUNT_SESSION_CHANGED_EVENT } from '../../services/accountBridge';
import { getDdnHubAuthToken } from '../../services/ddnHubConfig';
import { fetchOfficialModels } from '../../services/llm/officialGateway';
import { invoke } from '../../services/tauri';
import { stubAccountServiceViaFetch } from '../../test-utils/accountProxy';
import { fetchOfficialGatewayBalance, fetchOfficialGatewayUsage } from '../officialGatewayThunks';
import modelReducer from '../modelSlice';

/** Tauri store.bin 的内容。accountBridge 通过它取凭证。 */
const storeBin = new Map<string, unknown>();

vi.mock('../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../services/store', () => ({
  localStore: {
    getItem: async (k: string) => (storeBin.has(k) ? storeBin.get(k) : null),
    setItem: async (k: string, v: unknown) => { storeBin.set(k, v); },
    removeItem: async (k: string) => { storeBin.delete(k); },
  },
}));
// ⚠️ 故意 **不** mock services/ddnHubConfig 的 token 读取，也不 mock
// accountBridge —— 这正是原缺陷能藏住的地方。

const makeStore = () =>
  configureStore({
    reducer: { model: modelReducer },
    preloadedState: {
      model: {
        entries: [],
        activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
        activeModelByCapability: {},
        validationStatus: {},
      },
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });

const AUTH_KEY = 'auth_state';
const CREDENTIAL = 'jwt-from-store-bin';

function signedIn() {
  storeBin.set(AUTH_KEY, {
    ddnHub: {
      status: 'connected',
      displayName: 'Tester',
      email: 't@example.com',
      daoName: 'Default',
      daoId: 'dao-1',
      roleLabel: 'DAO 创建者',
      connectedAt: '2026-09-30T00:00:00.000Z',
      source: 'credentials',
      baseUrl: 'https://ddn.test',
      authToken: CREDENTIAL,
    },
  });
}

let requests: Array<{ url: string; auth: string | null; dao: string | null }>;
beforeEach(() => {
  storeBin.clear();
  requests = [];
  signedIn();
  // ⭐ v1.0.34 / plan 119 —— 账号服务走 sidecar 代理（见 accountFetch）：
  //   代理替身把请求转交给这个 `fetch` 假身 ⇒ 下面那些「请求长什么样」
  //   的断言依然成立（验的是**代理被要求打什么**，而不是渲染进程直发）。
  stubAccountServiceViaFetch(vi.mocked(invoke));

  vi.stubGlobal('fetch', async (url: string, init?: any) => {
    requests.push({
      url: String(url),
      auth: init?.headers?.Authorization ?? null,
      dao: init?.headers?.['X-Dao-Id'] ?? null,
    });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        object: 'list',
        data: [{ id: 'gpt-4o', object: 'model', owned_by: 'openai', ddn: { id: 'uuid-1' } }],
        available: { tokens: 1005000 },
        total: 1005000,
        nextExpiry: null,
        daily: null,
        breakdown: [],
        tokens: 1234,
        byModel: [],
        from: '',
        to: '',
      }),
    } as any;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getDdnHubSessionToken — 凭证的唯一读取入口', () => {
  it('reads the credential the desktop actually stores (store.bin, not localStorage)', async () => {
    expect(await getDdnHubSessionToken()).toBe(CREDENTIAL);
  });

  it('returns empty when signed out — no throw, no stale value', async () => {
    storeBin.clear();
    expect(await getDdnHubSessionToken()).toBe('');
  });

  it('never reads a localStorage key (that fallback was the bug)', async () => {
    // Even if some legacy code left a decoy behind, we must ignore it.
    localStorage.setItem('ddnHubToken', 'decoy-token-must-not-be-used');
    try {
      expect(await getDdnHubSessionToken()).toBe(CREDENTIAL);
    } finally {
      localStorage.removeItem('ddnHubToken');
    }
  });

  it('getDdnHubAuthToken no longer has a storage fallback', () => {
    localStorage.setItem('ddnHubToken', 'decoy-token-must-not-be-used');
    try {
      // The dead branch is gone; only an explicit account counts.
      expect(getDdnHubAuthToken(null)).toBe('');
      expect(getDdnHubAuthToken({ token: 'explicit' })).toBe('explicit');
    } finally {
      localStorage.removeItem('ddnHubToken');
    }
  });
});

describe('官方算力请求真的带上 Authorization 了吗', () => {
  it('/v1/models', async () => {
    await fetchOfficialModels({ baseUrl: 'https://ddn.test' });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('https://ddn.test/api/v1/models');
    expect(requests[0].auth).toBe(`Bearer ${CREDENTIAL}`);
  });

  it('/v1/balance', async () => {
    const action: any = await makeStore().dispatch(
      fetchOfficialGatewayBalance({ baseUrl: 'https://ddn.test' }),
    );
    expect(action.payload).not.toBeNull();
    expect(requests[0].url).toBe('https://ddn.test/api/v1/balance');
    expect(requests[0].auth).toBe(`Bearer ${CREDENTIAL}`);
  });

  it('/v1/usage', async () => {
    const action: any = await makeStore().dispatch(
      fetchOfficialGatewayUsage({ baseUrl: 'https://ddn.test' }),
    );
    expect(action.payload).not.toBeNull();
    expect(requests[0].url).toContain('/v1/usage');
    expect(requests[0].auth).toBe(`Bearer ${CREDENTIAL}`);
  });
});

describe('DAO 上下文：不带 X-Dao-Id，服务端就按「第一个 DAO」归因', () => {
  // 服务端 appAuth 的 DAO 优先级：currentDao → X-Dao-Id 头 → query → body。
  // 桌面端这几个都不发时会走「智能初始化」，取 created_at DESC 的第一个 DAO。
  // 单 DAO 用户看不出差别，多 DAO 用户看到的账会和实际消费的 DAO 错位。
  it('/v1/models sends the active DAO', async () => {
    await fetchOfficialModels({ baseUrl: 'https://ddn.test' });
    expect(requests[0].dao).toBe('dao-1');
  });

  it('/v1/balance sends the active DAO', async () => {
    await makeStore().dispatch(fetchOfficialGatewayBalance({ baseUrl: 'https://ddn.test' }));
    expect(requests[0].dao).toBe('dao-1');
  });

  it('/v1/usage sends the active DAO', async () => {
    await makeStore().dispatch(fetchOfficialGatewayUsage({ baseUrl: 'https://ddn.test' }));
    expect(requests[0].dao).toBe('dao-1');
  });

  it('an explicit token argument is still honoured (no session read needed)', async () => {
    await fetchOfficialModels({ baseUrl: 'https://ddn.test', token: 'explicit-token' });
    expect(requests[0].auth).toBe('Bearer explicit-token');
    // 没读会话 → 不编造 DAO 头，让服务端按自己的规则回落
    expect(requests[0].dao).toBeNull();
  });
});

describe('未登录时的行为：说清楚「没登录」，而不是假装读到了', () => {
  it('/v1/models reports 未登录 without hitting the network', async () => {
    storeBin.clear();
    const res = await fetchOfficialModels({ baseUrl: 'https://ddn.test' });

    expect(res.ok).toBe(false);
    expect(res.models).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  it('/v1/balance resolves to null (pill shows "读取中"), never a fabricated number', async () => {
    storeBin.clear();
    const action: any = await makeStore().dispatch(
      fetchOfficialGatewayBalance({ baseUrl: 'https://ddn.test' }),
    );

    expect(action.payload).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it('/v1/usage resolves to null', async () => {
    storeBin.clear();
    const action: any = await makeStore().dispatch(
      fetchOfficialGatewayUsage({ baseUrl: 'https://ddn.test' }),
    );

    expect(action.payload).toBeNull();
    expect(requests).toHaveLength(0);
  });
});

describe('登录完成后能立刻用上（事件驱动，不靠重启）', () => {
  it('picking up a session written after mount works without a reload', async () => {
    storeBin.clear();
    // 先以未登录状态读一次（此时应该什么都不发）
    const first = await fetchOfficialModels({ baseUrl: 'https://ddn.test' });
    expect(first.ok).toBe(false);
    expect(requests).toHaveLength(0);

    // 浏览器登录完成 → accountBridge 落盘并广播
    signedIn();
    window.dispatchEvent(new CustomEvent(ACCOUNT_SESSION_CHANGED_EVENT));

    expect(await getDdnHubSessionToken()).toBe(CREDENTIAL);
    const second = await fetchOfficialModels({ baseUrl: 'https://ddn.test' });
    expect(second.ok).toBe(true);
    expect(requests[0].auth).toBe(`Bearer ${CREDENTIAL}`);
  });
});
