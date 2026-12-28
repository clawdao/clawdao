/**
 * Tests for package exporter
 *
 * Coverage:
 *   - exportSkillPackage: builds correct package from SKILL.md content
 *   - exportSkillPackage: throws on invalid content
 *   - exportMcpPackage: builds correct package from MCP server registry
 *   - exportMcpPackage: throws on unknown server ID
 *   - exportProfilePackage: builds correct package from employee data
 *   - exportProfilePackage: throws on missing employee
 *   - savePackage: serialises and writes via Tauri invoke
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { exportSkillPackage, exportMcpPackage, exportProfilePackage, savePackage } from '../exporter';
import * as skillMdLoader from '../../skillMdLoader';
import * as registry from '../../mcp/registry';
import * as employeeManager from '../../../employees/employee-manager';
import * as tauri from '../../tauri';

// ── Fixtures ─────────────────────────────────────────────────────────────────

const VALID_SKILL_MD = `---
name: weather
description: 查询天气
parameters: |
  {
    "type": "object",
    "properties": {
      "city": { "type": "string", "description": "城市名" }
    },
    "required": ["city"]
  }
---
你可以调用天气 API，返回 24h 预报。`;

const MCP_SERVER_FIXTURE = {
  id: 'mcp-filesystem',
  name: 'Filesystem Server',
  description: 'Access local files via MCP',
  category: 'developer' as const,
  transportType: 'stdio' as const,
  command: 'npx',
  defaultArgs: ['-y', '@modelcontextprotocol/server-filesystem'],
  authType: 'none' as const,
  requiredEnvKeys: ['HOME'],
  optionalEnvKeys: ['PATH'],
  type: 'system' as const,
  enabled: true,
};

const EMPLOYEE_FIXTURE = {
  id: 'emp-001',
  name: 'Senior Dev',
  role: 'member' as const,
  orgId: 'org-1',
  status: 'ready' as const,
  avatarType: 'none' as const,
  capabilities: [],
  knowledgeBaseIds: [],
  channels: [],
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-01T00:00:00Z',
  systemPrompt: 'You are a senior developer.',
  personality: 'Professional and thorough',
  skills: ['code-review', 'debugging'],
  tools: ['git', 'docker'],
  mcpServers: ['filesystem', 'github'],
  description: 'A senior developer employee profile',
};

// ── Mocks ────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('exportSkillPackage', () => {
  it('builds a valid skill package from SKILL.md content', () => {
    const pkg = exportSkillPackage('weather', VALID_SKILL_MD, 'test-user');

    expect(pkg.manifest.formatVersion).toBe(1);
    expect(pkg.manifest.type).toBe('skill');
    expect(pkg.manifest.id).toMatch(/^skill-/);
    expect(pkg.manifest.name).toBe('weather');
    expect(pkg.manifest.author).toBe('test-user');
    expect(pkg.manifest.version).toBe('1.0.0');

    const content = pkg.content as { frontmatter: { name: string }; body: string };
    expect(content.frontmatter.name).toBe('weather');
    expect(content.body).toContain('你可以调用天气 API');
  });

  it('builds a skill package without author', () => {
    const pkg = exportSkillPackage('weather', VALID_SKILL_MD);
    expect(pkg.manifest.author).toBeUndefined();
  });

  it('throws on invalid SKILL.md content', () => {
    const badContent = '# just a heading without frontmatter';
    expect(() => exportSkillPackage('bad', badContent)).toThrow();
  });
});

describe('exportMcpPackage', () => {
  it('builds a valid MCP package from the registry', async () => {
    vi.spyOn(registry.mcpRegistry, 'getServerById').mockReturnValue(MCP_SERVER_FIXTURE);

    const pkg = await exportMcpPackage('mcp-filesystem', 'test-user');

    expect(pkg.manifest.formatVersion).toBe(1);
    expect(pkg.manifest.type).toBe('mcp');
    expect(pkg.manifest.id).toMatch(/^mcp-/);
    expect(pkg.manifest.name).toBe('Filesystem Server');
    expect(pkg.manifest.author).toBe('test-user');

    const content = pkg.content as { transportType: string; command: string };
    expect(content.transportType).toBe('stdio');
    expect(content.command).toBe('npx');
    expect(content.args).toEqual(['-y', '@modelcontextprotocol/server-filesystem']);
  });

  it('sets auth field when authType is not "none"', async () => {
    const serverWithAuth = {
      ...MCP_SERVER_FIXTURE,
      authType: 'api_key' as const,
      headers: { 'X-API-Key': '${API_KEY}' },
    };
    vi.spyOn(registry.mcpRegistry, 'getServerById').mockReturnValue(serverWithAuth);

    const pkg = await exportMcpPackage('mcp-with-auth');
    const content = pkg.content as { auth?: { type: string } };
    expect(content.auth).toBeDefined();
    expect(content.auth?.type).toBe('api_key');
  });

  it('omits env field when no env keys are present', async () => {
    const serverNoEnv = { ...MCP_SERVER_FIXTURE, requiredEnvKeys: [], optionalEnvKeys: [] };
    vi.spyOn(registry.mcpRegistry, 'getServerById').mockReturnValue(serverNoEnv);

    const pkg = await exportMcpPackage('mcp-no-env');
    const content = pkg.content as { env?: Record<string, string> };
    expect(content.env).toBeUndefined();
  });

  it('throws on unknown server ID', async () => {
    vi.spyOn(registry.mcpRegistry, 'getServerById').mockReturnValue(undefined);

    await expect(exportMcpPackage('unknown-id')).rejects.toThrow('not found');
  });
});

describe('exportProfilePackage', () => {
  it('builds a valid profile package from an employee', async () => {
    vi.spyOn(employeeManager.EmployeeManager, 'get').mockResolvedValue(EMPLOYEE_FIXTURE as any);

    const pkg = await exportProfilePackage('emp-001', 'test-user');

    expect(pkg.manifest.formatVersion).toBe(1);
    expect(pkg.manifest.type).toBe('profile');
    expect(pkg.manifest.id).toMatch(/^profile-/);
    expect(pkg.manifest.name).toBe('Senior Dev');

    const content = pkg.content as { systemPrompt: string; skills: string[] };
    expect(content.systemPrompt).toBe('You are a senior developer.');
    expect(content.skills).toEqual(['code-review', 'debugging']);
    expect(content.mcpServers).toEqual(['filesystem', 'github']);
  });

  it('omits undefined profile fields from the package', async () => {
    const minimalEmployee = {
      ...EMPLOYEE_FIXTURE,
      systemPrompt: undefined,
      personality: undefined,
      skills: undefined,
      tools: undefined,
      mcpServers: undefined,
    };
    vi.spyOn(employeeManager.EmployeeManager, 'get').mockResolvedValue(minimalEmployee as any);

    const pkg = await exportProfilePackage('emp-minimal');
    const content = pkg.content as Record<string, unknown>;
    expect(Object.keys(content)).toHaveLength(0);
  });

  it('throws on missing employee', async () => {
    vi.spyOn(employeeManager.EmployeeManager, 'get').mockRejectedValue(new Error('Employee not found'));

    await expect(exportProfilePackage('nonexistent-id')).rejects.toThrow('Employee not found');
  });
});

describe('savePackage', () => {
  it('serialises to JSON and writes via Tauri invoke', async () => {
    const mockInvoke = vi.spyOn(tauri, 'invoke').mockResolvedValue(undefined);
    const pkg = exportSkillPackage('weather', VALID_SKILL_MD);

    await savePackage(pkg, '/tmp/test.clawdao-package');

    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith('write_text_file', {
      path: '/tmp/test.clawdao-package',
      contents: expect.any(String),
    });

    // Verify JSON output is parseable
    const jsonArg = mockInvoke.mock.calls[0][1]?.contents as string;
    const parsed = JSON.parse(jsonArg);
    expect(parsed.manifest.name).toBe('weather');
    expect(parsed.manifest.formatVersion).toBe(1);
  });
});
