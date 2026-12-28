/**
 * clawdao-package format types
 *
 * Sub-Plan F-2 U11 — unified package format for sharing
 * skills, MCP servers, prompts, and employee profiles.
 *
 * Each package is a `.clawdao-package` file (JSON) containing
 * a manifest and a type-specific content payload.
 */

export type PackageType = 'skill' | 'mcp' | 'prompt' | 'profile';

export interface PackageManifest {
  formatVersion: number;
  type: PackageType;
  id: string;
  name: string;
  description: string;
  version: string;
  author?: string;
  dependencies?: string[];
}

export interface SkillPackageContent {
  frontmatter: { name: string; description: string; parameters?: string };
  body: string;
}

export interface McpPackageContent {
  transportType: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  auth?: { type: string; [k: string]: unknown };
}

export interface PromptPackageContent {
  template: string;
  variables: string[];
  category?: string;
}

export interface ProfilePackageContent {
  systemPrompt?: string;
  personality?: string;
  skills?: string[];
  tools?: string[];
  mcpServers?: string[];
}

export interface ClawdaoPackage {
  manifest: PackageManifest;
  content:
    | SkillPackageContent
    | McpPackageContent
    | PromptPackageContent
    | ProfilePackageContent;
}

export interface ImportResult {
  success: boolean;
  packageName: string;
  type: PackageType;
  errors?: string[];
  warnings?: string[];
  conflict?: boolean;
  /** The full package manifest, populated on successful import. */
  manifest?: PackageManifest;
}
