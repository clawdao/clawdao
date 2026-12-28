/**
 * MCP 落地单测（v1.0.32 / plan 069）
 *
 * 重点守三条：
 * 1. **传输类型决定必填项** —— stdio 没 command / http 没 url 都是「装完连不上」
 * 2. **env 键名校验、值永不来自市场** —— 值是用户的 Token，不能随资产分发
 * 3. **连不通必须说不通** —— 不能「写完配置就报装好了」
 */

import { describe, it, expect, vi } from 'vitest';
import {
  parseMcpSnapshot,
  requiredInputs,
  toServerConfig,
  registerMcpAsset,
  slugifyMcpId,
} from '../mcpImport';

const snap = (payload: unknown) => ({
  snapshotVersion: '1.0' as const,
  assetType: 'mcp' as const,
  name: 'GitHub MCP',
  payload,
});

const stdioOk = {
  id: 'github-mcp',
  name: 'GitHub MCP',
  description: '读写 issue / PR',
  transportType: 'stdio',
  command: 'npx -y @modelcontextprotocol/server-github',
  authType: 'api_key',
  requiredEnvKeys: ['GITHUB_TOKEN'],
  optionalEnvKeys: ['GITHUB_API_URL'],
  toolCount: 18,
};

describe('parseMcpSnapshot', () => {
  it('合法 stdio 资产解析成功', () => {
    const r = parseMcpSnapshot(snap(stdioOk));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.asset.toolCount).toBe(18);
  });

  it('stdio 缺 command 被拒', () => {
    const r = parseMcpSnapshot(snap({ ...stdioOk, command: undefined }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join()).toContain('command');
  });

  it('http 缺 url 被拒', () => {
    const r = parseMcpSnapshot(
      snap({ ...stdioOk, transportType: 'http', url: undefined }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join()).toContain('url');
  });

  it('url 必须是 http(s) —— 防 file:// 之类的本地读取', () => {
    const r = parseMcpSnapshot(
      snap({ ...stdioOk, transportType: 'http', url: 'file:///etc/passwd' }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join()).toContain('http(s)');
  });

  it('不认识的传输类型被拒', () => {
    const r = parseMcpSnapshot(snap({ ...stdioOk, transportType: 'carrier-pigeon' }));
    expect(r.ok).toBe(false);
  });

  it('env 键名不合法被拒（值本身不校验，因为值不由市场来）', () => {
    const r = parseMcpSnapshot(snap({ ...stdioOk, requiredEnvKeys: ['bad key!'] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join()).toContain('环境变量名不合法');
  });

  it('类型不符直接拒', () => {
    const r = parseMcpSnapshot({ ...snap(stdioOk), assetType: 'skill' as any });
    expect(r.ok).toBe(false);
  });
});

describe('requiredInputs', () => {
  it('authType=none 时不需要用户填任何值', () => {
    const r = parseMcpSnapshot(snap({ ...stdioOk, authType: 'none', requiredEnvKeys: ['X'] }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(requiredInputs(r.asset)).toEqual([]);
  });

  it('有认证时列出全部必填键', () => {
    const r = parseMcpSnapshot(snap(stdioOk));
    expect(r.ok).toBe(true);
    if (r.ok) expect(requiredInputs(r.asset)).toEqual(['GITHUB_TOKEN']);
  });
});

describe('toServerConfig', () => {
  it('市场资产一律标为 enterprise + enabled', () => {
    const r = parseMcpSnapshot(snap(stdioOk));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const c = toServerConfig(r.asset);
    expect(c.type).toBe('enterprise');
    expect(c.enabled).toBe(true);
  });
});

describe('registerMcpAsset', () => {
  it('连得通 → 注册成功 + 连通', async () => {
    const r = parseMcpSnapshot(snap(stdioOk));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const deps = {
      setOverride: vi.fn().mockResolvedValue(undefined),
      register: vi.fn(),
      testConnection: vi.fn().mockResolvedValue(undefined),
      pushEnv: vi.fn().mockResolvedValue({}),
    };
    const out = await registerMcpAsset(r.asset, { GITHUB_TOKEN: 't' }, deps);
    expect(out.ok).toBe(true);
    expect(out.tested).toBe(true);
    expect(deps.setOverride).toHaveBeenCalled();
    expect(deps.testConnection).toHaveBeenCalled();
  });

  it('⚠️ 连不通 → 必须如实说「已注册但连接失败」，不能说装好了', async () => {
    const r = parseMcpSnapshot(snap(stdioOk));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = await registerMcpAsset(
      r.asset,
      { GITHUB_TOKEN: 'bad' },
      {
        setOverride: vi.fn().mockResolvedValue(undefined),
        register: vi.fn(),
        testConnection: vi.fn().mockRejectedValue(new Error('401 Unauthorized')),
      },
    );
    expect(out.ok).toBe(false);
    expect(out.registered).toBe(true); // 配置已保留，别让用户白填密钥
    expect(out.message).toContain('连接失败');
    expect(out.message).toContain('401');
  });

  it('必填 env 缺失 → 不浪费一次启动尝试，直接点名缺哪个', async () => {
    const r = parseMcpSnapshot(snap(stdioOk));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const testConnection = vi.fn();
    const out = await registerMcpAsset(
      r.asset,
      { GITHUB_TOKEN: '   ' },
      {
        setOverride: vi.fn().mockResolvedValue(undefined),
        register: vi.fn(),
        testConnection,
      },
    );
    expect(out.ok).toBe(false);
    expect(out.message).toContain('GITHUB_TOKEN');
    expect(testConnection).not.toHaveBeenCalled();
  });

  it('注册写盘失败 → 不谎报，且不继续测试', async () => {
    const r = parseMcpSnapshot(snap(stdioOk));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const testConnection = vi.fn();
    const out = await registerMcpAsset(
      r.asset,
      { GITHUB_TOKEN: 't' },
      {
        setOverride: vi.fn().mockRejectedValue(new Error('store 不可用')),
        register: vi.fn(),
        testConnection,
      },
    );
    expect(out.ok).toBe(false);
    expect(out.registered).toBe(false);
    expect(testConnection).not.toHaveBeenCalled();
  });

  it('pushEnv 失败不否定注册（密钥没同步但配置在）', async () => {
    const r = parseMcpSnapshot(snap(stdioOk));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = await registerMcpAsset(
      r.asset,
      { GITHUB_TOKEN: 't' },
      {
        setOverride: vi.fn().mockResolvedValue(undefined),
        register: vi.fn(),
        testConnection: vi.fn().mockResolvedValue(undefined),
        pushEnv: vi.fn().mockRejectedValue(new Error('网关不通')),
      },
    );
    expect(out.ok).toBe(true);
  });
});

describe('slugifyMcpId', () => {
  it('混合名：ASCII 部分被保留（BI → bi）', () => {
    // 「内部 BI」里有 ASCII，slugify 后是 'bi' 而不是空 —— 这正是期望行为：
    // 能保留的部分要保留，只在**完全**没有可保留字符时才退化。
    expect(slugifyMcpId('内部 BI')).toBe('bi');
  });

  it('纯非 ASCII 退化但不返回空', () => {
    const id = slugifyMcpId('内部数据看板');
    expect(id).toBeTruthy();
    expect(id.startsWith('mcp-server-')).toBe(true);
  });

  it('合法 id 原样保留', () => {
    expect(slugifyMcpId('github-mcp')).toBe('github-mcp');
  });
});
