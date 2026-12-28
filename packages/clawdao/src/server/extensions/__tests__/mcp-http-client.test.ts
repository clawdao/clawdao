/**
 * mcp-http-client.test.ts —— v1.0.39 / plan 172 W1-3 守卫。
 *
 * 守的是「MCP over Streamable HTTP 真的按协议跑」：
 *   initialize → notifications/initialized → tools/list → tools/call，
 *   外加 **SSE 分块** 与 **会话失效自动重建**。
 *
 * ⚠️ **不许用渲染侧的伪 REST 凑数**（plan 172 §1 E4 已证伪：
 *   `services/adapters/mcp.ts` 的 `MCPHTTPClient` 只是 `fetch /tools`，
 *   根本不是 MCP 协议）⇒ 这里用**本地假 server** 按 JSON-RPC + SSE 走一遍。
 *
 * @module server/extensions/__tests__/mcp-http-client
 */
import { describe, it, expect, afterEach } from 'vitest';
import { HttpMcpClient, parseSseFrame } from '../mcp-http-client';

const enc = new TextEncoder();

interface FakeState {
  sessionId: string;
  sessionCounter: number;
  /** 下一次请求是否让会话失效（回 404）⇒ 逼客户端重建会话。 */
  invalidateNext: boolean;
  /** 收到的请求（断言「会话 id 有没有带上」用）。 */
  requests: Array<{ method: string; sessionId: string | null; body: unknown }>;
  /** 响应是否走 SSE（默认 true；false ⇒ 走 application/json）。 */
  useSse: boolean;
  /** SSE 是否分块投递。 */
  chunked: boolean;
}

interface FakeServer {
  url: string;
  state: FakeState;
  stop: () => void;
}

/** 起一个本地假 MCP server（Streamable HTTP）。 */
function startFakeServer(opts: { useSse?: boolean; chunked?: boolean } = {}): FakeServer {
  const state: FakeState = {
    sessionId: 'sess-1',
    sessionCounter: 1,
    invalidateNext: false,
    requests: [],
    useSse: opts.useSse ?? true,
    chunked: opts.chunked ?? false,
  };

  const tools = [
    { name: 'read_doc', description: '读文档', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
    { name: 'write_doc', description: '写文档', inputSchema: { type: 'object' } },
  ];

  function jsonRpc(result: unknown, id: unknown): string {
    return JSON.stringify({ jsonrpc: '2.0', id, result });
  }

  function respond(result: unknown, id: unknown, extraHeaders: Record<string, string> = {}): Response {
    if (!state.useSse) {
      return new Response(jsonRpc(result, id), {
        headers: { 'content-type': 'application/json', ...extraHeaders },
      });
    }
    const frame = `event: message\ndata: ${jsonRpc(result, id)}\n\n`;
    if (!state.chunked) {
      return new Response(frame, {
        headers: { 'content-type': 'text/event-stream', ...extraHeaders },
      });
    }
    // ⭐ 分块投递（模拟真实网络）⇒ 客户端必须跨 chunk 拼帧。
    const stream = new ReadableStream({
      async start(controller) {
        controller.enqueue(enc.encode(frame.slice(0, 23)));
        await new Promise((r) => setTimeout(r, 5));
        controller.enqueue(enc.encode(frame.slice(23)));
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { 'content-type': 'text/event-stream', ...extraHeaders },
    });
  }

  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { method?: string; id?: number };
      const sessionId = req.headers.get('mcp-session-id');
      state.requests.push({ method: body.method ?? '?', sessionId, body });

      // 会话检查（initialize 除外）。
      if (body.method !== 'initialize' && sessionId !== state.sessionId) {
        return new Response('session expired', { status: 404 });
      }
      if (state.invalidateNext && body.method !== 'initialize') {
        state.invalidateNext = false;
        state.sessionCounter += 1;
        state.sessionId = `sess-${state.sessionCounter}`;
        return new Response('session expired', { status: 404 });
      }

      switch (body.method) {
        case 'initialize':
          return respond(
            {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'fake-mcp', version: '1.0.0' },
            },
            body.id,
            { 'mcp-session-id': state.sessionId },
          );
        case 'notifications/initialized':
          return new Response(null, { status: 202 });
        case 'tools/list':
          return respond({ tools }, body.id);
        case 'tools/call':
          return respond({ content: [{ type: 'text', text: '调用成功' }], isError: false }, body.id);
        default:
          return new Response(`unknown method ${body.method}`, { status: 400 });
      }
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}/mcp`,
    state,
    stop: () => server.stop(true),
  };
}

const servers: FakeServer[] = [];
afterEach(() => {
  while (servers.length) servers.pop()!.stop();
});

describe('MCP over Streamable HTTP（plan 172 W1-3）', () => {
  it('⭐ 端到端：initialize → tools/list → tools/call', async () => {
    const fake = startFakeServer();
    servers.push(fake);

    const client = new HttpMcpClient({ serverId: 'fake', url: fake.url });
    const init = await client.spawnAndInit();
    expect(init.ok, `握手失败：${init.ok ? '' : init.error}`).toBe(true);
    expect(client.isAlive()).toBe(true);
    expect(client.getSessionId()).toBe('sess-1');

    const list = await client.request('tools/list', {});
    expect(list.ok).toBe(true);
    const tools = (list.ok ? (list.result as { tools: Array<{ name: string }> }).tools : []);
    expect(tools.map((t) => t.name)).toEqual(['read_doc', 'write_doc']);

    const call = await client.request('tools/call', { name: 'read_doc', arguments: { id: 1 } });
    expect(call.ok).toBe(true);
    expect(JSON.stringify(call.ok ? call.result : '')).toContain('调用成功');
  });

  it('⭐ 握手之后的每个请求都带上会话 id', async () => {
    const fake = startFakeServer();
    servers.push(fake);
    const client = new HttpMcpClient({ serverId: 'fake', url: fake.url });
    await client.spawnAndInit();
    await client.request('tools/list', {});

    const listReq = fake.state.requests.find((r) => r.method === 'tools/list');
    expect(listReq?.sessionId, 'tools/list 必须带 mcp-session-id').toBe('sess-1');
  });

  it('⭐ SSE 分块投递也能正确拼帧', async () => {
    const fake = startFakeServer({ chunked: true });
    servers.push(fake);
    const client = new HttpMcpClient({ serverId: 'fake', url: fake.url });
    const init = await client.spawnAndInit();
    expect(init.ok).toBe(true);

    const list = await client.request('tools/list', {});
    expect(list.ok).toBe(true);
    expect(
      (list.ok ? (list.result as { tools: unknown[] }).tools : []).length,
    ).toBe(2);
  });

  it('⭐ 会话失效（404）⇒ 自动重建会话并重试一次', async () => {
    const fake = startFakeServer();
    servers.push(fake);
    const client = new HttpMcpClient({ serverId: 'fake', url: fake.url });
    await client.spawnAndInit();

    // 让下一次请求会话失效。
    fake.state.invalidateNext = true;

    const list = await client.request('tools/list', {});
    expect(list.ok, `会话失效后应自动重建并重试：${list.ok ? '' : list.error}`).toBe(true);
    expect(client.getSessionId(), '应当拿到新的会话 id').toBe('sess-2');
    // 重建 ⇒ 至少发生两次 initialize（第一次 + 重建那次）。
    const inits = fake.state.requests.filter((r) => r.method === 'initialize');
    expect(inits.length).toBeGreaterThanOrEqual(2);
  });

  it('⭐ 失败时给**错误原文**（不是静默）', async () => {
    const client = new HttpMcpClient({
      serverId: 'dead',
      url: 'http://127.0.0.1:1/mcp',
      timeoutMs: 2000,
    });
    const init = await client.spawnAndInit();
    expect(init.ok).toBe(false);
    if (!init.ok) {
      expect(init.error.length).toBeGreaterThan(0);
    }
    expect(client.isAlive()).toBe(false);
  });

  it('application/json 形态（非 SSE）也能用', async () => {
    const fake = startFakeServer({ useSse: false });
    servers.push(fake);
    const client = new HttpMcpClient({ serverId: 'fake', url: fake.url });
    const init = await client.spawnAndInit();
    expect(init.ok).toBe(true);
    const list = await client.request('tools/list', {});
    expect(list.ok).toBe(true);
  });

  it('parseSseFrame：注释帧与心跳被忽略，data 帧被解析', () => {
    expect(parseSseFrame(': keep-alive')).toBeNull();
    expect(parseSseFrame('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}')).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { ok: true },
    });
  });
});
