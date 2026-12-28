/**
 * adapterRegistry.ts — v1.0.6 Adapter dynamic registration
 *
 * Provides a `spec.type` → Adapter class mapping registry. The 3 hard-coded
 * adapters (pi / opencode / mcp) are still singleton exports, but they
 * are now registered through this factory so YAML manifests can declare
 * which adapter to instantiate via `spec.adapter` or `spec.type`.
 *
 * ## Why a registry?
 *
 * Per v1.0.6 (docs/plans/v1/01-core-convergence.md):
 * - hardcoded Adapters → registry-driven
 * - YAML manifest `spec` field passed through (no longer dropped)
 * - Third-party adapters can be registered at runtime via `registerAdapter()`
 *
 * ## Usage
 *
 * Built-in adapters are registered automatically on module load.
 * External code (e.g., a plugin) can register new adapters:
 *
 * ```ts
 * import { registerAdapter, type AdapterDescriptor } from './adapterRegistry'
 *
 * const myAdapter: AdapterDescriptor = {
 *   type: 'my-adapter',
 *   factory: () => import('./myAdapter').then(m => new m.MyAdapter()),
 *   displayName: 'My Adapter',
 * }
 *
 * registerAdapter(myAdapter)
 * ```
 *
 * To instantiate from a manifest:
 *
 * ```ts
 * import { instantiateAdapter } from './adapterRegistry'
 *
 * const config: AgentConfig = loadFromYaml(...)
 * const adapter = await instantiateAdapter(config)
 * ```
 */

import type { AgentConfig } from '@clawdao/shared-types';
import type { BaseAgentAdapter } from './base';
import type { AgentAdapter } from '@clawdao/shared-types';
import { employeeAdapter } from './employeeAdapter';
import { opencodeAdapter } from './opencode';
import { mcpAdapter } from './mcp';

/** Union of all adapter types that the registry can return. */
export type AnyAdapter = BaseAgentAdapter | AgentAdapter;

export interface AdapterDescriptor {
  /** Unique type identifier (matches `spec.type` in YAML). */
  type: string;
  /** Factory: lazy-load the adapter class. */
  factory: () => Promise<AnyAdapter>;
  /** Human-readable display name. */
  displayName: string;
  /** Optional: what this adapter is good for (used in UI hints). */
  description?: string;
}

const registry = new Map<string, AdapterDescriptor>();

/** Register an adapter descriptor. Idempotent (replaces existing). */
export function registerAdapter(descriptor: AdapterDescriptor): void {
  registry.set(descriptor.type, descriptor);
}

/** Unregister an adapter (mainly for tests). */
export function unregisterAdapter(type: string): boolean {
  return registry.delete(type);
}

/** Get all registered adapter types. */
export function listAdapterTypes(): string[] {
  return Array.from(registry.keys());
}

/** Get an adapter descriptor by type. */
export function getAdapterDescriptor(type: string): AdapterDescriptor | undefined {
  return registry.get(type);
}

/**
 * Instantiate an adapter from an AgentConfig.
 *
 * Resolution order:
 * 1. `config.spec?.adapter` (explicit override)
 * 2. `config.spec?.type` (manifest-driven)
 * 3. `config.id` (fallback for legacy configs)
 * 4. `pi` (default for safety)
 *
 * Throws if the resolved type is not registered.
 */
export async function instantiateAdapter(config: AgentConfig): Promise<AnyAdapter> {
  const type = resolveAdapterType(config);
  const descriptor = registry.get(type);
  if (!descriptor) {
    throw new Error(
      `No adapter registered for type "${type}". ` +
        `Registered types: ${listAdapterTypes().join(', ')}`
    );
  }
  return descriptor.factory();
}

/** Resolve which adapter type to use for a given config. */
export function resolveAdapterType(config: AgentConfig): string {
  const spec = config.spec;
  if (spec?.adapter) return spec.adapter;
  if (spec?.type) return spec.type;
  // Fall back to legacy: id-based dispatch
  switch (config.id) {
    case 'pi':
    case 'opencode':
    case 'mcp':
      return config.id;
    default:
      // Last-resort: default to pi (the most general)
      return 'pi';
  }
}

// ── Built-in adapter registration ────────────────────────────────────
//
// Built-in adapters are singletons (already instantiated in their
// respective modules), so the factory returns the singleton directly.
// This is intentional: the existing adapter modules are self-contained
// and don't need lazy loading for their first instance.

registerAdapter({
  type: 'pi',
  factory: async () => employeeAdapter,
  displayName: 'Pi',
  description: 'Local AI Agent with memory, tools, and conversation',
});

registerAdapter({
  type: 'opencode',
  factory: async () => opencodeAdapter,
  displayName: 'OpenCode',
  description: 'OpenCode AI coding assistant',
});

registerAdapter({
  type: 'mcp',
  factory: async () => mcpAdapter,
  displayName: 'MCP',
  description: 'Model Context Protocol server adapter',
});
