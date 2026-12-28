/**
 * Capabilities module — public API.
 *
 * v1.0.10 round 6: dispatcher / tool-loop layer removed.
 *
 *   - Pi-native multi-turn tool calls replace `chatWithToolLoop` /
 *     `sessionPromptToolLoop` — see `agent-server/src/extensions/`.
 *   - `preExecuteInvocations` removed — Pi dispatches `@skill:` /
 *     `@mcp:` invocations on the first user turn.
 *   - `compressMessages` removed — Pi's `session.compact()` covers this.
 *   - `invokeCapability` / `autoStart` removed — the MCP bridge extension
 *     owns server lifecycle + tool routing.
 *
 * Only the at-invocation parser stays: ChatInput still uses it to render
 * a "user typed @skill:foo" hint, even though execution no longer
 * happens in the renderer.
 */
export * from './types';
export { parseInvocations, stripInvocationTokens } from './parser/at-invocation-parser';

export { CapabilityDropdown } from './components/CapabilityDropdown';
export type { CapabilityDropdownProps } from './components/CapabilityDropdown';