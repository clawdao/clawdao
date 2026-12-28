/**
 * ⭐ v1.0.41 —— 「手工 / CLI 装的 OpenScreen MCP 在能力中心里搜不到」（2026-12-21 实测）。
 *
 * ── 症状 ────────────────────────────────────────────────────────────────
 * `~/.clawdao/mcpRegistry.json` 里有一条 openscreen（sidecar 视角 64 个工具都在），
 * 但 ClawDao 桌面端「能力中心 → MCP → 搜索」什么都搜不到。
 *
 * ── 真因 ────────────────────────────────────────────────────────────────
 * 渲染侧的 MCP 列表只是「官方清单 + localStorage 里的企业 MCP」——**从来没读过**
 * sidecar 的用户清单（`userManifest.ts` 只有写，没有读）⇒ 不在 localStorage 里的
 * 条目在 UI 里根本不存在。
 *
 * ── 守卫 ────────────────────────────────────────────────────────────────
 * ① sidecar 回读的条目要能并进列表（且排在「我的 MCP → 我创建的」里）；
 * ② 只补 UI 不认识的 id（已在本地的不被覆盖）；
 * ③ 回读失败（sidecar 没起）不许把列表打挂；
 * ④ 明文凭据永远不进清单 / 不进渲染侧配置。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('../../store', () => ({
  localStore: {
    getItem: async <T>(k: string): Promise<T | null> => (store.get(k) as T | undefined) ?? null,
    setItem: async <T>(k: string, v: T): Promise<void> => {
      store.set(k, v);
    },
    removeItem: async (k: string): Promise<void> => {
      store.delete(k);
    },
  },
}));

const fetchUserServersFromSidecar = vi.fn();
vi.mock('../userManifest', async () => {
  const actual = (await vi.importActual('../userManifest')) as Record<string, unknown>;
  return {
    ...actual,
    fetchUserServersFromSidecar: (...args: unknown[]) => fetchUserServersFromSidecar(...args),
  };
});

const OPENSCREEN = {
  id: 'openscreen',
  name: 'OpenScreen',
  name_zh: '录屏',
  description: '屏幕录制 / 导出',
  enabled: true,
  transportType: 'streamable_http',
  url: 'http://127.0.0.1:47821/mcp',
  category: 'media',
  headers: { Authorization: 'Bearer ${OPENSCREEN_MCP_TOKEN}' },
  headerNames: ['Authorization'],
  envVars: ['OPENSCREEN_MCP_TOKEN'],
  missingEnvVars: [],
  connected: true,
  toolCount: 64,
};

describe('sidecar 用户清单回读 → 渲染侧列表', () => {
  beforeEach(() => {
    store.clear();
    // ⚠️ mcpRegistry 是模块级单例（`initialized` 一次就 true）⇒ 每个用例都要重新取模块。
    vi.resetModules();
    fetchUserServersFromSidecar.mockReset();
  });

  it('⭐⭐ syncFromSidecar 之后 openscreen 出现在列表里（可搜到 / 属于「我创建的」）', async () => {
    fetchUserServersFromSidecar.mockResolvedValue({ ok: true, servers: [OPENSCREEN] });
    const { mcpRegistry } = await import('../registry');
    await mcpRegistry.init();
    await mcpRegistry.syncFromSidecar();

    const all = mcpRegistry.getAllServers();
    const found = all.find((s) => s.id === 'openscreen');
    expect(found, 'sidecar 清单里的 openscreen 必须出现在渲染侧列表里').toBeTruthy();
    expect(found?.type).toBe('enterprise');
    expect(found?.name_zh).toBe('录屏');
    expect(found?.url).toBe('http://127.0.0.1:47821/mcp');
    expect(found?.transportType).toBe('streamable_http');
    expect(found?.authType).toBe('bearer_token');
    // 头里只带占位符（不是凭据）
    expect(found?.headers).toEqual({ Authorization: 'Bearer ${OPENSCREEN_MCP_TOKEN}' });
    // 「我创建的」= type === 'enterprise'
    expect(mcpRegistry.getEnterpriseServers().map((s) => s.id)).toContain('openscreen');
    // 统计数也要算上它
    expect(mcpRegistry.getStats().enterpriseCount).toBeGreaterThan(0);
  });

  it('⭐ 渲染侧已有的同 id 条目（本地那份）不被 sidecar 版本覆盖', async () => {
    store.set('enterprise_mcp_servers', [
      {
        id: 'openscreen',
        name: 'OpenScreen',
        name_zh: '本地那份',
        description: '',
        category: 'enterprise',
        transportType: 'streamable_http',
        url: 'http://127.0.0.1:1/mcp',
        authType: 'none',
        requiredEnvKeys: [],
        optionalEnvKeys: [],
        type: 'enterprise',
        enabled: false,
      },
    ]);
    fetchUserServersFromSidecar.mockResolvedValue({ ok: true, servers: [OPENSCREEN] });
    const { mcpRegistry } = await import('../registry');
    await mcpRegistry.init();
    await mcpRegistry.syncFromSidecar();

    const rows = mcpRegistry.getAllServers().filter((s) => s.id === 'openscreen');
    expect(rows).toHaveLength(1);
    expect(rows[0].name_zh).toBe('本地那份');
    expect(rows[0].url).toBe('http://127.0.0.1:1/mcp');
  });

  it('⭐ 回读失败（sidecar 没起）⇒ 列表照旧，不抛', async () => {
    fetchUserServersFromSidecar.mockResolvedValue({ ok: false, error: 'ECONNREFUSED' });
    const { mcpRegistry } = await import('../registry');
    await mcpRegistry.init();
    await expect(mcpRegistry.syncFromSidecar()).resolves.toBeUndefined();
    expect(mcpRegistry.getSystemServers().length).toBeGreaterThan(0);
    expect(mcpRegistry.getAllServers().some((s) => s.id === 'openscreen')).toBe(false);
  });

  it('⭐ 对回读来的条目改开关 / 编辑 / 删除 ⇒ 收养后照常生效（不是静默无效）', async () => {
    fetchUserServersFromSidecar.mockResolvedValue({ ok: true, servers: [OPENSCREEN] });
    const { mcpRegistry } = await import('../registry');
    await mcpRegistry.init();
    await mcpRegistry.syncFromSidecar();

    mcpRegistry.updateServerEnabled('openscreen', false);
    expect(mcpRegistry.getAllServers().find((s) => s.id === 'openscreen')?.enabled).toBe(false);

    mcpRegistry.updateServerEnabled('openscreen', true);
    expect(mcpRegistry.getEnabledServers().map((s) => s.id)).toContain('openscreen');
  });
});

describe('凭据铁律：manifest 只留 ${VAR} 占位符头', () => {
  it('toServerConfig / placeholderHeadersOnly 丢掉明文头的值', async () => {
    const { placeholderHeadersOnly, toServerConfig } = await import('../userManifest');
    expect(
      placeholderHeadersOnly({
        Authorization: 'Bearer ${OPENSCREEN_MCP_TOKEN}',
        'X-Api-Key': 'sk-live-PLAINTEXT',
      }),
    ).toEqual({ Authorization: 'Bearer ${OPENSCREEN_MCP_TOKEN}' });
    expect(placeholderHeadersOnly({ 'X-Api-Key': 'sk-live-PLAINTEXT' })).toBeUndefined();

    const cfg = toServerConfig({
      ...OPENSCREEN,
      headers: { Authorization: 'Bearer ${T}', 'X-Api-Key': 'sk-live-PLAINTEXT' },
    });
    expect(JSON.stringify(cfg)).not.toContain('PLAINTEXT');
  });

  it('toUserManifestEntry 保留占位符头（否则「编辑一下就丢 Authorization」）', async () => {
    const { toUserManifestEntry } = await import('../userManifest');
    const entry = toUserManifestEntry({
      id: 'openscreen',
      name: 'OpenScreen',
      description: '',
      category: 'media',
      transportType: 'streamable_http',
      url: 'http://127.0.0.1:47821/mcp',
      authType: 'bearer_token',
      headers: { Authorization: 'Bearer ${OPENSCREEN_MCP_TOKEN}', 'X-Api-Key': 'sk-live-PLAINTEXT' },
      requiredEnvKeys: ['OPENSCREEN_MCP_TOKEN'],
      optionalEnvKeys: [],
      type: 'enterprise',
      enabled: true,
    });
    expect(entry.headers).toEqual({ Authorization: 'Bearer ${OPENSCREEN_MCP_TOKEN}' });
    // 凭据类字段一律不进清单
    expect(entry.requiredEnvKeys).toBeUndefined();
    expect(entry.authType).toBeUndefined();
    expect(JSON.stringify(entry)).not.toContain('PLAINTEXT');
  });
});
