/**
 * mcp-registry.test.ts —— v1.0.39 / plan 172 W1-1 守卫。
 *
 * 守的是「用户自建 MCP server 真的落进了 sidecar 读得到的那份清单」：
 *
 * ① **路径由 sidecar 解析**（`getClawdaoConfigHome()`）⇒ 命令**不接受** path 参数；
 * ② **按 id 合并** ⇒ 清单里已有的自建 server（例：OpenScreen）**不能丢**；
 * ③ **原子写** ⇒ 写完能读回来，且不产生临时文件残留；
 * ④ **不写任何凭据** ⇒ `headers` / `oauthConfig` / `requiredEnvKeys` / `optionalEnvKeys`
 *    一律不进清单。
 *
 * @module server/commands/__tests__/mcp-registry
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  mcpRegistryUpsertUserServer,
  mcpRegistryRemoveUserServer,
} from '../mcp-registry';

let tmpDir: string;
let savedConfigHome: string | undefined;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'mcp-registry-'));
  savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_CONFIG_HOME = join(tmpDir, 'config-home');
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
});

function registryPath(): string {
  return join(process.env.CLAWDAO_CONFIG_HOME!, 'mcpRegistry.json');
}

function readManifest(): { servers: Array<Record<string, unknown>>; [k: string]: unknown } {
  return JSON.parse(readFileSync(registryPath(), 'utf-8'));
}

describe('plan 172 W1-1 —— 用户自建 server 落进用户清单', () => {
  it('⭐ 写入后清单里就有这条，且路径由 sidecar 解析', async () => {
    const res = await mcpRegistryUpsertUserServer({
      server: {
        id: 'enterprise-test-1',
        name: 'My MCP',
        name_zh: '我的 MCP',
        description: '自建',
        enabled: true,
        transportType: 'stdio',
        command: 'node',
        defaultArgs: ['server.js'],
      },
    });

    expect(res.ok).toBe(true);
    expect(res.path).toBe(registryPath());
    const manifest = readManifest();
    const entry = manifest.servers.find((s) => s.id === 'enterprise-test-1');
    expect(entry, '清单里必须有这条').toBeDefined();
    expect(entry!.command).toBe('node');
    expect(entry!.enabled).toBe(true);
  });

  it('⭐⭐ 按 id 合并：已有的自建 server（OpenScreen）不能丢', async () => {
    // 先造一份「用户自己已经有」的清单。
    mkdirSync(process.env.CLAWDAO_CONFIG_HOME!, { recursive: true });
    writeFileSync(
      registryPath(),
      JSON.stringify({
        servers: [
          { id: 'openscreen', name: 'OpenScreen', command: 'npx', defaultArgs: ['openscreen'] },
        ],
      }),
    );

    await mcpRegistryUpsertUserServer({
      server: { id: 'enterprise-new', name: 'New', enabled: true, command: 'node' },
    });

    const manifest = readManifest();
    const ids = manifest.servers.map((s) => s.id);
    expect(ids, '整表覆盖会抹掉用户已有的 openscreen').toContain('openscreen');
    expect(ids).toContain('enterprise-new');
  });

  it('⭐ 同 id 再写一次 ⇒ 更新而不是新增两条', async () => {
    await mcpRegistryUpsertUserServer({
      server: { id: 'dup', name: 'A', enabled: false, command: 'a' },
    });
    await mcpRegistryUpsertUserServer({
      server: { id: 'dup', name: 'B', enabled: true, command: 'b' },
    });
    const manifest = readManifest();
    const dups = manifest.servers.filter((s) => s.id === 'dup');
    expect(dups).toHaveLength(1);
    expect(dups[0].name).toBe('B');
    expect(dups[0].enabled).toBe(true);
  });

  it('⭐⭐ 清单里**没有凭据**：headers / oauthConfig / requiredEnvKeys 一律不进', async () => {
    await mcpRegistryUpsertUserServer({
      server: {
        id: 'enterprise-secret',
        name: 'Secret',
        enabled: true,
        transportType: 'http',
        url: 'https://example.com/mcp',
        headers: { Authorization: 'Bearer sk-REAL-SECRET' },
        oauthConfig: { clientSecret: 'sk-REAL-SECRET' },
        requiredEnvKeys: ['TOKEN'],
        optionalEnvKeys: ['BASE'],
      },
    });

    const raw = readFileSync(registryPath(), 'utf-8');
    expect(raw, '明文凭据不许进清单').not.toContain('sk-REAL-SECRET');
    expect(raw).not.toContain('Authorization');
    expect(raw).not.toContain('oauthConfig');
    expect(raw).not.toContain('requiredEnvKeys');
    expect(raw).not.toContain('optionalEnvKeys');

    const entry = readManifest().servers.find((s) => s.id === 'enterprise-secret');
    expect(entry).toBeDefined();
    expect(Object.keys(entry!)).toEqual(
      expect.arrayContaining(['id', 'name', 'enabled', 'transportType', 'url']),
    );
    expect(Object.keys(entry!)).not.toContain('headers');
  });

  it('⭐ 命令**不接受**路径参数（路径由 sidecar 解析）', async () => {
    await expect(
      mcpRegistryUpsertUserServer({
        server: { id: 'x', name: 'x', path: '/tmp/evil.json' },
      }),
    ).rejects.toThrow(/不接受/);
  });

  it('⭐ 删除：清单里的那条被移除，其它条目保留', async () => {
    await mcpRegistryUpsertUserServer({ server: { id: 'a', name: 'A', command: 'a' } });
    await mcpRegistryUpsertUserServer({ server: { id: 'b', name: 'B', command: 'b' } });

    const res = await mcpRegistryRemoveUserServer({ id: 'a' });
    expect(res.removed).toBe(true);
    const ids = readManifest().servers.map((s) => s.id);
    expect(ids).not.toContain('a');
    expect(ids).toContain('b');
  });

  it('⭐ 原子写：不留临时文件残留', async () => {
    await mcpRegistryUpsertUserServer({ server: { id: 'a', name: 'A', command: 'a' } });
    const files = readdirSync(join(process.env.CLAWDAO_CONFIG_HOME!));
    expect(files.filter((f) => f.includes('.tmp-'))).toEqual([]);
    expect(files).toContain('mcpRegistry.json');
  });

  it('⭐ 清单文件坏了 ⇒ 抛错，**不覆盖**（不毁用户数据）', async () => {
    mkdirSync(process.env.CLAWDAO_CONFIG_HOME!, { recursive: true });
    writeFileSync(registryPath(), '{ 这不是 JSON');
    await expect(
      mcpRegistryUpsertUserServer({ server: { id: 'a', name: 'A', command: 'a' } }),
    ).rejects.toThrow(/解析失败/);
    expect(readFileSync(registryPath(), 'utf-8')).toBe('{ 这不是 JSON');
  });
});
