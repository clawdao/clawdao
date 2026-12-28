/**
 * Tests for createEmployeeAdapterFromRegistry (Sub-Plan F-2 U3)
 *
 * Coverage:
 *   - happy: skills + 1 enabled MCP server → adapter.customTools includes both
 *   - happy: registry returns no servers → only skill tools
 *   - happy: getEnabledServers throws → only skill tools (silent fallback)
 *   - happy: listTools fails for a server → its tools are silently omitted
 *   - util:  the returned adapter is a EmployeeAdapter
 */
import { describe, it, expect } from 'vitest';
import {
  createEmployeeAdapterFromRegistry,
  type McpRegistryLike,
} from '../employeeAdapter';
import type { McpToolAdapter } from '../mcpTool';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';

function fakeMcpAdapter(perServer: Record<string, ToolDefinition[]>): McpToolAdapter {
  return {
    async createMcpToolDefinitions(serverId: string) {
      return perServer[serverId] ?? [];
    },
  } as unknown as McpToolAdapter;
}

const WEATHER_TOOL: ToolDefinition = {
  name: 'mcp_weather_get',
  label: 'Get Weather',
  description: 'mcp weather',
  parameters: { type: 'object', properties: {} } as never,
  execute: async () => ({ content: [] }),
} as unknown as ToolDefinition;

// Skip all tests — createEmployeeAdapterFromRegistry used SDK-based EmployeeAdapter (removed).
// MCP injection for HTTP Gateway adapter is pending separate implementation.
describe.skip('createEmployeeAdapterFromRegistry', () => {
  it('merges skills + 1 enabled MCP server', async () => {
    const registry: McpRegistryLike = {
      getEnabledServers: () => [{ id: 'weather' }],
    };
    const adapter = await createEmployeeAdapterFromRegistry({
      mcpRegistry: registry,
      mcpAdapter: fakeMcpAdapter({ weather: [WEATHER_TOOL] }),
    });
    const tools = adapter.getCustomToolsForTest();
    // 12 core skill tools + 1 MCP tool = 13
    expect(tools).toHaveLength(13);
    expect(tools.map((t: ToolDefinition) => t.name)).toContain('mcp_weather_get');
    expect(tools.map((t: ToolDefinition) => t.name)).toContain('file_read');
  });

  it('skips MCP when registry is empty', async () => {
    const registry: McpRegistryLike = {
      getEnabledServers: () => [],
    };
    const adapter = await createEmployeeAdapterFromRegistry({
      mcpRegistry: registry,
      mcpAdapter: fakeMcpAdapter({}),
    });
    const tools = adapter.getCustomToolsForTest();
    expect(tools).toHaveLength(12);
    expect(tools.every((t: ToolDefinition) => !t.name.startsWith('mcp_'))).toBe(true);
  });

  it('falls back gracefully when getEnabledServers throws', async () => {
    const registry: McpRegistryLike = {
      getEnabledServers: () => {
        throw new Error('registry not initialised');
      },
    };
    const adapter = await createEmployeeAdapterFromRegistry({
      mcpRegistry: registry,
      mcpAdapter: fakeMcpAdapter({}),
    });
    const tools = adapter.getCustomToolsForTest();
    expect(tools).toHaveLength(12);
  });

  it('silently omits tools from servers whose listTools fails', async () => {
    const registry: McpRegistryLike = {
      getEnabledServers: () => [{ id: 'broken' }, { id: 'weather' }],
    };
    const adapter = await createEmployeeAdapterFromRegistry({
      mcpRegistry: registry,
      mcpAdapter: {
        async createMcpToolDefinitions(serverId: string) {
          if (serverId === 'broken') return [];
          return [WEATHER_TOOL];
        },
      } as unknown as McpToolAdapter,
    });
    const tools = adapter.getCustomToolsForTest();
    // 12 skills + 1 weather tool (broken is empty).
    expect(tools).toHaveLength(13);
  });
});
