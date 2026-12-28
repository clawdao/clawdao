# clawdao-mcp-bridge.ts — Pi extension

## Role

Replaces the custom Rust MCP plugin + browser-side `mcpBridge` with a single Pi extension that:

1. Reads MCP server config from `apps/desktop/src/data/mcpRegistry.json` at sidecar startup
2. Spawns each enabled MCP server via `Bun.spawn` (stdio JSON-RPC — no extra deps)
3. Performs MCP `initialize` + `tools/list` handshake per server
4. Registers every discovered tool via `pi.registerTool({ name, parameters, execute })`
5. Routes `tools/call` requests back through the matching JSON-RPC client
6. Auto-starts a server on first call if it returns "Plugin not found"

## Why a Pi extension

Pi natively supports `pi.registerTool()` tools. By registering MCP tools the same way as built-in `read`/`bash`/`write`, we get:

- ✅ Native multi-turn tool calling — no `chatWithToolLoop` / `<<tool:>>` parser wrapper
- ✅ `promptSnippet` / `promptGuidelines` — tool appears correctly in system prompt
- ✅ `withFileMutationQueue()` for safe concurrent writes (where applicable)
- ✅ `prepareArguments()` normalizer for Arg-quirky models
- ✅ Custom `renderCall` / `renderResult` for ClawDao UI

The Rust stdio-JSON-RPC manager in `tauri/plugins/mcp.rs` (438 LOC) becomes redundant — the extension uses `Bun.spawn` directly with raw JSON-RPC over stdio.

## Files

- `clawdao-mcp-bridge.ts` — the Pi extension
- `__tests__/clawdao-mcp-bridge.test.ts` — unit tests with mocked stdio servers
