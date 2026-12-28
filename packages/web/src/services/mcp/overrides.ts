/**
 * services/mcp/overrides.ts — v1.0.10 round 7
 *
 * Per-server overrides for system MCPs. Stored in renderer localStorage.
 *
 * Why: the system MCP registry (`apps/desktop/src/data/mcpRegistry.json`)
 * is a static module import — both the renderer and the sidecar read it
 * as-is. Users can't permanently edit a system MCP's command, args,
 * transport, or auth type without forking the JSON. This module
 * provides a per-server override layer:
 *
 *   1. McpServerForm hydrates `initial` from `getMcpOverride(id) ?? registry entry`.
 *   2. On submit, the form saves the user's edits to `setMcpOverride(id, partial)`.
 *   3. The renderer-side registry lookup merges overrides on top of the
 *      static file so subsequent reads (buildToolCatalog, MCPPanel)
 *      show the user's edited values.
 *
 * The sidecar still reads the static JSON (so the bridge may use the
 * original command). For full mirror-to-sidecar parity, future work
 * pushes the override map via /api/mcp/state (alongside /api/mcp/env).
 */

import { localStore } from '../store';
import type { MCPServerConfig } from './types';

const OVERRIDE_PREFIX = 'mcp_override::';
const overrideKey = (serverId: string) => `${OVERRIDE_PREFIX}${serverId}`;

/**
 * Subset of MCPServerConfig that the user can reasonably override
 * (excludes id, type, createdAt, etc. — those are intrinsic).
 */
export type McpServerOverride = Partial<
  Pick<
    MCPServerConfig,
    | 'name'
    | 'name_zh'
    | 'name_en'
    | 'description'
    | 'description_zh'
    | 'description_en'
    | 'transportType'
    | 'command'
    | 'defaultArgs'
    | 'url'
    | 'authType'
    | 'headers'
    | 'requiredEnvKeys'
    | 'optionalEnvKeys'
  >
>;

/** Read the persisted override for a server id (null if none). */
export async function getMcpOverride(
  serverId: string,
): Promise<McpServerOverride | null> {
  try {
    const v = await localStore.getItem<McpServerOverride>(overrideKey(serverId));
    return v ?? null;
  } catch {
    return null;
  }
}

/** Persist (merge) an override for a server id. */
export async function setMcpOverride(
  serverId: string,
  partial: McpServerOverride,
): Promise<void> {
  const existing = (await getMcpOverride(serverId)) ?? {};
  const merged = { ...existing, ...partial };
  await localStore.setItem(overrideKey(serverId), merged);
  // Mirror to the sync cache so synchronous registry lookups (used by
  // buildToolCatalog, MCPPanel, etc.) see the override immediately.
  _overrideCache.set(serverId, merged);
}

/** Drop the persisted override for a server id. */
export async function clearMcpOverride(serverId: string): Promise<void> {
  await localStore.removeItem(overrideKey(serverId));
  _overrideCache.delete(serverId);
}

/**
 * Apply a server's override to a registry entry. The override wins for
 * any field it sets; the registry provides the base.
 */
export function applyMcpOverride(
  base: MCPServerConfig,
  override: McpServerOverride | null,
): MCPServerConfig {
  if (!override) return base;
  return { ...base, ...override };
}

// ── in-memory sync cache ─────────────────────────────────────────────────
//
// The renderer-side `mcpRegistry` is a singleton with synchronous
// `getServerById()` lookups. The override layer needs to feed those
// lookups without turning the registry async. We mirror the persisted
// overrides in a module-level Map; `setMcpOverride` updates both layers.
//
// On cold start, the cache is empty; consumers see the registry defaults
// until the form hydrates and saves. That's acceptable because the
// registry defaults are usable — only user customizations need the cache.

const _overrideCache = new Map<string, McpServerOverride>();

/** Synchronously read the override for a server id (used by the registry). */
export function getMcpOverrideSync(serverId: string): McpServerOverride | null {
  return _overrideCache.get(serverId) ?? null;
}

/** Hydrate the in-memory cache (e.g. on app startup). */
export async function hydrateOverrideCache(serverIds: string[]): Promise<void> {
  await Promise.all(
    serverIds.map(async (id) => {
      const v = await getMcpOverride(id);
      if (v) _overrideCache.set(id, v);
    }),
  );
}