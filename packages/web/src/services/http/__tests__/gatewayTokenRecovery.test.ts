/**
 * ⭐⭐⭐ v1.0.34 fix-54 —— **「Agent服务 鉴权失败」回归锁**（2026-11-02 真机）。
 *
 * ## 用户现场（原话）
 *
 * > 「原来好好的，现在怎么出现『✗ Agent服务 鉴权失败』了？」
 *
 * 控制台（每 2 秒刷一次）：
 *
 * ```
 * [fetchWithAuth] No auth token available — request may fail with 401
 * [fetchWithAuth] 401 Unauthorized — token may be invalid or expired
 *   { url: 'http://127.0.0.1:5291/api/cron/pending?…', hasToken: false }
 * ```
 *
 * ## 那个 bug 长什么样
 *
 * **两道保险同时失效**：
 *
 * 1. `gateway_status` 是 **gateway 托管**命令 ⇒ 桌面端它走 **HTTP** ⇒
 *    sidecar 还没 bind 端口时**必然**失败（启动竞态，不是原生能力坏了）。
 *    而旧代码把这个 HTTP 失败当成「原生 IPC 不可用」⇒
 *    **`_tauriUnavailable = true` 被永久闩死**
 *    ⇒ `getGatewayToken()` 从此**再也不问原生 IPC**，只读 localStorage。
 * 2. localStorage 里那份兜底 token **恰好是空的** ——
 *    2026-11-02 用户重装了应用，卸载器把 WebView2 profile 一起清了
 *    （真机取证：localStorage 的 leveldb 是当天 10:50:34 全新建的，只有 30 字节）。
 *
 * ⇒ 结果：渲染层**整个会话都没有 token** ⇒ 所有 `/api/*` 401
 *   ⇒ 界面上是「Agent服务 鉴权失败」，而 gateway 本身完全正常
 *   （真机实测：带 Rust 侧那份 token 打同一个端点 ⇒ **200**）。
 *
 * ## 这里守住的
 *
 * ① **一次 HTTP 失败不许闩死原生 IPC**（闩锁只能由原生 IPC 自己失败置位）；
 * ② **401 必须自愈**：只要原生 IPC 还活着，就重取 token 并重试一次；
 * ③ localStorage 为空（重装 / 清缓存）也必须能拿到 token。
 *
 * ⚠️ 判据是**行为**（请求头里有没有正确的 Bearer），不是源码字符串。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const nativeInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => nativeInvoke(...args),
}));

const TOKEN_KEY = 'pi_gateway_token';

/** 造一个带 `url` 的 JSON 响应（`httpFallbackStatus` 会读 `res.url` 取端口）。 */
function jsonResponse(body: unknown, status = 200, url = 'http://127.0.0.1:5291/api/x') {
  const res = new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
  Object.defineProperty(res, 'url', { value: url });
  return res;
}

const RUNNING = {
  name: 'agent-server',
  version: '1.0.33',
  status: 'running' as const,
  port: 5291,
  hostname: '127.0.0.1',
  pid: 1234,
  token: 'tok-native',
  startedAt: '2026-11-02T10:50:36+08:00',
  error: null,
};

/** 记录每次 fetch 的 url 与 Authorization 头。 */
let requests: Array<{ url: string; auth: string | null }> = [];

function installFetch(handler: (url: string, auth: string | null, attempt: number) => Response) {
  const seen = new Map<string, number>();
  globalThis.fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    const auth =
      (init?.headers as Record<string, string> | undefined)?.['Authorization'] ?? null;
    const attempt = (seen.get(url) ?? 0) + 1;
    seen.set(url, attempt);
    requests.push({ url, auth });
    return handler(url, auth, attempt);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  vi.resetModules();
  nativeInvoke.mockReset();
  requests = [];
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('⭐ fix-54：渲染层永远拿得到 gateway token', () => {
  it('⭐⭐⭐ ① 状态查询失败（HTTP 竞态）**不许**闩死原生 IPC ⇒ token 照拿', async () => {
    // 「sidecar 还没 bind 端口」—— gateway_status 走 HTTP ⇒ 失败。
    nativeInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_status') {
        throw new Error('[tauri/web] Failed to reach Agent服务 at http://127.0.0.1:5291');
      }
      if (cmd === 'gateway_get_token') return 'tok-native';
      return null;
    });

    // 健康探针（无鉴权）通 ⇒ 启动闸门放行。
    installFetch((url) => {
      if (url.includes('/api/health')) return jsonResponse({ status: 'ok' });
      return jsonResponse({ sessions: [] });
    });

    const { fetchWithAuth } = await import('../gatewayService');
    await fetchWithAuth('/api/sessions');

    const call = requests.find((r) => r.url.includes('/api/sessions'));
    expect(call, '必须真的发出过 /api/sessions 请求').toBeTruthy();
    expect(call!.auth).toBe('Bearer tok-native');
  });

  it('⭐⭐⭐ ② localStorage 为空（重装 / 清缓存）也必须能拿到 token', async () => {
    nativeInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_status') return RUNNING;
      if (cmd === 'gateway_get_token') return 'tok-native';
      return null;
    });

    installFetch((url) => {
      if (url.includes('/api/health')) return jsonResponse({ status: 'ok' });
      return jsonResponse({ sessions: [] });
    });

    const { getGatewayToken } = await import('../gatewayService');
    const token = await getGatewayToken();

    expect(token).toBe('tok-native');
    expect(localStorage.getItem(TOKEN_KEY)).toBe('tok-native');
  });

  it('⭐⭐ ③ 401 必须自愈：重取 token 并重试一次', async () => {
    let tokenCalls = 0;
    nativeInvoke.mockImplementation(async (cmd: string) => {
      // ⭐ 状态里**不带 token** ⇒ token 只能从 `gateway_get_token` 来
      //   （否则 status 那条路会先把 token 缓存掉，测的就不是 401 自愈了）。
      if (cmd === 'gateway_status') return { ...RUNNING, token: null };
      if (cmd === 'gateway_get_token') {
        tokenCalls += 1;
        // 第一次「还没好」（Rust 侧 sidecar 未起 ⇒ Ok(None)），第二次才拿到。
        return tokenCalls === 1 ? null : 'tok-fresh';
      }
      return null;
    });

    installFetch((url, auth, attempt) => {
      if (url.includes('/api/health')) return jsonResponse({ status: 'ok' });
      if (attempt === 1) {
        // 第一次：没有凭据 ⇒ gateway 回 401。
        return jsonResponse({ error: 'Missing Authorization header or session cookie' }, 401);
      }
      // 第二次：带上了新 token ⇒ 通。
      return jsonResponse({ ok: true });
    });

    const { fetchWithAuth } = await import('../gatewayService');
    const res = await fetchWithAuth('/api/llm/chat');

    expect(res.status).toBe(200);
    const calls = requests.filter((r) => r.url.includes('/api/llm/chat'));
    expect(calls.length).toBe(2);
    expect(calls[0].auth).toBeNull();
    expect(calls[1].auth).toBe('Bearer tok-fresh');
  });

  it('⭐⭐ ④ 闩锁置位后，原生 IPC 这条权威通道**仍然**可达', async () => {
    // 先让状态查询失败一次（真实启动竞态）。
    nativeInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_status') throw new Error('boom');
      if (cmd === 'gateway_get_token') return 'tok-native';
      return null;
    });

    installFetch((url) => {
      if (url.includes('/api/health')) return jsonResponse({ status: 'ok' });
      return jsonResponse({});
    });

    const { getGatewayStatus, getGatewayToken } = await import('../gatewayService');
    await getGatewayStatus();

    // ⭐ 关键断言：一次 HTTP 失败之后，getGatewayToken() 依然去问原生 IPC。
    const token = await getGatewayToken();
    expect(token).toBe('tok-native');
    const tokenCalls = nativeInvoke.mock.calls.filter((c) => c[0] === 'gateway_get_token');
    expect(tokenCalls.length).toBeGreaterThan(0);
  });
});
