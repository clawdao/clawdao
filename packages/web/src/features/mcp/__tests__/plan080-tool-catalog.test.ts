/**
 * features/mcp/__tests__/plan080-tool-catalog.test.ts —— v1.0.34 / plan 080
 *
 * 「**只对运行中的 MCP 服务器拉工具表**」。
 *
 * 真机事故（2026-11-01）：`gitlab` 是「配置启用但 sidecar 没起」⇒ 旧实现对
 * 每个 enabled server 都打一次 `mcp_list_tools` ⇒ sidecar 回 400 ⇒ 浏览器网络层
 * 打一排 `[Error] Failed to load resource ... 400`。这行红字**在 JS 里 catch 不掉**
 * （它是网络层日志），唯一的解法是**根本不发**这个请求。
 *
 * ⚠️ 同时钉住「别把话说死」：服务仍要出现在 prompt 里（LLM 得知道它存在），
 * 且**不计入 `failed`**（用户自己没启动，不是故障）。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockListServers, mockListTools, mockGetEnabledServers } = vi.hoisted(() => ({
  mockListServers: vi.fn(),
  mockListTools: vi.fn(),
  mockGetEnabledServers: vi.fn(),
}));

vi.mock('../../../services/mcp/registry', () => ({
  mcpRegistry: { getEnabledServers: mockGetEnabledServers, getAllServers: mockGetEnabledServers },
}));

vi.mock('../../../services/mcp/tauri-bridge', () => ({
  mcpBridge: { listServers: mockListServers, listTools: mockListTools },
}));

import { buildToolCatalog } from '../buildToolCatalog';

function server(id: string) {
  return {
    id,
    name: id,
    description: `${id} 描述`,
    category: 'developer',
    transportType: 'stdio',
    enabled: true,
  };
}

describe('plan080 / buildToolCatalog —— 只对运行中的服务器拉工具表', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetEnabledServers.mockReturnValue([server('minimax'), server('gitlab')]);
    mockListTools.mockResolvedValue([]);
  });

  it('未运行的服务**不发** listTools（真机 400 的源头）', async () => {
    mockListServers.mockResolvedValue(['minimax']);

    const result = await buildToolCatalog();

    expect(mockListTools).toHaveBeenCalledTimes(1);
    expect(mockListTools).toHaveBeenCalledWith('minimax');
    // 没被尝试过的服务不该被算成 failure —— 那是「没启动」，不是「失败」。
    expect(result.failed).toEqual([]);
  });

  it('未运行的服务**仍出现在 prompt 里**（LLM 得知道它存在）', async () => {
    mockListServers.mockResolvedValue(['minimax']);

    const { prompt } = await buildToolCatalog();

    expect(prompt).toContain('gitlab');
    expect(prompt).toContain('未运行');
    // 陈述语气，不是报错语气（否则 LLM 会把它当故障向用户抱怨）。
    expect(prompt).not.toContain('工具列表获取失败');
  });

  it('`mcp_list_servers` 失败 ⇒ **刻意降级**为逐个尝试（不能把所有服务当成未运行）', async () => {
    mockListServers.mockRejectedValue(new Error('sidecar down'));

    const result = await buildToolCatalog();

    expect(mockListTools).toHaveBeenCalledTimes(2);
    expect(result.prompt).toContain('minimax');
    expect(result.prompt).toContain('gitlab');
  });

  it('运行中但拉取失败 ⇒ 仍进 failed + prompt 里带失败提示（原行为不变）', async () => {
    mockListServers.mockResolvedValue(['minimax', 'gitlab']);
    mockListTools.mockImplementation(async (id: string) => {
      if (id === 'gitlab') throw new Error('boom');
      return [];
    });

    const result = await buildToolCatalog();

    expect(result.failed.map((f) => f.serverId)).toEqual(['gitlab']);
    expect(result.prompt).toContain('工具列表获取失败');
  });
});
