/**
 * 「当前默认 MCP」的解析语义守卫。
 *
 * ── 这条守卫在守什么 ────────────────────────────────────────────────────
 * 2026-11-29 实测事故：官方清单里**两条** `isDefault: true`
 * （`minimax-mcp-js` + `limschain`）⇒ 列表两张卡都挂「默认」徽标，
 * 而顶部横幅又写死找 `minimax-mcp-js` ⇒ 用户看到的默认与真实默认对不上，
 * 且「默认」根本改不了（清单是编译进前端的静态 JSON）。
 *
 * ⇒ 「谁是默认」必须满足三条不变量（下面逐条钉住）：
 *   1. **单选**：同一时刻只有一个默认（存的是单条 id）。
 *   2. **用户优先**：用户选过的，永远压过清单里的种子。
 *   3. **取消要算数**：用户明确取消 ⇒ 就是没有默认（不能偷偷回落到种子）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { MCPServerConfig } from '../types';

const store = new Map<string, unknown>();
// defaultServer.ts 从 '../store' 导入（= services/store），
// 所以 mock 路径要写成测试文件视角的 '../../store'。
vi.mock('../../store', () => ({
  localStore: {
    getItem: async <T>(k: string): Promise<T | null> =>
      (store.get(k) as T | undefined) ?? null,
    setItem: async <T>(k: string, v: T): Promise<void> => {
      store.set(k, v);
    },
    removeItem: async (k: string): Promise<void> => {
      store.delete(k);
    },
  },
}));

/** 造一个够用的 MCPServerConfig（只需要 id / name / isDefault）。 */
function srv(id: string, isDefault = false) {
  return {
    id,
    name: id,
    description: '',
    category: 'productivity',
    transportType: 'stdio',
    authType: 'api_key',
    requiredEnvKeys: [],
    optionalEnvKeys: [],
    type: 'system',
    enabled: false,
    isDefault,
  } as unknown as MCPServerConfig;
}

const SEED = srv('limschain', true);
const OTHER = srv('gitlab');

describe('当前默认 MCP：解析语义', () => {
  beforeEach(async () => {
    store.clear();
    // 模块内有内存态缓存 ⇒ 每个用例都要重新 hydration
    const mod = await import('../defaultServer');
    mod.__resetDefaultMcpCacheForTest();
  });

  it('没选过时用清单里的种子（isDefault 那条）', async () => {
    const { hydrateDefaultMcp, resolveDefaultMcpId } = await import('../defaultServer');
    await hydrateDefaultMcp();
    expect(resolveDefaultMcpId([SEED, OTHER])).toBe('limschain');
  });

  it('用户选过的压过清单种子（单选，不允许两条都挂「默认」）', async () => {
    const { hydrateDefaultMcp, resolveDefaultMcpId, setDefaultMcpId } = await import(
      '../defaultServer'
    );
    await hydrateDefaultMcp();
    await setDefaultMcpId('gitlab');
    expect(resolveDefaultMcpId([SEED, OTHER])).toBe('gitlab');
  });

  it('用户选的 server 被删掉 ⇒ 回落清单种子（不是变成没有默认）', async () => {
    const { hydrateDefaultMcp, resolveDefaultMcpId, setDefaultMcpId } = await import(
      '../defaultServer'
    );
    await hydrateDefaultMcp();
    await setDefaultMcpId('已删除的 MCP');
    expect(resolveDefaultMcpId([SEED, OTHER])).toBe('limschain');
  });

  it('用户明确取消默认 ⇒ 就是没有默认（不许偷偷回落到种子）', async () => {
    const { hydrateDefaultMcp, resolveDefaultMcpId, clearDefaultMcpId } = await import(
      '../defaultServer'
    );
    await hydrateDefaultMcp();
    await clearDefaultMcpId();
    expect(
      resolveDefaultMcpId([SEED, OTHER]),
      '用户点了「取消默认」，结果又变回清单种子 ⇒ 取消没生效',
    ).toBeNull();
  });

  it('选择落盘在约定的键上（换会话/重启后仍然是它）', async () => {
    const { setDefaultMcpId, DEFAULT_MCP_STORAGE_KEY } = await import('../defaultServer');
    await setDefaultMcpId('gitlab');
    expect(store.get(DEFAULT_MCP_STORAGE_KEY)).toBe('gitlab');
  });

  it('取消默认落盘成空串（不能删键 —— 删键等于回到「未设置」会再回落种子）', async () => {
    const { clearDefaultMcpId, DEFAULT_MCP_STORAGE_KEY } = await import('../defaultServer');
    await clearDefaultMcpId();
    expect(store.get(DEFAULT_MCP_STORAGE_KEY)).toBe('');
    expect(store.has(DEFAULT_MCP_STORAGE_KEY), '键被删了 ⇒ 下次启动又回落到种子').toBe(true);
  });

  it('冷启动（重新 hydration）后仍是用户选的那个', async () => {
    const { hydrateDefaultMcp, resolveDefaultMcpId, setDefaultMcpId, __resetDefaultMcpCacheForTest } =
      await import('../defaultServer');
    await hydrateDefaultMcp();
    await setDefaultMcpId('gitlab');
    // 模拟重启：内存态清空，重新读盘
    __resetDefaultMcpCacheForTest();
    await hydrateDefaultMcp();
    expect(resolveDefaultMcpId([SEED, OTHER])).toBe('gitlab');
  });
});
