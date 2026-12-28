/**
 * clawdao-package importer
 *
 * Reads `.clawdao-package` files (from disk or URL), validates them
 * against the TypeBox schema, checks for conflicts with existing data,
 * and installs each package type into the appropriate system location.
 */

import { invoke } from '../tauri';
import { localStore } from '../store';
import { validatePackage } from './schema';
import { mcpRegistry } from '../mcp/registry';
import type {
  ClawdaoPackage,
  PackageType,
  ImportResult,
  SkillPackageContent,
  McpPackageContent,
  PromptPackageContent,
  ProfilePackageContent,
} from './types';

// ── Store keys for prompts and profiles ─────────────────────────────────────

const IMPORTED_PROMPTS_KEY = 'imported_prompts';
const IMPORTED_PROFILES_KEY = 'imported_profiles';

// ── Helper: reconstruct SKILL.md from a skill package ───────────────────────

function skillPackageToMarkdown(pkg: ClawdaoPackage): string {
  const content = pkg.content as SkillPackageContent;
  const params = content.frontmatter.parameters
    ? `\nparameters: |\n  ${content.frontmatter.parameters.replace(/\n/g, '\n  ')}`
    : '';

  return [
    '---',
    `name: ${content.frontmatter.name}`,
    `description: ${content.frontmatter.description}`,
    params,
    '---',
    '',
    content.body,
  ]
    .filter(Boolean)
    .join('\n');
}

// ── Conflict detection helpers ───────────────────────────────────────────────

async function checkSkillConflict(
  name: string,
): Promise<boolean> {
  try {
    const existing = await invoke<string[]>('load_user_skills', { dir: null });
    if (Array.isArray(existing)) {
      return existing.some(
        (f: unknown) =>
          typeof f === 'object' &&
          f !== null &&
          (f as Record<string, unknown>).id === name,
      );
    }
  } catch {
    // If the Tauri command isn't available (e.g. tests), treat as no conflict.
  }
  return false;
}

async function checkMcpConflict(
  name: string,
): Promise<boolean> {
  const all = mcpRegistry.getAllServers();
  return all.some(
    (s) => s.name === name || s.id === name,
  );
}

async function checkPromptConflict(
  name: string,
): Promise<boolean> {
  const prompts = await localStore.getItem<Array<{ name: string }>>(IMPORTED_PROMPTS_KEY);
  return (prompts ?? []).some((p) => p.name === name);
}

async function checkProfileConflict(
  name: string,
): Promise<boolean> {
  const profiles = await localStore.getItem<Array<{ name: string }>>(IMPORTED_PROFILES_KEY);
  return (profiles ?? []).some((p) => p.name === name);
}

// ── Installation helpers ─────────────────────────────────────────────────────

async function installSkillPackage(
  pkg: ClawdaoPackage,
): Promise<void> {
  const content = pkg.content as SkillPackageContent;
  const markdown = skillPackageToMarkdown(pkg);
  const fileName = `${content.frontmatter.name}.md`;

  // Ensure the skills directory exists, then write the file.
  await invoke<string>('ensure_user_skills_dir', { dir: null });
  await invoke('write_text_file', {
    path: `~/.clawdao/skills/${fileName}`,
    contents: markdown,
  });
}

async function installMcpPackage(
  pkg: ClawdaoPackage,
): Promise<void> {
  const content = pkg.content as McpPackageContent;

  // Map the package content to the MCPServerConfig shape expected by the registry.
  await mcpRegistry.addEnterpriseServer({
    name: pkg.manifest.name,
    name_en: pkg.manifest.name,
    description: pkg.manifest.description,
    category: 'enterprise',
    transportType: content.transportType as 'stdio' | 'http' | 'streamable_http',
    command: content.transportType === 'stdio' ? content.command : undefined,
    defaultArgs: content.args,
    url: content.transportType !== 'stdio' ? content.command : undefined,
    authType: content.auth?.type as 'none' | 'api_key' | 'oauth' | 'bearer_token' ?? 'none',
    requiredEnvKeys: content.env ? Object.keys(content.env) : [],
    optionalEnvKeys: [],
    enabled: true,
  });
}

async function installPromptPackage(
  pkg: ClawdaoPackage,
): Promise<void> {
  const content = pkg.content as PromptPackageContent;
  const existing = await localStore.getItem<unknown[]>(IMPORTED_PROMPTS_KEY) ?? [];
  existing.push({
    name: pkg.manifest.name,
    description: pkg.manifest.description,
    ...content,
  });
  await localStore.setItem(IMPORTED_PROMPTS_KEY, existing);
}

async function installProfilePackage(
  pkg: ClawdaoPackage,
): Promise<void> {
  const content = pkg.content as ProfilePackageContent;
  const existing = await localStore.getItem<unknown[]>(IMPORTED_PROFILES_KEY) ?? [];
  existing.push({
    name: pkg.manifest.name,
    description: pkg.manifest.description,
    ...content,
  });
  await localStore.setItem(IMPORTED_PROFILES_KEY, existing);
}

// ── Orchestrator ─────────────────────────────────────────────────────────────

/**
 * Install a validated clawdao-package into the system.
 * Handles type-specific installation (skills → ~/.clawdao/skills/, MCP → registry,
 * prompt/profile → localStore).
 */
async function installPackage(
  pkg: ClawdaoPackage,
  skipConflictCheck = false,
): Promise<ImportResult> {
  const warnings: string[] = [];
  let conflict = false;

  if (!skipConflictCheck) {
    switch (pkg.manifest.type) {
      case 'skill':
        conflict = await checkSkillConflict(pkg.manifest.name);
        break;
      case 'mcp':
        conflict = await checkMcpConflict(pkg.manifest.name);
        break;
      case 'prompt':
        conflict = await checkPromptConflict(pkg.manifest.name);
        break;
      case 'profile':
        conflict = await checkProfileConflict(pkg.manifest.name);
        break;
    }
  }

  if (conflict) {
    return {
      success: false,
      packageName: pkg.manifest.name,
      type: pkg.manifest.type,
      errors: [`Package "${pkg.manifest.name}" conflicts with existing resource`],
      warnings,
      conflict: true,
    };
  }

  try {
    switch (pkg.manifest.type) {
      case 'skill':
        await installSkillPackage(pkg);
        break;
      case 'mcp':
        await installMcpPackage(pkg);
        break;
      case 'prompt':
        await installPromptPackage(pkg);
        break;
      case 'profile':
        await installProfilePackage(pkg);
        break;
    }

    return {
      success: true,
      packageName: pkg.manifest.name,
      type: pkg.manifest.type,
      manifest: pkg.manifest,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  } catch (err) {
    return {
      success: false,
      packageName: pkg.manifest.name,
      type: pkg.manifest.type,
      errors: [
        `Installation failed: ${err instanceof Error ? err.message : String(err)}`,
      ],
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Import a `.clawdao-package` file from the local filesystem.
 *
 * Steps:
 *  1. Read the file via Tauri invoke (`read_text_file`).
 *  2. Parse the JSON.
 *  3. Validate against the schema (`validatePackage`).
 *  4. Check for conflicts.
 *  5. Install the package content.
 *
 * @param filePath - Absolute path to the `.clawdao-package` file.
 * @param skipConflictCheck - If true, skip conflict detection and overwrite.
 */
export async function importPackage(
  filePath: string,
  skipConflictCheck = false,
): Promise<ImportResult> {
  // 1. Read file
  let raw: string;
  try {
    raw = await invoke<string>('read_text_file', { path: filePath });
  } catch (err) {
    return {
      success: false,
      packageName: '',
      type: 'skill',
      errors: [
        `Failed to read file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }

  // 2. Parse JSON
  let pkg: unknown;
  try {
    pkg = JSON.parse(raw);
  } catch (err) {
    return {
      success: false,
      packageName: '',
      type: 'skill',
      errors: [
        `Invalid JSON in package file: ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }

  // 3. Validate against schema
  const validation = validatePackage(pkg);
  if (!validation.valid) {
    return {
      success: false,
      packageName: (pkg as Record<string, unknown>)?.manifest?.['name'] as string ?? '',
      type: (pkg as Record<string, unknown>)?.manifest?.['type'] as PackageType ?? 'skill',
      errors: validation.errors,
    };
  }

  // 4. Install
  return installPackage(pkg as ClawdaoPackage, skipConflictCheck);
}

/**
 * Import a `.clawdao-package` from a remote URL.
 *
 * Steps:
 *  1. Fetch the package JSON from the URL.
 *  2. Validate against the schema.
 *  3. Check for conflicts.
 *  4. Install the package content.
 *
 * @param url - Remote URL pointing to a `.clawdao-package` JSON file.
 * @param skipConflictCheck - If true, skip conflict detection and overwrite.
 */
export async function importPackageFromUrl(
  url: string,
  skipConflictCheck = false,
): Promise<ImportResult> {
  // 1. Fetch from URL
  let raw: string;
  try {
    const response = await fetch(url);
    if (!response.ok) {
      return {
        success: false,
        packageName: '',
        type: 'skill',
        errors: [
          `Failed to fetch from URL "${url}": HTTP ${response.status} ${response.statusText}`,
        ],
      };
    }
    raw = await response.text();
  } catch (err) {
    return {
      success: false,
      packageName: '',
      type: 'skill',
      errors: [
        `Network error fetching "${url}": ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }

  // 2. Parse JSON
  let pkg: unknown;
  try {
    pkg = JSON.parse(raw);
  } catch (err) {
    return {
      success: false,
      packageName: '',
      type: 'skill',
      errors: [
        `Invalid JSON in package from URL: ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }

  // 3. Validate
  const validation = validatePackage(pkg);
  if (!validation.valid) {
    return {
      success: false,
      packageName: (pkg as Record<string, unknown>)?.manifest?.['name'] as string ?? '',
      type: (pkg as Record<string, unknown>)?.manifest?.['type'] as PackageType ?? 'skill',
      errors: validation.errors,
    };
  }

  // 4. Install
  return installPackage(pkg as ClawdaoPackage, skipConflictCheck);
}
