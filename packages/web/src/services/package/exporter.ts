/**
 * clawdao-package exporter
 *
 * Builds `.clawdao-package` payloads from existing app data
 * (skill files, MCP server config, employee profiles) and
 * writes them to disk.
 */

import { invoke } from '../tauri';
import { parseSkillMd } from '../skillMdLoader';
import { mcpRegistry } from '../mcp/registry';
import { EmployeeManager } from '../../employees/employee-manager';
import { v4 as uuidv4 } from 'uuid';
import type {
  ClawdaoPackage,
  PackageManifest,
  SkillPackageContent,
  McpPackageContent,
  ProfilePackageContent,
} from './types';

// ── Helpers ──────────────────────────────────────────────────────────────────

function buildManifest(
  type: ClawdaoPackage['manifest']['type'],
  id: string,
  name: string,
  description: string,
  author?: string,
): PackageManifest {
  return {
    formatVersion: 1,
    type,
    id,
    name,
    description,
    version: '1.0.0',
    ...(author ? { author } : {}),
  };
}

function extractSkillContent(fullContent: string): SkillPackageContent {
  const parsed = parseSkillMd(fullContent);
  if (!parsed) {
    throw new Error('Failed to parse SKILL.md content — invalid or missing frontmatter');
  }
  return {
    frontmatter: {
      name: parsed.name,
      description: parsed.tool.description?.split('\n\nInstructions:\n')[0] ?? parsed.tool.description ?? '',
      parameters: (parsed.tool as Record<string, unknown>).rawParameters as string | undefined,
    },
    body: parsed.body,
  };
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Build a clawdao-package from a SKILL.md file.
 *
 * @param name - The skill file name (without path or extension) to load.
 * @param content - The full raw content of the SKILL.md file.
 * @param author - Optional author string to include in the manifest.
 */
export function exportSkillPackage(
  name: string,
  content: string,
  author?: string,
): ClawdaoPackage {
  const skillContent = extractSkillContent(content);
  const id = `skill-${uuidv4().slice(0, 8)}`;

  return {
    manifest: buildManifest('skill', id, name, skillContent.frontmatter.description, author),
    content: skillContent,
  };
}

/**
 * Build a clawdao-package from an MCP server configuration.
 *
 * @param serverId - The ID of the MCP server in the registry.
 * @param author - Optional author string.
 */
export async function exportMcpPackage(
  serverId: string,
  author?: string,
): Promise<ClawdaoPackage> {
  const server = mcpRegistry.getServerById(serverId);
  if (!server) {
    throw new Error(`MCP server "${serverId}" not found in registry`);
  }

  // Collect env vars — both required and optional keys with their
  // runtime-resolved values (if available).
  const env: Record<string, string> = {};
  for (const key of server.requiredEnvKeys ?? []) {
    // We emit the key name as a placeholder since we cannot resolve runtime
    // environment variables here. The importer/packager will prompt for these.
    env[key] = `\${${key}}`;
  }
  for (const key of server.optionalEnvKeys ?? []) {
    if (!(key in env)) {
      env[key] = `\${${key}}`;
    }
  }

  const mcpContent: McpPackageContent = {
    transportType: server.transportType,
    command: server.command ?? server.url ?? '',
    args: server.defaultArgs,
    env: Object.keys(env).length > 0 ? env : undefined,
    auth:
      server.authType !== 'none'
        ? {
            type: server.authType,
            ...(server.headers ? { headers: server.headers } : {}),
            ...(server.oauthConfig ? { oauthConfig: server.oauthConfig } : {}),
          }
        : undefined,
  };

  const id = `mcp-${uuidv4().slice(0, 8)}`;

  return {
    manifest: buildManifest('mcp', id, server.name, server.description, author),
    content: mcpContent,
  };
}

/**
 * Build a clawdao-package from an employee profile.
 *
 * @param employeeId - The ID of the employee.
 * @param author - Optional author string.
 */
export async function exportProfilePackage(
  employeeId: string,
  author?: string,
): Promise<ClawdaoPackage> {
  const employee = await EmployeeManager.get(employeeId);

  const profileContent: ProfilePackageContent = {
    systemPrompt: employee.systemPrompt,
    personality: employee.personality,
    skills: employee.skills,
    tools: employee.tools,
    mcpServers: employee.mcpServers,
  };

  // Strip undefined fields to keep the package clean
  for (const key of Object.keys(profileContent) as (keyof ProfilePackageContent)[]) {
    if (profileContent[key] === undefined) {
      delete profileContent[key];
    }
  }

  const id = `profile-${uuidv4().slice(0, 8)}`;

  return {
    manifest: buildManifest('profile', id, employee.name, employee.description ?? employee.name, author),
    content: profileContent,
  };
}

/**
 * Serialise a package to JSON and write it to the filesystem via Tauri.
 *
 * @param pkg - The package to save.
 * @param filePath - The absolute or relative filesystem path.
 */
export async function savePackage(pkg: ClawdaoPackage, filePath: string): Promise<void> {
  const json = JSON.stringify(pkg, null, 2);
  await invoke('write_text_file', { path: filePath, contents: json });
}
