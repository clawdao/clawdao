/**
 * ⭐⭐⭐ v1.0.34 / plan 119 —— **账号服务传输层的行为守卫**。
 *
 * ## 为什么需要「行为级」而不是只靠「源码扫描」
 *
 * `noRawAccountFetch.test.ts` 是**源码扫描**守卫 ⇒ 它按**字面量**找端点
 * ⇒ 而真实调用点大多长这样：
 *
 * ```ts
 * const base = getGatewayApiRoot(args.baseUrl);   // ← 根在上一行
 * const res = await fetch(`${base}/v1/balance`);  // ← URL 只是一个局部变量
 * ```
 *
 * ⇒ 扫描器看不见「这个 `base` 是账号服务的根」⇒ **变异 M1（把 balance 退回裸
 *   fetch）扫描守卫是绿的** ⇒ 扫描守卫**单独用不够**。
 *
 * ⇒ 本文件是**行为级**的：真的调那些函数，然后断言
 *   ① `invoke('proxy_http_request', …)` **被调用过**（走了代理）；
 *   ② `globalThis.fetch` **一次都没被调用**（渲染进程没有直发）。
 *
 * ⭐ 这两条合起来 = 「请求从 sidecar 出网」这件事的**完整**证明。
 *
 * @module services/http/__tests__/accountServiceTransport
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../../services/store', () => ({
  localStore: { get: vi.fn(() => null), set: vi.fn() },
}));
// ⭐ 凭证：账号会话在这层读 ⇒ 这里给一份假的（否则「没登录」分支会提前返回，
//   断言就变成「什么都没发生」⇒ 恒绿）。
vi.mock('../../../services/accountBridge', () => ({
  getDdnHubAuthHeaders: async () => ({ Authorization: 'Bearer t' }),
  getDdnHubSessionToken: async () => 't',
}));

import { configureStore } from '@reduxjs/toolkit';

import { invoke } from '../../../services/tauri';
import { fetchOfficialGatewayBalance, fetchOfficialGatewayUsage } from '../../../store/officialGatewayThunks';
import modelReducer from '../../../store/modelSlice';
import { fetchOfficialModels } from '../../../services/llm/officialGateway';
import { ackDesktopLogin } from '../../../services/desktopAuthAck';

/** ⭐ thunk 必须**经 store dispatch**才会真的跑（直接调用只是拿到一个函数）。 */
function makeStore() {
  return configureStore({
    reducer: { model: modelReducer },
    preloadedState: {
      model: {
        entries: [],
        activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
        activeModelByCapability: {},
        validationStatus: {},
      },
    } as any,
    middleware: (gDM: any) => gDM({ serializableCheck: false }),
  });
}

const invokeMock = vi.mocked(invoke);

let fetchMock: ReturnType<typeof vi.fn>;
const originalFetch = globalThis.fetch;

/** 代理替身：任何账号服务请求都回 200 + 一个能解析的 JSON。 */
function stubProxy(body: unknown = {}): void {
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === 'proxy_http_request') {
      return { status: 200, body: JSON.stringify(body) };
    }
    return null;
  });
}

/** 代理调用过几次、分别带了什么 URL。 */
function proxyCalls(): Array<{ cmd: string; url?: string; method?: string }> {
  return invokeMock.mock.calls.map(([cmd, args]) => {
    const req = (args as { req?: { url?: string; method?: string } } | undefined)?.req;
    return { cmd: String(cmd), url: req?.url, method: req?.method };
  });
}

beforeEach(() => {
  invokeMock.mockReset();
  fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('账号服务的传输层 —— 走代理，不直发', () => {
  it('① ⭐⭐ 余额：走代理，且渲染进程**一次都没**直连', async () => {
    stubProxy({ available: { tokens: 10 } });
    await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }) as any,
    );

    const calls = proxyCalls();
    expect(calls.length, '余额必须经代理出网').toBeGreaterThan(0);
    expect(calls[0].cmd).toBe('proxy_http_request');
    expect(calls[0].url).toContain('/v1/balance');
    expect(fetchMock, '渲染进程不许直连账号服务（会被 CORS 预检拦掉）').not.toHaveBeenCalled();
  });

  it('② ⭐⭐ 用量：走代理，且渲染进程**一次都没**直连', async () => {
    stubProxy({ tokens: 1, byModel: [], bySession: [] });
    await makeStore().dispatch(
      fetchOfficialGatewayUsage({ token: 't', baseUrl: 'https://x.test' }) as any,
    );

    const calls = proxyCalls();
    expect(calls.length, '用量必须经代理出网').toBeGreaterThan(0);
    expect(calls[0].url).toContain('/v1/usage');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('③ ⭐⭐ 模型目录：走代理，且渲染进程**一次都没**直连', async () => {
    stubProxy({ data: [{ id: 'gpt-4o' }] });
    const res = await fetchOfficialModels({ token: 't', baseUrl: 'https://x.test' });

    expect(res.ok).toBe(true);
    const calls = proxyCalls();
    expect(calls.length, '模型目录必须经代理出网').toBeGreaterThan(0);
    expect(calls[0].url).toContain('/v1/models');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('④ ⭐⭐ 登录上报：走代理（否则网页那边只能等超时 ⇒ 用户看到「已过期」）', async () => {
    stubProxy({ ok: true });
    const ok = await ackDesktopLogin({ state: 's1', ok: true });

    expect(ok).toBe(true);
    const calls = proxyCalls();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0].url).toContain('/api/v1/desktop-auth/handoff/ack');
    expect(calls[0].method).toBe('POST');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('⑤ ⭐ 代理打不通时，**失败原因**要带人话（不许只说「没有数据」）', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'proxy_http_request') throw new Error('getaddrinfo ENOTFOUND limschain.com');
      return null;
    });

    // 余额路径：thunk 把原因记进 sink（界面显示它）。
    const reasons: Array<string | null> = [];
    const { registerBalanceErrorSink } = await import('../../../store/officialGatewayThunks');
    registerBalanceErrorSink((r) => reasons.push(r));
    await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }) as any,
    );

    expect(reasons.length, '失败必须记下原因').toBeGreaterThan(0);
    expect(String(reasons[0])).toContain('ENOTFOUND');
  });
});
