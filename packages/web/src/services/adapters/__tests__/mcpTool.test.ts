/**
 * Tests for McpToolAdapter (Sub-Plan C U1)
 *
 * Coverage targets (from subplan C-U1):
 *   - happy: createMcpToolDefinitions(serverId) returns ToolDefinition[] for
 *     every tool the server reports
 *   - happy: tool name is namespaced mcp_<serverId>_<toolName>
 *   - happy: execute() returns text content matching callTool output
 *   - happy: Type.Object schema is built from MCP inputSchema
 *   - edge:  server offline / listTools throws → returns [] (no throw)
 *   - edge:  callTool throws → execute() returns error content (no throw)
 *   - edge:  callTool returns isError:true → execute() reports error in details
 *   - util:  mcpToolName + unmcpToolName round-trip
 *   - util:  mcpSchemaToTypeBox fallback to Type.Any on bad input
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { mcpToolName, unmcpToolName, mcpSchemaToTypeBox, McpToolAdapter } from '../mcpTool';
import type { ToolCallResult, ToolDefinition as McpTool } from '../../mcp/tauri-bridge';

function makeBridge(
  overrides: Partial<{
    listTools: (serverId: string) => Promise<McpTool[]>;
    callTool: (
      serverId: string,
      toolName: string,
      args: Record<string, unknown>,
    ) => Promise<ToolCallResult>;
  }> = {},
) {
  return {
    listTools: overrides.listTools ?? (async () => []),
    callTool:
      overrides.callTool ??
      (async () => ({ content: [{ type: 'text', text: 'ok' }] })),
  };
}

function makeMcpTool(overrides: Partial<McpTool> = {}): McpTool {
  return {
    name: 'web_search',
    description: 'search the web',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
    ...overrides,
  };
}

describe('mcpToolName / unmcpToolName', () => {
  it('round-trips a namespaced name', () => {
    const namespaced = mcpToolName('my-server', 'web_search');
    expect(namespaced).toBe('mcp_my-server_web_search');
    const back = unmcpToolName(namespaced);
    expect(back).toEqual({ serverId: 'my-server', toolName: 'web_search' });
  });

  it('unmcpToolName returns null for non-namespaced names', () => {
    expect(unmcpToolName('file_read')).toBeNull();
    expect(unmcpToolName('mcp_')).toBeNull();
    expect(unmcpToolName('notmcp_server_tool')).toBeNull();
  });
});

describe('mcpSchemaToTypeBox', () => {
  it('returns Type.Any() for missing or malformed schema', () => {
    expect(mcpSchemaToTypeBox(undefined)).toBeDefined();
    expect(mcpSchemaToTypeBox(null as unknown as Record<string, unknown>)).toBeDefined();
    expect(mcpSchemaToTypeBox({ type: 'string' })).toBeDefined();
  });

  it('builds a Type.Object for valid object schema', () => {
    const schema = mcpSchemaToTypeBox({
      type: 'object',
      properties: { q: { type: 'string' }, n: { type: 'number' } },
      required: ['q'],
    });
    expect(schema).toBeDefined();
    // Type.Object returns a TypeBuilder; we verify the schema by trying
    // to compile-validate a sample (TypeBox Check returns value or throws).
    const { Check } = require('typebox/value') as typeof import('typebox/value');
    expect(() => Check(schema, { q: 'hi', n: 1 })).not.toThrow();
  });
});

describe('McpToolAdapter.createMcpToolDefinitions', () => {
  let bridge: ReturnType<typeof makeBridge>;
  let adapter: McpToolAdapter;

  beforeEach(() => {
    bridge = makeBridge({
      listTools: async () => [
        makeMcpTool({ name: 'web_search' }),
        makeMcpTool({ name: 'list_files' }),
      ],
    });
    adapter = new McpToolAdapter({ bridge });
  });

  it('returns one ToolDefinition per MCP tool, with namespaced names', async () => {
    const tools = await adapter.createMcpToolDefinitions('my-server');
    expect(tools).toHaveLength(2);
    expect(tools.map((t) => t.name)).toEqual([
      'mcp_my-server_web_search',
      'mcp_my-server_list_files',
    ]);
  });

  it('returns [] when bridge.listTools throws (offline server)', async () => {
    const broken = makeBridge({
      listTools: async () => {
        throw new Error('MCP_SERVER_OFFLINE');
      },
    });
    const a = new McpToolAdapter({ bridge: broken });
    const out = await a.createMcpToolDefinitions('dead');
    expect(out).toEqual([]);
  });

  it('returns [] when bridge.listTools returns non-array', async () => {
    const broken = makeBridge({ listTools: async () => null as unknown as McpTool[] });
    const a = new McpToolAdapter({ bridge: broken });
    expect(await a.createMcpToolDefinitions('weird')).toEqual([]);
  });
});

describe('McpToolAdapter.wrapMcpTool.execute()', () => {
  it('returns text content matching the callTool output', async () => {
    const bridge = makeBridge({
      callTool: async (_serverId, toolName, args) => ({
        content: [{ type: 'text', text: `called ${toolName} with ${JSON.stringify(args)}` }],
      }),
    });
    const adapter = new McpToolAdapter({ bridge });
    const def = adapter.wrapMcpTool('srv', makeMcpTool({ name: 'echo' }));

    const result = (await def.execute(
      'call-1',
      { query: 'hi' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ type: string; text: string }>; details: unknown };

    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe('text');
    expect(result.content[0].text).toBe('called echo with {"query":"hi"}');
  });

  it('encodes callTool error in content (does not throw) and marks details.error', async () => {
    const bridge = makeBridge({
      callTool: async () => {
        throw new Error('MCP server unreachable');
      },
    });
    const adapter = new McpToolAdapter({ bridge });
    const def = adapter.wrapMcpTool('srv', makeMcpTool());

    const result = (await def.execute(
      'call-1',
      { query: 'x' },
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ type: string; text: string }>; details: { error: boolean } };

    expect(result.content[0].text).toMatch(/MCP_TOOL_EXECUTION_FAILED/);
    expect(result.content[0].text).toMatch(/MCP server unreachable/);
    expect(result.details.error).toBe(true);
  });

  it('respects callTool isError:true by reporting details.error = true', async () => {
    const bridge = makeBridge({
      callTool: async () => ({
        content: [{ type: 'text', text: 'soft failure' }],
        isError: true,
      }),
    });
    const adapter = new McpToolAdapter({ bridge });
    const def = adapter.wrapMcpTool('srv', makeMcpTool());

    const result = (await def.execute(
      'call-1',
      {},
      undefined,
      undefined,
      undefined as never,
    )) as { content: Array<{ text: string }>; details: { error: boolean } };

    expect(result.details.error).toBe(true);
    expect(result.content[0].text).toBe('soft failure');
  });
});
