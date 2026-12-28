/**
 * v0.1.41 —— `clawdao mcp add|list|remove`（codex 风格的 MCP 安装命令）守卫。
 *
 * ⭐ 为什么要有这条命令（用户 2026-12-21 诉求）：
 *   手工装一个 HTTP MCP 要同时写**两个文件**（`mcpRegistry.json` 的条目 +
 *   `services/agent-server.env` 里的 `CLAWDAO_MCP_ENV_<ID>_<KEY>`）。漏掉后者
 *   ⇒ 头里的 `${VAR}` 替换成空 ⇒ 服务器 401。
 *
 * ⭐ 同时守两条铁律：
 *   ① 明文凭据**不许**进 manifest（`headers` 只许 `${VAR}` 占位符）；
 *   ② 值只进 0600 的 env 文件，且**不回显**到 stdout。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { main } from '../index';

const realLog = console.log;
const realError = console.error;
let out: string[] = [];
let err: string[] = [];

let configHome = '';
let savedConfigHome: string | undefined;
let savedGatewayUrl: string | undefined;

beforeEach(() => {
  out = [];
  err = [];
  console.log = (...args: unknown[]) => {
    out.push(args.map(String).join(' '));
  };
  console.error = (...args: unknown[]) => {
    err.push(args.map(String).join(' '));
  };
  configHome = mkdtempSync(join(tmpdir(), 'clawdao-mcp-cli-'));
  savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_CONFIG_HOME = configHome;
  // ⛔ 把 gateway 指向一个不存在的端口：测试**绝不能**去 POST 真的 sidecar。
  savedGatewayUrl = process.env.CLAWDAO_GATEWAY_URL;
  process.env.CLAWDAO_GATEWAY_URL = 'http://127.0.0.1:1';
});

afterEach(() => {
  console.log = realLog;
  console.error = realError;
  if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
  if (savedGatewayUrl === undefined) delete process.env.CLAWDAO_GATEWAY_URL;
  else process.env.CLAWDAO_GATEWAY_URL = savedGatewayUrl;
  rmSync(configHome, { recursive: true, force: true });
});

const run = (...args: string[]) => main(['node', 'clawdao', ...args]);
const manifestPath = () => join(configHome, 'mcpRegistry.json');
const envPath = () => join(configHome, 'services', 'agent-server.env');
const manifest = () => JSON.parse(readFileSync(manifestPath(), 'utf-8'));
const text = () => [...out, ...err].join('\n');

describe('clawdao mcp add', () => {
  test('⭐⭐ HTTP + bearer token（走 env 占位符）⇒ 清单 + env 文件两个都写对', async () => {
    const code = await run(
      'mcp',
      'add',
      'openscreen',
      '--url',
      'http://127.0.0.1:47821/mcp',
      '--bearer-token-env-var',
      'OPENSCREEN_MCP_TOKEN',
      '--env',
      'OPENSCREEN_MCP_TOKEN=s3cret-value',
      '--category',
      'media',
    );
    expect(code).toBe(0);

    // ① 清单：头是占位符，明文值不出现
    const entry = manifest().servers.find((s: { id: string }) => s.id === 'openscreen');
    expect(entry).toBeTruthy();
    expect(entry.transportType).toBe('streamable_http');
    expect(entry.url).toBe('http://127.0.0.1:47821/mcp');
    expect(entry.headers).toEqual({ Authorization: 'Bearer ${OPENSCREEN_MCP_TOKEN}' });
    expect(entry.enabled).toBe(true);
    expect(entry.category).toBe('media');
    expect(readFileSync(manifestPath(), 'utf-8')).not.toContain('s3cret-value');

    // ② env 文件：CLAWDAO_MCP_ENV_<ID>_<KEY> 前缀 + 0600
    const envText = readFileSync(envPath(), 'utf-8');
    expect(envText).toContain('CLAWDAO_MCP_ENV_OPENSCREEN_OPENSCREEN_MCP_TOKEN=s3cret-value');
    expect(envText).toContain('CLAWDAO_MCP_ENABLED_OPENSCREEN=1');
    expect(statSync(envPath()).mode & 0o777).toBe(0o600);

    // ③ 值不回显到 stdout / stderr
    expect(text()).not.toContain('s3cret-value');
    expect(text()).toContain('openscreen');
  });

  test('⭐⭐ 明文 token 进 --header ⇒ 拒收（exit 64）且**不写任何文件**', async () => {
    const code = await run(
      'mcp',
      'add',
      'broken',
      '--url',
      'http://127.0.0.1:9999/mcp',
      '--header',
      'Authorization: Bearer sk-live-abc123',
    );
    expect(code).toBe(64);
    expect(text()).toContain('占位符');
    expect(existsSync(manifestPath())).toBe(false);
    expect(existsSync(envPath())).toBe(false);
  });

  test('⭐ stdio：--command + --args', async () => {
    const code = await run(
      'mcp',
      'add',
      'limschain',
      '--command',
      'node',
      '--args',
      '/opt/lims-mcp.mjs --stdio',
    );
    expect(code).toBe(0);
    const entry = manifest().servers.find((s: { id: string }) => s.id === 'limschain');
    expect(entry.transportType).toBe('stdio');
    expect(entry.command).toBe('node');
    expect(entry.defaultArgs).toEqual(['/opt/lims-mcp.mjs', '--stdio']);
  });

  test('⭐ --url / --command 都不给 ⇒ 用法错误（64）', async () => {
    const code = await run('mcp', 'add', 'nothing');
    expect(code).toBe(64);
    expect(text()).toContain('--url');
  });

  test('⭐ 同 id 再 add ⇒ 更新（不是写两条），其它条目保留', async () => {
    await run('mcp', 'add', 'a', '--url', 'http://127.0.0.1:1/mcp');
    await run('mcp', 'add', 'b', '--url', 'http://127.0.0.1:2/mcp');
    await run('mcp', 'add', 'a', '--url', 'http://127.0.0.1:3/mcp');
    const servers = manifest().servers as Array<{ id: string; url: string }>;
    expect(servers.map((s) => s.id).sort()).toEqual(['a', 'b']);
    expect(servers.find((s) => s.id === 'a')?.url).toBe('http://127.0.0.1:3/mcp');
  });
});

describe('clawdao mcp list / remove', () => {
  test('⭐⭐ list 列出清单里的 server（含缺 env 提示）', async () => {
    await run(
      'mcp',
      'add',
      'openscreen',
      '--url',
      'http://127.0.0.1:47821/mcp',
      '--bearer-token-env-var',
      'OPENSCREEN_MCP_TOKEN',
    );
    out = [];
    const code = await run('mcp', 'list');
    expect(code).toBe(0);
    expect(text()).toContain('openscreen');
    expect(text()).toContain('streamable_http');
    // 没给 --env ⇒ 明确指出缺哪个变量
    expect(text()).toContain('OPENSCREEN_MCP_TOKEN');
  });

  test('⭐⭐ remove ⇒ 清单条目 + 它的 env 一起清掉', async () => {
    await run(
      'mcp',
      'add',
      'openscreen',
      '--url',
      'http://127.0.0.1:47821/mcp',
      '--bearer-token-env-var',
      'OPENSCREEN_MCP_TOKEN',
      '--env',
      'OPENSCREEN_MCP_TOKEN=abc',
    );
    await run('mcp', 'add', 'keepme', '--url', 'http://127.0.0.1:2/mcp');
    out = [];

    const code = await run('mcp', 'remove', 'openscreen');
    expect(code).toBe(0);
    const ids = (manifest().servers as Array<{ id: string }>).map((s) => s.id);
    expect(ids).toEqual(['keepme']);
    const envText = readFileSync(envPath(), 'utf-8');
    expect(envText).not.toContain('OPENSCREEN_MCP_TOKEN');
    expect(envText).not.toContain('CLAWDAO_MCP_ENABLED_OPENSCREEN');
  });

  test('⭐ 不带动词 ⇒ 打印用法（64）', async () => {
    const code = await run('mcp');
    expect(code).toBe(64);
    expect(text()).toContain('clawdao mcp');
  });

  test('⭐ `mcp --help` 仍是帮助，不执行', async () => {
    const code = await run('mcp', '--help');
    expect(code).toBe(0);
    expect(existsSync(manifestPath())).toBe(false);
  });
});
