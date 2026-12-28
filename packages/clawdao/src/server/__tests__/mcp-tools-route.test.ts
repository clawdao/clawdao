/**
 * plan 076 W4 —— **`/api/mcp/tools` 从占位改成真实实现**的守卫。
 *
 * ⭐ 旧实现恒返回 `{ tools: [], total: 0, note: '… will be populated in Sub-Plan F-2' }`
 * ⇒ 浏览器形态下「MCP 工具列表」永远是空的。
 * ⭐ 但**能力早就有了**（`commands/mcp.ts` 的 stdio MCP 客户端）⇒ 只是没接上。
 *
 * ⭐ 这里**不 mock**：真的起一个 stdio MCP 服务器子进程 ⇒ 端到端验证
 * 「起服务 → 列工具 → HTTP 路由返回真实工具」。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { app } from '../launcher';
import { getAuthToken } from '../auth';
import {
  mcpStartServer,
  mcpStopServer,
  __resetMcpServersForTests,
} from '../commands/mcp';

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
        serverInfo: { name: 'route-test-mcp', version: '1.0.0' },
      }});
    } else if (msg.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: msg.id, result: { tools: [
        { name: 'route_echo', description: '路由测试用回声工具', inputSchema: { type: 'object' } },
      ]}});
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
  dir = mkdtempSync(join(tmpdir(), 'clawdao-mcp-route-'));
  script = join(dir, 'server.mjs');
  writeFileSync(script, SERVER_SCRIPT, 'utf-8');
  __resetMcpServersForTests();
});

afterEach(() => {
  __resetMcpServersForTests();
  rmSync(dir, { recursive: true, force: true });
});

/** ⭐ 本机可能**配了** token（`~/.clawdao/agent-server.token`）⇒ 必须带上。 */
function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

describe('/api/mcp/tools —— 真实实现', () => {
  test('⭐ 没有 MCP 服务器时 ⇒ 空数组，但**不再有占位 note**', async () => {
    const res = await app.request('/api/mcp/tools', { headers: authHeaders() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tools: unknown[]; total: number; note?: string };
    expect(Array.isArray(body.tools)).toBe(true);
    expect(body.total).toBe(body.tools.length);
    // ⭐ 占位说明必须消失（否则还是在骗人）
    expect(body.note).toBeUndefined();
  });

  test('⭐⭐ 起了 MCP 服务器 ⇒ 路由**真的**返回它的工具', async () => {
    await mcpStartServer({
      id: 'route-srv',
      command: process.execPath,
      args: [script],
      env: {},
    });
    try {
      const res = await app.request('/api/mcp/tools', { headers: authHeaders() });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        tools: Array<{ name: string; description: string; serverId: string }>;
        total: number;
      };
      expect(body.total).toBeGreaterThan(0);
      expect(body.tools.some((t) => t.name === 'route_echo')).toBe(true);
      // ⭐ 工具带上来源服务器（前端按 serverId 分组）
      const tool = body.tools.find((t) => t.name === 'route_echo');
      expect(tool?.serverId).toBe('route-srv');
    } finally {
      mcpStopServer({ id: 'route-srv' });
    }
  }, 20000);
});
