/**
 * services/mcp/envSync.ts — v1.0.10 round 7
 *
 * Push renderer-side MCP env vars (API keys, etc.) into the Pi sidecar's
 * `process.env`. Without this, the `clawdao-mcp-bridge` extension cannot
 * read the env values (renderer keeps them in localStorage, sidecar has
 * no access) and every MCP spawn fails with "env not set".
 *
 * The sidecar's POST /api/mcp/env handler mirrors the env map into
 * `process.env.CLAWDAO_MCP_ENV_<SERVERID>_<KEY>` — that's the same
 * shape `clawdao-mcp-bridge.ts` already reads.
 */

import { fetchWithAuth, getGatewayUrl } from '../http/gatewayService';

export interface PushMcpEnvResult {
  ok: boolean;
  count?: number;
  error?: string;
}

/**
 * Push a server's env map (and `enabled` flag) into the sidecar's
 * process.env. Non-throwing: callers (McpServerForm) treat failures as
 * a soft warning because the Rust plugin's `mcpBridge.startServer()`
 * already receives the same env map and can still launch the
 * subprocess directly.
 *
 * v1.0.10 round 7 — `enabled: true` is also mirrored into
 * `process.env.CLAWDAO_MCP_ENABLED_<SERVERID>` so the bridge picks up
 * the user's runtime toggle. Without this the bridge filters out every
 * server (registry file has `enabled: false` baked in for all system
 * entries).
 */
export async function pushMcpEnvToSidecar(
  serverId: string,
  env: Record<string, string>,
  enabled: boolean = true,
): Promise<PushMcpEnvResult> {
  if (!serverId) {
    return { ok: false, error: 'Missing serverId' };
  }
  try {
    const res = await fetchWithAuth(`${getGatewayUrl()}/api/mcp/env`, {
      method: 'POST',
      body: JSON.stringify({ serverId, env, enabled }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 200)}` };
    }
    const body = await res.json().catch(() => ({}));
    return { ok: true, count: typeof body.count === 'number' ? body.count : Object.keys(env).length };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}