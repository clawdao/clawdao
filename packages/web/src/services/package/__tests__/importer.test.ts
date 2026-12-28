/**
 * Tests for package importer
 *
 * Coverage:
 *   - importPackage: reads file, validates, and installs a valid package
 *   - importPackage: returns error on missing file
 *   - importPackage: returns error on invalid JSON
 *   - importPackage: returns error on validation failure
 *   - importPackage: detects conflicts
 *   - importPackageFromUrl: fetches from URL, validates, and installs
 *   - importPackageFromUrl: returns error on HTTP failure
 *   - importPackageFromUrl: returns error on network error
 *   - Type-specific install paths are invoked correctly
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { importPackage, importPackageFromUrl } from '../importer';
import * as tauri from '../../tauri';
import * as store from '../../store';
import * as registry from '../../mcp/registry';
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

// ── Mocks ────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(store.localStore, 'getItem').mockResolvedValue(null);
  vi.spyOn(store.localStore, 'setItem').mockResolvedValue(undefined);
});

describe('importPackage', () => {
  it('reads, validates, and installs a valid skill package', async () => {
    vi.spyOn(tauri, 'invoke').mockImplementation(async (cmd: string) => {
      if (cmd === 'read_text_file') return JSON.stringify(validSkillPackage);
      if (cmd === 'ensure_user_skills_dir') return '/home/user/.clawdao';
      if (cmd === 'write_text_file') return undefined;
      if (cmd === 'load_user_skills') return [];
      return undefined;
    });

    const result = await importPackage('/tmp/weather.clawdao-package');
    expect(result.success).toBe(true);
    expect(result.packageName).toBe('weather');
    expect(result.type).toBe('skill');
  });

  it('reads, validates, and installs a valid MCP package', async () => {
    vi.spyOn(tauri, 'invoke').mockImplementation(async (cmd: string) => {
      if (cmd === 'read_text_file') return JSON.stringify(validMcpPackage);
      return undefined;
    });

    // Stub addEnterpriseServer to avoid actual registry mutation
    vi.spyOn(registry.mcpRegistry, 'addEnterpriseServer').mockResolvedValue({} as any);
    vi.spyOn(registry.mcpRegistry, 'getAllServers').mockReturnValue([]);

    const result = await importPackage('/tmp/mcp-server.clawdao-package');
    expect(result.success).toBe(true);
    expect(result.packageName).toBe('Filesystem Server');
    expect(result.type).toBe('mcp');
    expect(registry.mcpRegistry.addEnterpriseServer).toHaveBeenCalledTimes(1);
  });

  it('returns error on file read failure', async () => {
    vi.spyOn(tauri, 'invoke').mockRejectedValue(new Error('File not found'));

    const result = await importPackage('/tmp/nonexistent.clawdao-package');
    expect(result.success).toBe(false);
    expect(result.errors?.[0]).toContain('read file');
  });

  it('returns error on invalid JSON', async () => {
    vi.spyOn(tauri, 'invoke').mockResolvedValue('{invalid json}');

    const result = await importPackage('/tmp/bad.clawdao-package');
    expect(result.success).toBe(false);
    expect(result.errors?.[0]).toContain('Invalid JSON');
  });

  it('returns error on validation failure', async () => {
    vi.spyOn(tauri, 'invoke').mockResolvedValue(JSON.stringify({ manifest: {}, content: {} }));

    const result = await importPackage('/tmp/invalid.clawdao-package');
    expect(result.success).toBe(false);
    expect(result.errors?.length).toBeGreaterThan(0);
  });

  it('detects skill conflict and returns conflict result', async () => {
    vi.spyOn(tauri, 'invoke').mockImplementation(async (cmd: string) => {
      if (cmd === 'read_text_file') return JSON.stringify(validSkillPackage);
      if (cmd === 'load_user_skills') {
        return [{ id: 'weather', path: '/x/weather.md', modifiedAt: '', size: 100, content: '' }];
      }
      return undefined;
    });

    const result = await importPackage('/tmp/weather.clawdao-package');
    expect(result.success).toBe(false);
    expect(result.conflict).toBe(true);
    expect(result.errors?.[0]).toContain('conflict');
  });

  it('skips conflict check when skipConflictCheck is true', async () => {
    vi.spyOn(tauri, 'invoke').mockImplementation(async (cmd: string) => {
      if (cmd === 'read_text_file') return JSON.stringify(validSkillPackage);
      if (cmd === 'load_user_skills') {
        return [{ id: 'weather', path: '/x/weather.md', modifiedAt: '', size: 100, content: '' }];
      }
      if (cmd === 'ensure_user_skills_dir') return '/home/user/.clawdao';
      if (cmd === 'write_text_file') return undefined;
      return undefined;
    });

    const result = await importPackage('/tmp/weather.clawdao-package', true);
    expect(result.success).toBe(true);
  });

  it('handles installation failure gracefully', async () => {
    vi.spyOn(tauri, 'invoke').mockImplementation(async (cmd: string) => {
      if (cmd === 'read_text_file') return JSON.stringify(validSkillPackage);
      if (cmd === 'load_user_skills') return [];
      if (cmd === 'ensure_user_skills_dir') return '/home/user/.clawdao';
      if (cmd === 'write_text_file') throw new Error('Disk full');
      return undefined;
    });

    const result = await importPackage('/tmp/weather.clawdao-package');
    expect(result.success).toBe(false);
    expect(result.errors?.[0]).toContain('Installation failed');
  });
});

describe('importPackageFromUrl', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  it('fetches, validates, and installs a valid package from URL', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(JSON.stringify(validSkillPackage)),
    });
    vi.stubGlobal('fetch', mockFetch);

    vi.spyOn(tauri, 'invoke').mockImplementation(async (cmd: string) => {
      if (cmd === 'load_user_skills') return [];
      if (cmd === 'ensure_user_skills_dir') return '/home/user/.clawdao';
      if (cmd === 'write_text_file') return undefined;
      return undefined;
    });

    const result = await importPackageFromUrl('https://example.com/weather.clawdao-package');
    expect(result.success).toBe(true);
    expect(result.packageName).toBe('weather');
    expect(result.type).toBe('skill');
    expect(mockFetch).toHaveBeenCalledWith('https://example.com/weather.clawdao-package');
  });

  it('returns error on HTTP failure', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      statusText: 'Not Found',
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await importPackageFromUrl('https://example.com/missing.clawdao-package');
    expect(result.success).toBe(false);
    expect(result.errors?.[0]).toContain('HTTP 404');
  });

  it('returns error on network error', async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error('Network request failed'));
    vi.stubGlobal('fetch', mockFetch);

    const result = await importPackageFromUrl('https://example.com/broken.clawdao-package');
    expect(result.success).toBe(false);
    expect(result.errors?.[0]).toContain('Network error');
  });

  it('returns error on invalid JSON from URL', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: () => Promise.resolve('not json at all'),
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await importPackageFromUrl('https://example.com/bad.clawdao-package');
    expect(result.success).toBe(false);
    expect(result.errors?.[0]).toContain('Invalid JSON');
  });

  it('installs a MCP package fetched from URL', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(JSON.stringify(validMcpPackage)),
    });
    vi.stubGlobal('fetch', mockFetch);

    vi.spyOn(registry.mcpRegistry, 'addEnterpriseServer').mockResolvedValue({} as any);
    vi.spyOn(registry.mcpRegistry, 'getAllServers').mockReturnValue([]);

    const result = await importPackageFromUrl('https://example.com/mcp-server.clawdao-package');
    expect(result.success).toBe(true);
    expect(result.type).toBe('mcp');
  });
});

describe('installProfilePackage', () => {
  it('stores profile data to localStore', async () => {
    const setItemSpy = vi.spyOn(store.localStore, 'setItem').mockResolvedValue(undefined);

    vi.spyOn(tauri, 'invoke').mockImplementation(async (cmd: string) => {
      if (cmd === 'read_text_file') return JSON.stringify(validProfilePackage);
      return undefined;
    });

    const result = await importPackage('/tmp/profile.clawdao-package');
    expect(result.success).toBe(true);
    expect(result.type).toBe('profile');

    // localStore.setItem should have been called with 'imported_profiles'
    const setItemCall = setItemSpy.mock.calls.find(([key]) => key === 'imported_profiles');
    expect(setItemCall).toBeDefined();
    const profiles = setItemCall![1] as Array<{ name: string }>;
    expect(profiles[0].name).toBe('Senior Developer');
  });
});
