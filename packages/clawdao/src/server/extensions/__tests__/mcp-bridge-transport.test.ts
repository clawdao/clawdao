/**
 * mcp-bridge-transport.test.ts —— v1.0.39 / plan 172 W1-3 / W2-1 / W2-2 守卫。
 *
 * 守三件事：
 *
 * ① **按传输分派**：HTTP / streamable_http 的条目**真的会被启动**（旧实现只看
 *    `transportType !== 'stdio'` 就 `continue` ⇒ 腾讯文档 / 企业微信文档永远起不来，
 *    而且界面零提示）。判据：本地假 server 收到握手 + `tools/list`。
 * ② **`annotations.readOnlyHint` 进工具元数据**：声明了 `true` ⇒ 只读；
 *    **没声明 ⇒ 按可写**（fail-closed，167 D2=A）。
 * ③ **超时 + abort 透传**：`execute` 真的用 `signal`，超时后如实报错并给两条出路。
 *
 * @module server/extensions/__tests__/mcp-bridge-transport
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import clawdaoMcpBridgeExtension, { getMcpReady } from '../clawdao-mcp-bridge';
import { getMcpToolAccess, listMcpToolAccess } from '../mcp-tool-access';
import { describeMcpTimeout, resolveMcpTimeoutMs, DEFAULT_MCP_TOOL_TIMEOUT_MS } from '../mcp-call-timeout';

const enc = new TextEncoder();

interface FakeState {
  requests: string[];
  /** tools/call 是否故意不回复（模拟卡死）。 */
  hangOnCall: boolean;
}

interface FakeServer {
  url: string;
  state: FakeState;
  stop: () => void;
}

/** 本地假 MCP server（Streamable HTTP）。 */
function startFakeServer(): FakeServer {
  const state: FakeState = { requests: [], hangOnCall: false };

  function respond(result: unknown, id: unknown): Response {
    const frame = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\n\n`;
    return new Response(frame, { headers: { 'content-type': 'text/event-stream' } });
  }

  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { method?: string; id?: number };
      state.requests.push(body.method ?? '?');
      switch (body.method) {
        case 'initialize':
          return respond(
            {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'fake', version: '1' },
            },
            body.id,
          );
        case 'notifications/initialized':
          return new Response(null, { status: 202 });
        case 'tools/list':
          return respond(
            {
              tools: [
                { name: 'read_doc', description: '读', annotations: { readOnlyHint: true } },
                { name: 'write_doc', description: '写' },
              ],
            },
            body.id,
          );
        case 'tools/call':
          if (state.hangOnCall) {
            // ⭐ 故意不回复（卡死）⇒ 客户端只能靠超时兜底。
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(enc.encode(': waiting...\n\n'));
                },
              }),
              { headers: { 'content-type': 'text/event-stream' } },
            );
          }
          return respond({ content: [{ type: 'text', text: 'ok' }], isError: false }, body.id);
        default:
          return new Response('unknown', { status: 400 });
      }
    },
  });

  return { url: `http://127.0.0.1:${server.port}/mcp`, state, stop: () => server.stop(true) };
}

const servers: FakeServer[] = [];
afterEach(() => {
  while (servers.length) servers.pop()!.stop();
});

let tmpDir: string;
let savedRegistry: string | undefined;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'mcp-bridge-'));
  savedRegistry = process.env.CLAWDAO_MCP_REGISTRY;
  for (const entry of listMcpToolAccess().keys()) listMcpToolAccess().delete(entry);
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  if (savedRegistry === undefined) delete process.env.CLAWDAO_MCP_REGISTRY;
  else process.env.CLAWDAO_MCP_REGISTRY = savedRegistry;
});

/** 造一个只认 stdio 的假 pi（记录注册的工具 + 事件处理器）。 */
function makeFakePi() {
  const tools: Array<{ name: string; execute: Function }> = [];
  const handlers: Record<string, () => unknown> = {};
  const pi = {
    registerTool: (t: { name: string; execute: Function }) => {
      tools.push(t);
    },
    on: (evt: string, cb: () => unknown) => {
      handlers[evt] = cb;
    },
  };
  return { pi: pi as never, tools, handlers };
}

/** 写一份清单文件并让桥接只读它。 */
function useRegistry(servers_: unknown[]): void {
  const p = join(tmpDir, 'registry.json');
  writeFileSync(p, JSON.stringify({ servers: servers_ }));
  process.env.CLAWDAO_MCP_REGISTRY = p;
}

describe('plan 172 W1-3 —— 传输分派（非 stdio 条目真的被启动）', () => {
  it('⭐⭐ streamable_http 条目：握手 + tools/list 都发生了，工具也注册了', async () => {
    const fake = startFakeServer();
    servers.push(fake);

    useRegistry([
      {
        id: 'fake-http',
        name: 'Fake HTTP',
        transportType: 'streamable_http',
        url: fake.url,
        enabled: true,
      },
    ]);

    const { pi, tools, handlers } = makeFakePi();
    clawdaoMcpBridgeExtension(pi);
    handlers['session_start']?.();
    await getMcpReady();

    expect(fake.state.requests, 'HTTP server 必须收到 initialize').toContain('initialize');
    expect(fake.state.requests, 'HTTP server 必须收到 tools/list').toContain('tools/list');
    expect(tools.map((t) => t.name)).toContain('mcp__fake_http__read_doc');
    expect(tools.map((t) => t.name)).toContain('mcp__fake_http__write_doc');
  });

  it('⭐ 传输方式判定：stdio / http / streamable_http / 未实现的 sse', async () => {
    const { __test__ } = await import('../clawdao-mcp-bridge');
    const { transportOf } = __test__;
    expect(transportOf({ id: 'a', name: 'a', transportType: 'stdio' })).toBe('stdio');
    expect(transportOf({ id: 'a', name: 'a', transportType: 'http' })).toBe('http');
    expect(transportOf({ id: 'a', name: 'a', transportType: 'streamable_http' })).toBe('http');
    // 没声明 ⇒ 按「有 command ⇒ stdio；有 url ⇒ http」推断。
    expect(transportOf({ id: 'a', name: 'a', command: 'echo' })).toBe('stdio');
    expect(transportOf({ id: 'a', name: 'a', url: 'http://x/mcp' })).toBe('http');
    // 旧版 sse 传输**未实现** ⇒ null（上层会如实报错，不静默跳过）。
    expect(transportOf({ id: 'a', name: 'a', transportType: 'sse' })).toBeNull();
  });
});

describe('plan 172 W2-1 —— readOnlyHint 进工具元数据（fail-closed）', () => {
  it('⭐ 声明了 readOnlyHint=true ⇒ 只读；没声明 ⇒ 按可写', async () => {
    const fake = startFakeServer();
    servers.push(fake);

    useRegistry([
      {
        id: 'fake-http',
        name: 'Fake HTTP',
        transportType: 'streamable_http',
        url: fake.url,
        enabled: true,
      },
    ]);

    const { pi, handlers } = makeFakePi();
    clawdaoMcpBridgeExtension(pi);
    handlers['session_start']?.();
    await getMcpReady();

    const readOnly = getMcpToolAccess('mcp__fake_http__read_doc');
    expect(readOnly, 'read_doc 必须登记权限标注').toBeDefined();
    expect(readOnly!.readOnly).toBe(true);
    expect(readOnly!.basis).toContain('readOnlyHint');

    const writable = getMcpToolAccess('mcp__fake_http__write_doc');
    expect(writable, 'write_doc 必须登记权限标注').toBeDefined();
    // ⭐ 无标注 ⇒ 按**可写**（fail-closed，167 D2=A）。
    expect(writable!.readOnly).toBe(false);
  });
});

describe('plan 172 W2-2 —— 超时 + abort', () => {
  it('⭐ 默认超时 30s，server 级可覆盖', () => {
    expect(DEFAULT_MCP_TOOL_TIMEOUT_MS).toBe(30_000);
    expect(resolveMcpTimeoutMs({})).toBe(30_000);
    expect(resolveMcpTimeoutMs({ timeoutMs: 120_000 })).toBe(120_000);
    // 非法值 ⇒ 回落默认（不许 NaN 变成「立刻超时」）。
    expect(resolveMcpTimeoutMs({ timeoutMs: 'abc' })).toBe(30_000);
    expect(resolveMcpTimeoutMs({ timeoutMs: -1 })).toBe(30_000);
  });

  it('⭐ 超时文案能区分「server 卡死」与「工具本身慢」，并给两条出路', () => {
    const slow = describeMcpTimeout({
      serverId: 'x',
      toolName: 't',
      timeoutMs: 30_000,
      clientAlive: true,
    });
    expect(slow).toContain('工具本身');
    expect(slow).toContain('调大');
    expect(slow).toContain('换');

    const stuck = describeMcpTimeout({
      serverId: 'x',
      toolName: 't',
      timeoutMs: 30_000,
      clientAlive: false,
    });
    expect(stuck).toContain('server 卡死');
    expect(stuck).toContain('调大');
    expect(stuck).toContain('换');
  });

  it('⭐⭐ 卡死的 server ⇒ execute 如实超时（不拖死整轮），server 级超时生效', async () => {
    const fake = startFakeServer();
    servers.push(fake);
    fake.state.hangOnCall = true;

    useRegistry([
      {
        id: 'fake-http',
        name: 'Fake HTTP',
        transportType: 'streamable_http',
        url: fake.url,
        enabled: true,
        timeoutMs: 300,
      },
    ]);

    const { pi, tools, handlers } = makeFakePi();
    clawdaoMcpBridgeExtension(pi);
    handlers['session_start']?.();
    await getMcpReady();

    const tool = tools.find((t) => t.name === 'mcp__fake_http__read_doc');
    expect(tool, 'read_doc 必须注册').toBeDefined();

    const result = (await tool!.execute('call-1', { id: 1 }, undefined)) as {
      content: Array<{ text: string }>;
      details: { kind?: string };
    };
    expect(result.details.kind, '应当是超时而不是别的').toBe('timeout');
    expect(result.content[0].text).toContain('秒内没有返回');
    expect(result.content[0].text).toContain('调大');
  });

  it('⭐ 调用方取消（signal）⇒ 立刻返回「已取消」，不傻等', async () => {
    const fake = startFakeServer();
    servers.push(fake);
    fake.state.hangOnCall = true;

    useRegistry([
      {
        id: 'fake-http',
        name: 'Fake HTTP',
        transportType: 'streamable_http',
        url: fake.url,
        enabled: true,
        timeoutMs: 10_000,
      },
    ]);

    const { pi, tools, handlers } = makeFakePi();
    clawdaoMcpBridgeExtension(pi);
    handlers['session_start']?.();
    await getMcpReady();

    const tool = tools.find((t) => t.name === 'mcp__fake_http__read_doc');
    const controller = new AbortController();
    controller.abort();
    const result = (await tool!.execute('call-2', { id: 1 }, controller.signal)) as {
      content: Array<{ text: string }>;
      details: { kind?: string };
    };
    expect(result.details.kind).toBe('aborted');
    expect(result.content[0].text).toContain('取消');
  });
});
