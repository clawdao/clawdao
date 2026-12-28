/**
 * Capability unified types — v1.0.10 MiniMax-MCP integration
 *
 * Single canonical types for any capability invocation (Skill, MCP tool,
 * or future capability kinds). Both the explicit `@<kind>:<id>[:<tool>]`
 * syntax and the LLM-driven `<<tool:...>>` tag produce a `ParsedInvocation`,
 * which the dispatcher routes to the appropriate execution channel.
 */

export type CapabilityKind = 'skill' | 'mcp';

export interface ParsedInvocation {
  /** Kind of capability being invoked. */
  kind: CapabilityKind;
  /** Stable capability id (e.g. 'web-search' or 'minimax-mcp-js'). */
  capability: string;
  /** MCP-only: tool name within the server. Undefined for skills. */
  tool?: string;
  /** Parsed arguments (always strings; coerce at the dispatcher). */
  args: Record<string, string>;
  /** Original raw substring (including leading @ / << markers). */
  raw: string;
  /**
   * Where this invocation came from:
   *  - 'explicit' → user typed @skill:... / @mcp:...:... in the message
   *  - 'llm-tag'  → LLM emitted <<tool:server.tool args={...}>>
   *  - 'native'   → LLM returned a native tool_calls block
   */
  source: 'explicit' | 'llm-tag' | 'native';
}

export interface InvocationResult {
  /** The invocation that produced this result. */
  invocation: ParsedInvocation;
  /** Whether the call succeeded. */
  ok: boolean;
  /** Tool result text (success). */
  text?: string;
  /** Error message (failure). */
  error?: string;
  /** When the call completed (ms since epoch). */
  completedAt: number;
  /** Wall-clock duration in milliseconds. */
  durationMs: number;
}

/** A synthetic message representing a tool result, fed back to the LLM. */
export interface ToolResultMessage {
  role: 'tool';
  /** Id of the original invocation (LLM-side tool_call_id or synthetic). */
  toolCallId: string;
  /** Tool name (for LLM to match against its call). */
  toolName: string;
  /** JSON-serialized tool result. */
  content: string;
}

/** LLM-side tool definition (forward-compatible with native function calling). */
export interface LLMToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    /** JSON schema object for parameters. */
    parameters: Record<string, unknown>;
  };
}

/** Native LLM tool call (when sidecar returns tool_calls). */
export interface LLMToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    /** JSON-encoded arguments (provider-dependent). */
    arguments: string;
  };
}
