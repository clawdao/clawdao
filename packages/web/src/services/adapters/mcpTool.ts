/**
 * McpToolAdapter — Sub-Plan C (U1)
 *
 * Wraps an MCP server's tool list as a flat array of Pi `ToolDefinition`s.
 * Each generated tool is namespaced as `mcp_<serverId>_<toolName>` to keep
 * tool names unique across the global tool layer (Sub-Plan C, U2 skills
 * + U1 MCP + Pi built-ins).
 *
 * ## Boundaries
 * - This file: discovery (listTools) and execution (callTool) against the
 *   `mcpBridge` transport. Schema conversion (TypeBox) and error
 *   normalization for Pi's `execute()` contract.
 * - Not in this file: the actual MCP transport (lives in
 *   `services/mcp/tauri-bridge.ts`); the registry of which servers to
 *   connect to (lives elsewhere — this adapter accepts a single
 *   `serverId` per call and is called repeatedly from the registry).
 *
 * ## Error handling contract
 * - `execute()` must NEVER throw. Pi's loop wraps thrown tools in an
 *   error tool result, but a thrown tool interrupts the agent loop
 *   without a clean result message. We catch all errors and return
 *   them as a content text block with `isError` semantics, which is
 *   Pi's preferred tool-error shape.
 * - `listTools()` returns `[]` on failure (offline server, malformed
 *   schema) rather than throwing. Sub-Plan C U1 verification mandates
 *   this — the Employee must still start with a partial tool set.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';
import { mcpBridge, type ToolCallResult, type ToolDefinition as McpTool } from '../mcp/tauri-bridge';

/**
 * Build a unique, namespaced tool name for an MCP server tool.
 * Example: `mcp_my_server_list_files`
 */
export function mcpToolName(serverId: string, toolName: string): string {
  return `mcp_${serverId}_${toolName}`;
}

/**
 * Strip the `mcp_<serverId>_` prefix to recover the original MCP tool
 * name. Returns `null` if `namespacedName` doesn't match the convention.
 */
export function unmcpToolName(
  namespacedName: string,
): { serverId: string; toolName: string } | null {
  const m = /^mcp_(.+?)_(.+)$/.exec(namespacedName);
  if (!m) return null;
  return { serverId: m[1], toolName: m[2] };
}

/**
 * Convert an MCP tool's `inputSchema` (a free-form `Record<string, unknown>`)
 * into a TypeBox `TSchema`. Pi's `ToolDefinition.parameters` requires
 * a TypeBox schema for argument validation.
 *
 * Strategy:
 * 1. If the schema is already a valid `Type.Object({...})` shape
 *    (has `type === 'object'` and `properties`), mirror it via `Type.Object`.
 * 2. Otherwise, fall back to `Type.Any()` so the tool is still callable
 *    (the LLM will supply args as-is). This is the Sub-Plan C risk
 *    mitigation in the table — "提供 fallback：直接传 T.Any() 作为 schema".
 */
export function mcpSchemaToTypeBox(inputSchema: Record<string, unknown> | undefined): TSchema {
  if (!inputSchema || typeof inputSchema !== 'object') {
    return Type.Any();
  }
  if (inputSchema.type !== 'object' || !inputSchema.properties) {
    return Type.Any();
  }
  const properties = inputSchema.properties as Record<string, unknown>;
  // Sub-Plan C risk-mitigation: we ignore the JSON-Schema `required` list
  // because TypeBox's Type.Object makes every property optional by
  // default. Promoting required-keys to Type.Optional(false) belongs in
  // Sub-Plan F alongside the broader schema-engine work.
  const required = Array.isArray(inputSchema.required) ? (inputSchema.required as string[]) : [];
  void required;

  const shape: Record<string, TSchema> = {};
  for (const [key, value] of Object.entries(properties)) {
    shape[key] = jsonSchemaNodeToTypeBox(value as Record<string, unknown>);
  }
  // Type.Object's third arg is `additionalProperties` config. Pi's
  // tool-arg validator tolerates extra keys when `additionalProperties` is
  // set, so we pass Type.Any() to keep MCP tools that ship extra fields
  // (some servers do, despite the schema) callable.
  return Type.Object(shape, { additionalProperties: Type.Any() }) as unknown as TSchema;
}

function jsonSchemaNodeToTypeBox(node: Record<string, unknown>): TSchema {
  const type = node.type as string | undefined;
  if (type === 'string') {
    if (Array.isArray(node.enum)) {
      return Type.Union(
        (node.enum as unknown[]).map((v) => Type.Literal(v as string | number | boolean)),
      ) as unknown as TSchema;
    }
    return Type.String({ description: (node.description as string) ?? '' }) as unknown as TSchema;
  }
  if (type === 'number' || type === 'integer') {
    return Type.Number({ description: (node.description as string) ?? '' }) as unknown as TSchema;
  }
  if (type === 'boolean') {
    return Type.Boolean({ description: (node.description as string) ?? '' }) as unknown as TSchema;
  }
  if (type === 'array') {
    const items = jsonSchemaNodeToTypeBox((node.items as Record<string, unknown>) ?? {});
    return Type.Array(items, { description: (node.description as string) ?? '' }) as unknown as TSchema;
  }
  if (type === 'object' && node.properties) {
    const properties = node.properties as Record<string, unknown>;
    const shape: Record<string, TSchema> = {};
    for (const [key, value] of Object.entries(properties)) {
      shape[key] = jsonSchemaNodeToTypeBox(value as Record<string, unknown>);
    }
    return Type.Object(shape, { additionalProperties: Type.Any() }) as unknown as TSchema;
  }
  return Type.Any();
}

/** Coerce an MCP `ToolCallResult` into a single text payload for Pi. */
function toolCallResultToText(result: ToolCallResult | undefined | null): string {
  if (!result) return '';
  if (Array.isArray(result.content)) {
    return result.content
      .map((c) => (typeof c?.text === 'string' ? c.text : ''))
      .filter((s) => s.length > 0)
      .join('\n');
  }
  return JSON.stringify(result);
}

/** Minimal bridge surface McpToolAdapter needs. Used as the test seam. */
export interface McpBridgeLike {
  listTools(serverId: string): Promise<McpTool[]>;
  callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<ToolCallResult>;
}

/** Default bridge: the real `mcpBridge` singleton. */
const defaultBridge: McpBridgeLike = mcpBridge;

export interface McpToolAdapterOptions {
  bridge?: McpBridgeLike;
}

/**
 * McpToolAdapter — produces Pi `ToolDefinition[]` for a given MCP server.
 *
 * Stateless: `createMcpToolDefinitions(serverId)` is called at session
 * start (in `EmployeeAdapter` U4 wiring) and the result is held by
 * the running session. Subsequent Pi session restarts call this again
 * to refresh the tool list.
 */
export class McpToolAdapter {
  private bridge: McpBridgeLike;

  constructor(options: McpToolAdapterOptions = {}) {
    this.bridge = options.bridge ?? defaultBridge;
  }

  /**
   * Discover the tools offered by a given MCP server and wrap them as
   * Pi `ToolDefinition[]`. Each tool's name is namespaced
   * (`mcp_<serverId>_<toolName>`) to avoid collisions with skills and
   * Pi built-ins.
   *
   * On failure (offline server, listTools throws) returns `[]` —
   * the parent Employee will still start with whatever else is in
   * `customTools`.
   */
  async createMcpToolDefinitions(serverId: string): Promise<ToolDefinition[]> {
    let tools: McpTool[];
    try {
      tools = await this.bridge.listTools(serverId);
    } catch {
      return [];
    }
    if (!Array.isArray(tools)) return [];

    return tools.map((t) => this.wrapMcpTool(serverId, t));
  }

  /** Build a single `ToolDefinition` for one MCP tool. Exposed for tests. */
  wrapMcpTool(serverId: string, tool: McpTool): ToolDefinition {
    const namespacedName = mcpToolName(serverId, tool.name);
    const description = tool.description || `MCP tool ${tool.name} from ${serverId}`;
    const parameters = mcpSchemaToTypeBox(tool.inputSchema);

    return {
      name: namespacedName,
      label: tool.name,
      description,
      parameters,
      execute: async (
        _toolCallId: string,
        params: unknown,
        _signal?: AbortSignal,
        _onUpdate?: unknown,
      ) => {
        try {
          const args = (params ?? {}) as Record<string, unknown>;
          const result = await this.bridge.callTool(serverId, tool.name, args);
          const text = toolCallResultToText(result);
          if (result?.isError) {
            return {
              content: [{ type: 'text' as const, text: text || `MCP tool ${tool.name} returned isError` }],
              details: { error: true, serverId, toolName: tool.name },
            };
          }
          return {
            content: [{ type: 'text' as const, text }],
            details: { serverId, toolName: tool.name },
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          // Encode error in the content text rather than throwing —
          // this keeps the agent loop alive and lets the LLM decide
          // what to do (retry, surface to user, etc.).
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({
                  error: 'MCP_TOOL_EXECUTION_FAILED',
                  tool: namespacedName,
                  serverId,
                  toolName: tool.name,
                  message,
                }),
              },
            ],
            details: { error: true, serverId, toolName: tool.name, message },
          };
        }
      },
    } as unknown as ToolDefinition;
  }
}

export const mcpToolAdapter = new McpToolAdapter();
