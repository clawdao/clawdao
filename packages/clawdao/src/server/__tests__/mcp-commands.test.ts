/**
 * plan 076 W3 —— **MCP 族**（mcp_*）的守卫。
 *
 * ⭐ 这里**不 mock**：测试会真的起一个 stdio MCP 服务器子进程（临时脚本）
 *   ⇒ 端到端验证「spawn → initialize → tools/list → tools/call → kill」整条链。
 *
 * ⚠️ 需要 bun（测试跑在 bun 下 ⇒ 子进程也用 bun 跑同一个脚本）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  mcpStartServer,
  mcpStopServer,
  mcpListServers,
  mcpIsRunning,
  mcpInitializeServer,
  mcpListTools,
  mcpCallTool,
  mcpSubstituteEnv,
  __resetMcpServersForTests,
} from '../commands/mcp';
import {
  getMcpClient,
  killMcpServer,
  setMcpClient,
} from '../extensions/mcp-client-registry';
import { stripComments } from './helpers/strip-comments';

/** ⭐ 一个最小 MCP stdio 服务器（换行分隔的 JSON-RPC）。 */
const SERVER_SCRIPT = `
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk.toString();
  let idx;
  while ((idx = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'test-mcp', version: '9.9.9' },
      }});
    } else if (msg.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: msg.id, result: { tools: [
        { name: 'echo', description: '回声', inputSchema: { type: 'object' } },
      ]}});
    } else if (msg.method === 'tools/call') {
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'pong:' + (msg.params?.arguments?.value ?? '') }] } });
    } else if (msg.id !== undefined) {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
    }
  }
});
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
`;

let dir = '';
let script = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'clawdao-mcp-'));
  script = join(dir, 'server.mjs');
  writeFileSync(script, SERVER_SCRIPT, 'utf-8');
  __resetMcpServersForTests();
});

afterEach(() => {
  __resetMcpServersForTests();
  rmSync(dir, { recursive: true, force: true });
});

describe('MCP 族 —— 真的 stdio 子进程', () => {
  test('⭐ start → is_running → list_servers → initialize → tools/list → tools/call → stop', async () => {
    const id = 'srv-1';
    await mcpStartServer({ id, command: process.execPath, args: [script], env: {} });

    expect(mcpIsRunning({ id })).toBe(true);
    expect(mcpListServers()).toContain(id);

    // initialize 结果（snake_case 形状）
    const init = mcpInitializeServer({ id });
    expect(init.protocol_version).toBe('2024-11-05');
    expect(init.server_info.name).toBe('test-mcp');
    expect(init.server_info.version).toBe('9.9.9');
    expect(init.capabilities.tools).toEqual({ listChanged: true });

    // tools/list（inputSchema 用**驼峰**）
    const tools = await mcpListTools({ id });
    expect(tools.length).toBe(1);
    expect(tools[0].name).toBe('echo');
    expect(tools[0].inputSchema).toEqual({ type: 'object' });

    // tools/call（返回**原始 JSON 值**）
    const out = (await mcpCallTool({ id, toolName: 'echo', arguments: { value: 'hi' } })) as any;
    expect(out.content[0].text).toBe('pong:hi');

    // stop
    mcpStopServer({ id });
    expect(mcpListServers()).not.toContain(id);
    expect(mcpIsRunning({ id })).toBe(false);
  }, 15000);

  test('⭐ 对不存在的服务器 ⇒ 报错', () => {
    expect(mcpIsRunning({ id: 'nope' })).toBe(false);
    expect(() => mcpStopServer({ id: 'nope' })).toThrow(/not found/);
    expect(() => mcpInitializeServer({ id: 'nope' })).toThrow(/not found/);
  });

  test('start 一个跑不起来的命令 ⇒ 报错（不留下半死的记录）', async () => {
    await expect(
      mcpStartServer({ id: 'bad', command: '/definitely/not/here', args: [], env: {} }),
    ).rejects.toThrow();
    expect(mcpListServers()).not.toContain('bad');
  });
});

describe('mcp_substitute_env', () => {
  test('⭐ 同时替换 ${KEY} 与 $KEY', () => {
    expect(mcpSubstituteEnv({ text: 'a=${X} b=$X', env: { X: 'v' } })).toBe('a=v b=v');
  });

  test('没命中的占位符原样保留', () => {
    expect(mcpSubstituteEnv({ text: '${NOPE}', env: { X: 'v' } })).toBe('${NOPE}');
  });
});

/* ───────────── plan 167 W2-4 / M8：常驻子进程表只有一份 ───────────── */

describe('W2-4 —— 双 client map 已收敛', () => {
  test('⭐ 源码守卫：commands/mcp.ts 不许再有自己的 Map（剥注释后扫）', () => {
    const src = stripComments(
      readFileSync(join(import.meta.dir, '..', 'commands', 'mcp.ts'), 'utf8'),
    );
    expect(src).not.toMatch(/new Map<string,\s*StdioMcpClient>/);
    // 必须真的用共享注册表，而不是「删了 Map 却各自 new」
    expect(src).toContain("from '../extensions/mcp-client-registry'");
    expect(src).toContain('setMcpClient(');
    expect(src).toContain('getMcpClient<StdioMcpClient>(');
  });

  test('⭐ 跨模块单一真值：命令起的 server 能被桥接侧 killMcpServer 杀掉', async () => {
    const id = 'shared-1';
    await mcpStartServer({ id, command: process.execPath, args: [script], env: {} });
    expect(mcpListServers()).toContain(id);

    // 桥接侧的 kill 走的是同一张表 ⇒ 真的杀得掉（收敛前它只看自己的表 ⇒ 返回 false）
    expect(killMcpServer(id)).toBe(true);
    expect(mcpListServers()).not.toContain(id);
    expect(mcpIsRunning({ id })).toBe(false);
  }, 15000);

  test('⭐ 反向：桥接侧登记的 client 也出现在 mcp_list_servers 里', () => {
    const fake = { kill: () => {}, isAlive: () => true };
    setMcpClient('bridge-only', fake);
    expect(mcpListServers()).toContain('bridge-only');
    expect(mcpIsRunning({ id: 'bridge-only' })).toBe(true);
  });

  test('⭐ 重复 start 一个**活着**的 id ⇒ 报错，且不留下第二个进程', async () => {
    const id = 'dup-1';
    await mcpStartServer({ id, command: process.execPath, args: [script], env: {} });
    const before = getMcpClient<{ kill(): void; isAlive(): boolean }>(id);
    expect(before).toBeDefined();

    await expect(
      mcpStartServer({ id, command: process.execPath, args: [script], env: {} }),
    ).rejects.toThrow(/already running/);

    // ⭐ 表里还是**原来那个** client（没有被第二个覆盖 ⇒ 老进程没泄漏）
    expect(getMcpClient(id)).toBe(before as never);
  }, 15000);

  test('⭐ 已死的 id 允许重启（僵尸记录先摘掉）', async () => {
    const id = 'dead-1';
    setMcpClient(id, { kill: () => {}, isAlive: () => false });
    await mcpStartServer({ id, command: process.execPath, args: [script], env: {} });
    expect(mcpIsRunning({ id })).toBe(true);
  }, 15000);
});
