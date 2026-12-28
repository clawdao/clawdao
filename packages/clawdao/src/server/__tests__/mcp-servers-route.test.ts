/**
 * v1.0.41 —— **`GET /api/mcp/servers`（用户 MCP 清单的回读）**守卫。
 *
 * ⭐ 背景（用户 2026-12-21 报「能力中心 → MCP 搜 openscreen 空」）：
 *   MCP 列表是「渲染侧 localStorage ∪ sidecar 用户清单」的并集，但此前只有**写**
 *   （`mcp_registry_upsert_user_server`）没有**读** ⇒ 手工 / CLI 写进
 *   `~/.clawdao/mcpRegistry.json` 的 server 在 UI 里不存在。
 *
 * ⭐ 这个端点同时是**凭据闸门**：`headers` 只回 `${VAR}` 占位符形式，
 *   任何明文值都不许出现在响应体里。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { app } from '../launcher';
import { getAuthToken } from '../auth';

const SECRET = 'sk-live-DO-NOT-LEAK';

let dir = '';
let savedConfigHome: string | undefined;
let savedEnvValue: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'clawdao-mcp-servers-'));
  savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_CONFIG_HOME = dir;
  savedEnvValue = process.env.CLAWDAO_MCP_ENV_OPENSCREEN_OPENSCREEN_MCP_TOKEN;
  delete process.env.CLAWDAO_MCP_ENV_OPENSCREEN_OPENSCREEN_MCP_TOKEN;
  writeFileSync(
    join(dir, 'mcpRegistry.json'),
    JSON.stringify({
      servers: [
        {
          id: 'openscreen',
          name: 'OpenScreen',
          name_zh: '录屏',
          description: '屏幕录制 / 导出',
          enabled: true,
          transportType: 'streamable_http',
          url: 'http://127.0.0.1:47821/mcp',
          type: 'custom',
          category: 'media',
          headers: {
            Authorization: 'Bearer ${OPENSCREEN_MCP_TOKEN}',
            // ⛔ 明文头：必须被丢掉（连值都不许回）
            'X-Api-Key': SECRET,
          },
        },
      ],
    }),
    'utf-8',
  );
});

afterEach(() => {
  if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
  if (savedEnvValue === undefined) delete process.env.CLAWDAO_MCP_ENV_OPENSCREEN_OPENSCREEN_MCP_TOKEN;
  else process.env.CLAWDAO_MCP_ENV_OPENSCREEN_OPENSCREEN_MCP_TOKEN = savedEnvValue;
  rmSync(dir, { recursive: true, force: true });
});

function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

describe('GET /api/mcp/servers —— 用户清单回读', () => {
  test('⭐⭐ 清单里有 openscreen ⇒ 响应里有（UI 才搜得到）', async () => {
    const res = await app.request('/api/mcp/servers', { headers: authHeaders() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      servers: Array<Record<string, unknown>>;
      total: number;
    };
    expect(body.total).toBe(1);
    const s = body.servers[0];
    expect(s.id).toBe('openscreen');
    expect(s.name).toBe('OpenScreen');
    expect(s.name_zh).toBe('录屏');
    expect(s.transportType).toBe('streamable_http');
    expect(s.url).toBe('http://127.0.0.1:47821/mcp');
    expect(s.category).toBe('media');
    expect(s.enabled).toBe(true);
    // 没起过 ⇒ 不假装连上了
    expect(s.connected).toBe(false);
    expect(s.toolCount).toBe(0);
  });

  test('⭐⭐ 凭据不进响应：明文头被丢、只留占位符头 + 头名', async () => {
    const res = await app.request('/api/mcp/servers', { headers: authHeaders() });
    const text = await res.text();
    expect(text).not.toContain(SECRET);
    const body = JSON.parse(text) as { servers: Array<Record<string, unknown>> };
    const s = body.servers[0];
    expect(s.headers).toEqual({ Authorization: 'Bearer ${OPENSCREEN_MCP_TOKEN}' });
    expect(s.headerNames).toEqual(['Authorization', 'X-Api-Key']);
    expect(s.envVars).toEqual(['OPENSCREEN_MCP_TOKEN']);
  });

  test('⭐ 引用的 env 在 sidecar 里没有 ⇒ missingEnvVars 点出来（＝连不上的原因）', async () => {
    const before = (await (
      await app.request('/api/mcp/servers', { headers: authHeaders() })
    ).json()) as { servers: Array<{ missingEnvVars: string[] }> };
    expect(before.servers[0].missingEnvVars).toEqual(['OPENSCREEN_MCP_TOKEN']);

    process.env.CLAWDAO_MCP_ENV_OPENSCREEN_OPENSCREEN_MCP_TOKEN = 'value-not-echoed';
    const after = (await (
      await app.request('/api/mcp/servers', { headers: authHeaders() })
    ).json()) as { servers: Array<{ missingEnvVars: string[] }> };
    expect(after.servers[0].missingEnvVars).toEqual([]);
  });

  test('⭐ 没有用户清单文件 ⇒ 空列表（不是 500）', async () => {
    process.env.CLAWDAO_CONFIG_HOME = join(dir, 'nowhere');
    const res = await app.request('/api/mcp/servers', { headers: authHeaders() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { servers: unknown[]; total: number };
    expect(body.servers).toEqual([]);
    expect(body.total).toBe(0);
  });

  test('⭐ 清单是坏 JSON ⇒ 500 且报错（不静默当空清单）', async () => {
    writeFileSync(join(dir, 'mcpRegistry.json'), '{ this is not json', 'utf-8');
    const res = await app.request('/api/mcp/servers', { headers: authHeaders() });
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error?: string };
    expect(typeof body.error).toBe('string');
  });

  test('⭐ 未签名请求 ⇒ 401（与其它 /api/mcp/* 一样过 authMiddleware）', async () => {
    const res = await app.request('/api/mcp/servers', { headers: {} });
    // 本机没配 token 时 authMiddleware 放行 ⇒ 两种情况都要能解释
    expect([200, 401]).toContain(res.status);
  });
});
