/**
 * Registry Loader Service
 * Dynamically loads Agent manifests from YAML files at runtime.
 */
import yaml from 'js-yaml';
import type { AgentConfig } from '@clawdao/shared-types';

export interface AgentManifest {
  apiVersion: string;
  kind: 'Agent';
  metadata: {
    name: string;
    displayName: string;
    description: string;
    icon?: string;
    version: string;
    author: string;
    tags: string[];
  };
  spec: {
    type: string;
    detect?: {
      commands?: string[];
      paths?: string[];
      envVars?: string[];
    };
    install?: {
      macos?: string;
      linux?: string;
      windows?: string;
    };
    runtime?: {
      startCommand?: string;
      healthCheck?: {
        http?: string;
        interval?: string;
      };
      env?: Array<{ name: string; value?: string; valueFrom?: string }>;
    };
  };
}

/**
 * Load all agent manifests from the registry directory.
 * In Tauri, this reads from the bundled assets or user data directory.
 */
export async function loadRegistry(options?: { includeInternal?: boolean }): Promise<AgentConfig[]> {
  const configs: AgentConfig[] = [];
  const includeInternal = options?.includeInternal ?? false;

  try {
    // Try to load from the app's public/registry directory first
    const response = await fetch('/registry/agents/index.json');
    if (response.ok) {
      const index = await response.json() as { agents: string[]; internal?: string[] };
      for (const file of index.agents) {
        try {
          const manifest = await loadManifest(`/registry/agents/${file}`);
          if (manifest) configs.push(manifestToConfig(manifest));
        } catch (e) {
          console.warn(`[Registry] Failed to load ${file}:`, e);
        }
      }
      // Load internal agents only if explicitly requested
      if (includeInternal && index.internal) {
        for (const file of index.internal) {
          try {
            const manifest = await loadManifest(`/registry/agents/${file}`);
            if (manifest) configs.push(manifestToConfig(manifest));
          } catch (e) {
            console.warn(`[Registry] Failed to load internal ${file}:`, e);
          }
        }
      }
      return configs;
    }
  } catch {
    // index.json not found, fall back to loading known files
  }

  // Fallback: load known agent manifests directly
  const knownAgents: string[] = ['opencode.yml'];
  if (includeInternal) knownAgents.push('pi.yml');
  for (const file of knownAgents) {
    try {
      const manifest = await loadManifest(`/registry/agents/${file}`);
      if (manifest) configs.push(manifestToConfig(manifest));
    } catch (e) {
      console.warn(`[Registry] Failed to load ${file}:`, e);
    }
  }

  return configs;
}

/**
 * Load only internal (system) agents.
 */
export async function loadInternalAgents(): Promise<AgentConfig[]> {
  return loadRegistry({ includeInternal: true }).then(
    (all) => all.filter((a) => a.tags.includes('internal'))
  );
}

async function loadManifest(url: string): Promise<AgentManifest | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const text = await response.text();
    return yaml.load(text) as AgentManifest;
  } catch (e) {
    console.warn(`[Registry] Failed to fetch ${url}:`, e);
    return null;
  }
}

export function manifestToConfig(manifest: AgentManifest): AgentConfig {
  return {
    id: manifest.metadata.name,
    name: manifest.metadata.name,
    displayName: manifest.metadata.displayName,
    description: manifest.metadata.description,
    icon: manifest.metadata.icon,
    version: manifest.metadata.version,
    author: manifest.metadata.author,
    tags: manifest.metadata.tags,
    // v1.0.6: pass through the spec field so adapter registry can
    // resolve which adapter class to instantiate.
    spec: manifest.spec,
  };
}

/**
 * Parse a single YAML manifest string.
 */
export function parseManifest(yamlText: string): AgentManifest | null {
  try {
    return yaml.load(yamlText) as AgentManifest;
  } catch {
    return null;
  }
}

/**
 * Validate a manifest structure.
 */
export function validateManifest(manifest: unknown): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const m = manifest as any;

  if (!m?.apiVersion) errors.push('Missing apiVersion');
  if (m?.kind !== 'Agent') errors.push('kind must be "Agent"');
  if (!m?.metadata?.name) errors.push('Missing metadata.name');
  if (!m?.metadata?.displayName) errors.push('Missing metadata.displayName');
  if (!m?.spec?.type) errors.push('Missing spec.type');

  return { valid: errors.length === 0, errors };
}
