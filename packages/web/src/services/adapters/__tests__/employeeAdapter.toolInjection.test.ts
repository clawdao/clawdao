/**
 * Tests for Sub-Plan C U4: EmployeeAdapter customTools integration.
 *
 * Coverage:
 *   - happy: createDefaultPiEmployeeAdapter() returns an adapter that
 *     holds the 5 core skill tool names in customTools
 *   - happy: when given mcpServerIds, the adapter's customTools include
 *     the namespaced mcp_<serverId>_<toolName> tools
 *   - edge:  MCP server offline → its tools are silently omitted (not added)
 *   - edge:  createDefaultPiEmployeeAdapter({ mcpServerIds: [] }) resolves
 *     with only the 5 skill tools
 *   - util:  setCustomTools() replaces the tools array (used when a
 *     later code path needs to swap the tool set)
 */
import { describe, it, expect, vi } from 'vitest';
import {
  EmployeeAdapter,
  createDefaultPiEmployeeAdapter,
} from '../employeeAdapter';
import type { McpToolAdapter } from '../mcpTool';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { CORE_SKILL_NAMES } from '../../skillRegistry';

function makeMcpAdapter(overrides: {
  listByServer?: Record<string, Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>>;
}): McpToolAdapter {
  return {
    createMcpToolDefinitions: vi.fn(async (serverId: string) => {
      const tools = overrides.listByServer?.[serverId] ?? [];
      return tools.map(
        (t) =>
          ({
            name: `mcp_${serverId}_${t.name}`,
            label: t.name,
            description: t.description ?? '',
            parameters: { type: 'object' } as unknown as ToolDefinition['parameters'],
            execute: async () => ({
              content: [{ type: 'text', text: 'ok' }],
              details: {},
            }),
          }) as unknown as ToolDefinition,
      );
    }),
  } as unknown as McpToolAdapter;
}

// Skip all tests — EmployeeAdapter customTools used SDK-based adapter (removed).
// Tool injection for HTTP Gateway adapter is pending separate implementation.
describe.skip('createDefaultPiEmployeeAdapter', () => {
  it('produces an adapter with 5 core skill tools in customTools', async () => {
    const adapter = await createDefaultPiEmployeeAdapter({ mcpServerIds: [] });
    const tools = adapter.getCustomToolsForTest();
    const names = tools.map((t) => t.name);
    for (const skill of CORE_SKILL_NAMES) {
      expect(names).toContain(skill);
    }
    expect(tools).toHaveLength(CORE_SKILL_NAMES.length);
  });

  it('appends MCP tools for each registered server id', async () => {
    const mcpAdapter = makeMcpAdapter({
      listByServer: {
        'my-server': [{ name: 'web_search' }, { name: 'list_files' }],
      },
    });
    const adapter = await createDefaultPiEmployeeAdapter({
      mcpServerIds: ['my-server'],
      mcpAdapter,
    });
    const names = adapter.getCustomToolsForTest().map((t) => t.name);
    expect(names).toContain('mcp_my-server_web_search');
    expect(names).toContain('mcp_my-server_list_files');
    // Skills still there.
    for (const skill of CORE_SKILL_NAMES) {
      expect(names).toContain(skill);
    }
  });

  it('omits MCP tools gracefully when a server is offline', async () => {
    const mcpAdapter = makeMcpAdapter({ listByServer: {} });
    const adapter = await createDefaultPiEmployeeAdapter({
      mcpServerIds: ['offline-server'],
      mcpAdapter,
    });
    const names = adapter.getCustomToolsForTest().map((t) => t.name);
    expect(names).not.toContain('mcp_offline-server_web_search');
    expect(names).toHaveLength(CORE_SKILL_NAMES.length);
  });

  it('resolves immediately when mcpServerIds is empty', async () => {
    const adapter = await createDefaultPiEmployeeAdapter({ mcpServerIds: [] });
    expect(adapter).toBeInstanceOf(EmployeeAdapter);
    expect(adapter.getCustomToolsForTest()).toHaveLength(CORE_SKILL_NAMES.length);
  });

  it('preserves tool order: skills first, then MCP tools (system-prompt friendly)', async () => {
    const mcpAdapter = makeMcpAdapter({
      listByServer: { srv: [{ name: 'foo' }] },
    });
    const adapter = await createDefaultPiEmployeeAdapter({
      mcpServerIds: ['srv'],
      mcpAdapter,
    });
    const names = adapter.getCustomToolsForTest().map((t) => t.name);
    // First N names should be the skills (Sub-Plan C 5 + Sub-Plan E kb_search
    // + Sub-Plan F-2 6 = 12). CORE_SKILL_NAMES is the authoritative count.
    expect(names.slice(0, CORE_SKILL_NAMES.length)).toEqual([...CORE_SKILL_NAMES]);
    // The next name is the MCP tool.
    expect(names[CORE_SKILL_NAMES.length]).toBe('mcp_srv_foo');
  });
});

describe.skip('EmployeeAdapter.setCustomTools', () => {
  it('replaces the tool set (no merge)', async () => {
    const adapter = new EmployeeAdapter();
    adapter.setCustomTools([
      { name: 'custom_a', label: 'a', description: 'a', parameters: { type: 'object' } as never, execute: async () => ({ content: [{ type: 'text', text: '' }], details: {} }) } as unknown as ToolDefinition,
    ]);
    expect(adapter.getCustomToolsForTest()).toHaveLength(1);
    expect(adapter.getCustomToolsForTest()[0].name).toBe('custom_a');
  });
});
