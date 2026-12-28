/**
 * Tests for package schema validation
 *
 * Coverage:
 *   - Valid skill, MCP, prompt, profile packages pass validation
 *   - Missing manifest fields are caught
 *   - Wrong content type for a given manifest type is caught
 *   - Empty object fails
 *   - Null/undefined fails
 *   - Type guards (isSkillPackage, isMcpPackage, etc.) work correctly
 */

import { describe, it, expect } from 'vitest';
import { validatePackage, isSkillPackage, isMcpPackage, isPromptPackage, isProfilePackage } from '../schema';
import type { ClawdaoPackage } from '../types';

// ── Fixtures ─────────────────────────────────────────────────────────────────

const validSkillPackage: ClawdaoPackage = {
  manifest: {
    formatVersion: 1,
    type: 'skill',
    id: 'skill-abc123',
    name: 'weather',
    description: 'Queries weather by city name',
    version: '1.0.0',
    author: 'test-user',
  },
  content: {
    frontmatter: {
      name: 'weather',
      description: 'Queries weather by city name',
      parameters: '{\n  "type": "object",\n  "properties": {\n    "city": { "type": "string" }\n  }\n}',
    },
    body: 'Call the weather API and return the forecast.',
  },
};

const validMcpPackage: ClawdaoPackage = {
  manifest: {
    formatVersion: 1,
    type: 'mcp',
    id: 'mcp-def456',
    name: 'Filesystem Server',
    description: 'Access local files via MCP',
    version: '1.0.0',
  },
  content: {
    transportType: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem'],
    env: { HOME: '/home/user' },
  },
};

const validPromptPackage: ClawdaoPackage = {
  manifest: {
    formatVersion: 1,
    type: 'prompt',
    id: 'prompt-ghi789',
    name: 'Code Reviewer',
    description: 'Review pull requests for code quality',
    version: '1.0.0',
  },
  content: {
    template: 'Review the following code changes: {{diff}}',
    variables: ['diff'],
    category: 'development',
  },
};

const validProfilePackage: ClawdaoPackage = {
  manifest: {
    formatVersion: 1,
    type: 'profile',
    id: 'profile-jkl012',
    name: 'Senior Developer',
    description: 'A senior developer employee profile',
    version: '1.0.0',
  },
  content: {
    systemPrompt: 'You are a senior developer.',
    personality: 'Professional and thorough',
    skills: ['code-review', 'debugging'],
    tools: ['git', 'docker'],
    mcpServers: ['filesystem', 'github'],
  },
};

// ── Tests ────────────────────────────────────────────────────────────────────

describe('validatePackage', () => {
  it('validates a skill package', () => {
    const result = validatePackage(validSkillPackage);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('validates an MCP package', () => {
    const result = validatePackage(validMcpPackage);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('validates a prompt package', () => {
    const result = validatePackage(validPromptPackage);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('validates a profile package', () => {
    const result = validatePackage(validProfilePackage);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('rejects null input', () => {
    const result = validatePackage(null);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('rejects undefined input', () => {
    const result = validatePackage(undefined);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('rejects non-object input', () => {
    const result = validatePackage('not-a-package');
    expect(result.valid).toBe(false);
  });

  it('rejects empty object', () => {
    const result = validatePackage({});
    expect(result.valid).toBe(false);
  });

  it('rejects missing manifest', () => {
    const result = validatePackage({ content: {} });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain('manifest');
  });

  it('rejects missing content', () => {
    const result = validatePackage({
      manifest: { formatVersion: 1, type: 'skill', id: 'x', name: 'x', description: 'x', version: '1.0.0' },
    });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain('content');
  });

  it('rejects invalid formatVersion', () => {
    const result = validatePackage({
      ...validSkillPackage,
      manifest: { ...validSkillPackage.manifest, formatVersion: 99 },
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('formatVersion'))).toBe(true);
  });

  it('rejects invalid version string format', () => {
    const result = validatePackage({
      ...validSkillPackage,
      manifest: { ...validSkillPackage.manifest, version: 'bad-version' },
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('pattern'))).toBe(true);
  });

  it('rejects unknown package type', () => {
    const result = validatePackage({
      ...validSkillPackage,
      manifest: { ...validSkillPackage.manifest, type: 'widget' },
    });
    expect(result.valid).toBe(false);
  });

  it('rejects skill content with empty name', () => {
    const result = validatePackage({
      ...validSkillPackage,
      content: {
        frontmatter: { name: '', description: 'desc' },
        body: 'body',
      },
    });
    expect(result.valid).toBe(false);
  });

  it('rejects MCP content with empty transportType', () => {
    const result = validatePackage({
      ...validMcpPackage,
      content: { transportType: '', command: 'test' },
    });
    expect(result.valid).toBe(false);
  });

  it('rejects prompt content with empty template', () => {
    const result = validatePackage({
      ...validPromptPackage,
      content: { template: '', variables: ['x'] },
    });
    expect(result.valid).toBe(false);
  });

  it('rejects profile package with missing content', () => {
    const result = validatePackage({
      ...validProfilePackage,
      content: null,
    });
    expect(result.valid).toBe(false);
  });

  it('accepts skill package without parameters field', () => {
    const result = validatePackage({
      ...validSkillPackage,
      content: {
        frontmatter: { name: 'simple', description: 'A simple skill' },
        body: 'Do the thing.',
      },
    });
    expect(result.valid).toBe(true);
  });

  it('accepts MCP package without optional fields', () => {
    const result = validatePackage({
      manifest: {
        formatVersion: 1,
        type: 'mcp',
        id: 'mcp-minimal',
        name: 'Minimal Server',
        description: 'Minimal MCP server',
        version: '1.0.0',
      },
      content: {
        transportType: 'http',
        command: 'http://localhost:8080',
      },
    });
    expect(result.valid).toBe(true);
  });

  it('accepts profile package with only systemPrompt', () => {
    const result = validatePackage({
      manifest: {
        formatVersion: 1,
        type: 'profile',
        id: 'profile-minimal',
        name: 'Minimal Profile',
        description: 'A minimal employee profile',
        version: '1.0.0',
      },
      content: {
        systemPrompt: 'You are a helpful assistant.',
      },
    });
    expect(result.valid).toBe(true);
  });

  it('rejects invalid type in manifest type field', () => {
    const result = validatePackage({
      ...validSkillPackage,
      manifest: { ...validSkillPackage.manifest, type: 'invalid-type' as 'skill' },
    });
    expect(result.valid).toBe(false);
  });
});

describe('type guards', () => {
  it('isSkillPackage', () => {
    expect(isSkillPackage(validSkillPackage)).toBe(true);
    expect(isSkillPackage(validMcpPackage)).toBe(false);
  });

  it('isMcpPackage', () => {
    expect(isMcpPackage(validMcpPackage)).toBe(true);
    expect(isMcpPackage(validSkillPackage)).toBe(false);
  });

  it('isPromptPackage', () => {
    expect(isPromptPackage(validPromptPackage)).toBe(true);
    expect(isPromptPackage(validSkillPackage)).toBe(false);
  });

  it('isProfilePackage', () => {
    expect(isProfilePackage(validProfilePackage)).toBe(true);
    expect(isProfilePackage(validSkillPackage)).toBe(false);
  });
});
