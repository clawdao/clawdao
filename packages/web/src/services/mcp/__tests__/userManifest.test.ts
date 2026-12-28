/**
 * userManifest.test.ts —— v1.0.39 / plan 172 W1-1 守卫（渲染侧）。
 *
 * 守的是「交给 sidecar 的清单条目里**没有凭据**」+「失败会抛错（fail loud）」。
 *
 * @module services/mcp/__tests__/userManifest
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('../../tauri', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import { toUserManifestEntry, upsertUserServerToSidecar, removeUserServerFromSidecar } from '../userManifest';
import type { MCPServerConfig } from '../types';

const server: MCPServerConfig = {
  id: 'enterprise-1',
  name: 'My MCP',
  name_zh: '我的 MCP',
  description: '自建',
  category: 'enterprise',
  transportType: 'http',
  url: 'https://example.com/mcp',
  authType: 'bearer_token',
  headers: { Authorization: 'Bearer sk-SECRET' },
  requiredEnvKeys: ['TOKEN'],
  optionalEnvKeys: ['BASE'],
  oauthConfig: {
    authUrl: 'https://a',
    tokenUrl: 'https://t',
    clientId: 'c',
    clientSecret: 'sk-SECRET',
    scopes: [],
    redirectUri: 'http://localhost',
  },
  type: 'enterprise',
  enabled: true,
};

describe('plan 172 W1-1 —— 交给 sidecar 的清单条目', () => {
  it('⭐⭐ 凭据类字段一律不进清单', () => {
    const entry = toUserManifestEntry(server);
    expect(entry.headers).toBeUndefined();
    expect(entry.oauthConfig).toBeUndefined();
    expect(entry.requiredEnvKeys).toBeUndefined();
    expect(entry.optionalEnvKeys).toBeUndefined();
    expect(entry.authType).toBeUndefined();
    expect(JSON.stringify(entry)).not.toContain('sk-SECRET');
  });

  it('⭐ 清单需要的字段都在', () => {
    const entry = toUserManifestEntry(server);
    expect(entry.id).toBe('enterprise-1');
    expect(entry.url).toBe('https://example.com/mcp');
    expect(entry.transportType).toBe('http');
    expect(entry.enabled).toBe(true);
    expect(entry.name_zh).toBe('我的 MCP');
  });
});

describe('plan 172 W1-1 —— 失败语义 fail loud（2026-12-09 用户拍板 A）', () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it('⭐⭐ sidecar 不可用 ⇒ 抛错且说清「未保存」+ 原因', async () => {
    invokeMock.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:5291'));
    await expect(upsertUserServerToSidecar(server)).rejects.toThrow(/未保存/);
    await expect(upsertUserServerToSidecar(server)).rejects.toThrow(/sidecar/);
  });

  it('⭐ 成功时调用正确的命令名 + 只传 server 参数', async () => {
    invokeMock.mockResolvedValue({ ok: true });
    await upsertUserServerToSidecar(server);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [cmd, args] = invokeMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(cmd).toBe('mcp_registry_upsert_user_server');
    expect(Object.keys(args)).toEqual(['server']);
    // ⛔ 渲染侧不许传路径（路径由 sidecar 解析）。
    expect(args).not.toHaveProperty('path');
  });

  it('⭐ 删除失败也抛错（否则清单还留着 ⇒ 重启后又被拉起来）', async () => {
    invokeMock.mockRejectedValue(new Error('boom'));
    await expect(removeUserServerFromSidecar('enterprise-1')).rejects.toThrow(/未删除/);
  });
});
