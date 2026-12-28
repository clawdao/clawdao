/**
 * `test-utils/accountProxy.ts` —— 测试里**模拟账号服务代理**的公共件
 * （v1.0.34 / plan 119）。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────────────────
 *
 * 打账号服务（limschain.com）的请求**不再**从渲染进程直发（那会被 CORS 预检
 * 拦掉，见 `services/http/accountFetch.ts`）⇒ 它们现在**一律**走 sidecar 的
 * `proxy_http_request` ⇒ 于是测试要模拟的对象从「`fetch` 回了什么」变成
 * 「**代理回了什么**」。
 *
 * ⭐ 而这个形状（`{ status, body }`）是**契约**（sidecar `commands/proxy.ts`
 *   的 `ProxyHttpResponse`）⇒ 测试替身必须与它**逐字一致**
 *   ⇒ 归一到**一个**公共件 ⇒ 每个测试文件不再各写一份。
 *
 * @module test-utils/accountProxy
 */
import { vi } from 'vitest';

/** sidecar 代理的回执形状（`ProxyHttpResponse`）。 */
export interface ProxyReply {
  status: number;
  body: string;
}

/** 一次被代理出去的请求（`proxy_http_request` 的 `req` 载荷）。 */
export interface ProxiedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  bodyJson?: unknown;
}

/** 把「服务端响应」翻译成代理回执（body 为对象时自动 JSON 化）。 */
export function proxyReply(status: number, body: unknown): ProxyReply {
  return {
    status,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  };
}

/** `invoke` 替身的最小形状（只用到 vitest spy 的两个方法）。 */
type InvokeMock = {
  mockImplementation: (fn: (cmd: string, args?: Record<string, unknown>) => unknown) => void;
  mock: { calls: unknown[][] };
};

/**
 * 让 `invoke('proxy_http_request', …)` 返回指定的账号服务响应。
 *
 * ⭐ 其它命令一律回 `null`（测试不关心它们）⇒ 断言「只打了代理」时不会误伤。
 */
export function stubAccountService(invokeMock: InvokeMock, reply: ProxyReply): void {
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd !== 'proxy_http_request') return null;
    return { status: reply.status, body: reply.body };
  });
}

/**
 * 让代理**抛错**（模拟 sidecar 打不通账号服务：DNS 失败 / 连接被拒 / 超时）。
 *
 * ⭐ 这是「传输层失败」的形状 —— `accountFetch` 把它翻译成
 *   「无法连接到账号服务（…）」⇒ 界面必须显示**原因**，不是「没有数据」。
 */
export function stubAccountServiceFailure(invokeMock: InvokeMock, message: string): void {
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd !== 'proxy_http_request') return null;
    throw new Error(message);
  });
}

/** 取出所有被代理出去的请求（按调用顺序）。 */
export function proxiedRequests(invokeMock: InvokeMock): ProxiedRequest[] {
  const out: ProxiedRequest[] = [];
  for (const call of invokeMock.mock.calls) {
    const [cmd, args] = call as [string, { req?: ProxiedRequest } | undefined];
    if (cmd !== 'proxy_http_request' || !args?.req) continue;
    out.push({
      url: args.req.url,
      method: args.req.method,
      headers: args.req.headers ?? {},
      bodyJson: args.req.bodyJson,
    });
  }
  return out;
}

/**
 * 让代理替身**复用**测试里已有的 `fetch` 假身。
 *
 * ⭐ 为什么有这条：仓里许多既有测试的假身是
 *   `{ ok, status, json: async () => … }`（**不是**真 `Response`）⇒
 *   迁移到「代理」这条路上时，**测试正文几乎不用改** ——
 *   只需把「代理回执」翻译成「fetch 假身的形状」，再把假身的结果翻译回来。
 *
 * ⭐ 它同时**保住了原有断言的效力**：
 *   旧断言「客户端打了 `<url>` 且带 `Authorization`」现在变成
 *   「代理被要求打 `<url>` 且带 `Authorization`」⇒ 断言的**对象**变了
 *   （从渲染进程变成了 sidecar），但**要验的东西没变**。
 *
 * @param invokeMock `invoke` 替身（`vi.mocked(invoke)`）
 */
export function stubAccountServiceViaFetch(invokeMock: InvokeMock): void {
  invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd !== 'proxy_http_request') return null;
    const req = (args?.req ?? {}) as {
      url?: string;
      method?: string;
      headers?: Record<string, string>;
      bodyJson?: unknown;
    };
    const res = (await globalThis.fetch(req.url as string, {
      method: req.method ?? 'GET',
      headers: req.headers ?? {},
      body: req.bodyJson === undefined ? undefined : JSON.stringify(req.bodyJson),
    })) as {
      ok?: boolean;
      status?: number;
      json?: () => Promise<unknown>;
      text?: () => Promise<string>;
    } | null;
    if (!res) throw new Error('fetch 假身没有回执');
    let body = '';
    if (typeof res.json === 'function') {
      let parsed: unknown;
      try {
        parsed = await res.json();
      } catch {
        // ⭐ body 读不出来 ⇒ 代理侧只能拿到**原始文本**（读不出来就是空）
        //   ⇒ 客户端拿到的就是「状态码 + 读不出来的 body」⇒
        //   归因必须落到「不知道 ⇒ no-api-key」，不许编造具体原因。
        parsed = undefined;
      }
      body = parsed === undefined ? '' : JSON.stringify(parsed);
    } else if (typeof res.text === 'function') {
      body = await res.text();
    }
    // ⚠️ 有些既有假身只写 `{ ok: true, json }` 而**不写 status** ⇒
    //   这里按 `ok` 补一个默认状态码（`ok` 为真 ⇒ 200）。
    const status =
      typeof res.status === 'number'
        ? res.status
        : res.ok === false
          ? 500
          : 200;
    return { status, body };
  });
}

/** 造一个可传给 `vi.mocked(...)` 的 `invoke` 替身（省掉每个文件各写一遍）。 */
export function createInvokeMock(): ReturnType<typeof vi.fn> {
  return vi.fn();
}
