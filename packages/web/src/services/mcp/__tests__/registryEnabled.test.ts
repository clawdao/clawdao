/**
 * ⭐ 「系统 MCP 装好了，但能力列表里看不到」—— 这条复现 2026-11-28 实测到的 bug。
 *
 * ── 症状 ────────────────────────────────────────────────────────────────
 * 用户在「能力中心 → MCP」点「安装 亿检链 LimsChain」：
 *   · sidecar 侧**真的装好了** —— `/api/mcp/tools` 里能查到 15 个
 *     `serverId=limschain` 的工具，stdio 子进程也在跑；
 *   · 但聊天框「能力」下拉里**只有 GitLab**，没有亿检链。
 *
 * ── 真因 ────────────────────────────────────────────────────────────────
 * `applyMcpOverride(base, override)` 对**有 override** 的条目返回
 * `{ ...base, ...override }` —— 一个**新对象**；没有 override 时才返回原对象。
 *
 * 而 `updateServerEnabled()` 改的是 `getServerById()` 返回的那个值：
 *   `getServerById()` → `getAllServers()` → `applyAll()` → **applyMcpOverride**
 * ⇒ 对「有 override 的条目」，它改的是 applyMcpOverride 现造出来的**临时副本**，
 *   底层 `this.systemServers` 里的 `enabled` **永远是 false**
 *   ⇒ `getEnabledServers()` 把它滤掉 ⇒ 能力列表里不显示。
 *
 * ⇒ 也就是说：**凡是用户改过命令/参数的系统 MCP，enabled 开关就改不动**。
 * GitLab 之所以正常，只是因为它**恰好没有 override**（返回原对象）。
 *
 * 这条守卫的意义：它是「安装成功」这个动作的**唯一可见判据**
 * （后端装好 ≠ 用户看得见），没有它就会退化成「装了但像是没装」。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, unknown>();
// overrides.ts / registry.ts 都从 '../store' 导入（= services/store），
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

describe('mcp registry：enabled 开关必须落到 registry 本体', () => {
  beforeEach(() => {
    store.clear();
  });

  it('⭐ 有 override 的系统 MCP：updateServerEnabled(true) 后必须出现在 getEnabledServers()', async () => {
    const { mcpRegistry } = await import('../registry');
    const { setMcpOverride } = await import('../overrides');

    await mcpRegistry.init();

    // 模拟用户改了命令/参数（安装弹窗保存后就会写这个 override）
    await setMcpOverride('limschain', {
      command: 'bun',
      defaultArgs: ['x', '--bun', '@clawdao/limschain-mcp'],
    });

    mcpRegistry.updateServerEnabled('limschain', true);

    const enabledIds = mcpRegistry.getEnabledServers().map((s) => s.id);
    expect(
      enabledIds,
      '改了命令/参数的系统 MCP，enabled 开关改不动 ⇒ 安装成功却不在能力列表里',
    ).toContain('limschain');
  });

  it('没有 override 的系统 MCP 也要能开（对照组：证明判据不是恒真）', async () => {
    const { mcpRegistry } = await import('../registry');
    await mcpRegistry.init();

    const target = mcpRegistry.getSystemServers().find((s) => s.id === 'gitlab');
    expect(target, '官方清单里应有 gitlab 条目（对照组）').toBeTruthy();

    mcpRegistry.updateServerEnabled('gitlab', true);
    expect(mcpRegistry.getEnabledServers().map((s) => s.id)).toContain('gitlab');
  });
});
