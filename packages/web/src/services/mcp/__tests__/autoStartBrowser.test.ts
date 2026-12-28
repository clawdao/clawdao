/**
 * Tests for services/mcp/autoStartBrowser.ts (v1.0.27-pi)
 *
 * Contracts:
 *   1. ensureBrowserMcpServersEnabled() flips renderer enabled=true on
 *      every browser-class MCP server (playwright, chrome-devtools).
 *   2. pushMcpEnvToSidecar is called for each (renderer → sidecar env
 *      mirror).
 *   3. On push failure, the in-memory enabled flag is rolled back.
 *   4. /api/mcp/reload is fired **per browser server** (targeted, awaited)
 *      so supply is verified even when nothing changed (v1.0.39).
 *   5. Supply verification still runs when all servers were already enabled
 *      (「已 enabled 但进程早已死掉」正是用户报「开了没反应」的形态).
 *   6. Already-enabled servers are not re-flipped (idempotent).
 *   7. Unknown server ids in BROWSER_MCP_SERVER_IDS that aren't in
 *      the registry are silently skipped.
 *   8. v1.0.39: spawn failure (failedDetails) / HTTP error / missing server
 *      in reload reply ⇒ supplyReady=false + supplyErrors（不再静默失效）;
 *      enabled flags are NOT rolled back on supply failure.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockGetServerById, mockUpdateServerEnabled, mockPushMcpEnv, mockFetchWithAuth } = vi.hoisted(
  () => ({
    mockGetServerById: vi.fn(),
    mockUpdateServerEnabled: vi.fn(),
    mockPushMcpEnv: vi.fn(),
    mockFetchWithAuth: vi.fn(),
  }),
);

vi.mock('../registry', () => ({
  mcpRegistry: {
    getServerById: mockGetServerById,
    updateServerEnabled: mockUpdateServerEnabled,
  },
}));

vi.mock('../envSync', () => ({
  pushMcpEnvToSidecar: mockPushMcpEnv,
}));

vi.mock('../../http/gatewayService', () => ({
  fetchWithAuth: mockFetchWithAuth,
  getGatewayUrl: () => 'http://127.0.0.1:18790',
}));

import { ensureBrowserMcpServersEnabled, BROWSER_MCP_SERVER_IDS } from '../autoStartBrowser';

const fakePlaywright = { id: 'playwright', enabled: false, headers: { X: 'y' } };
const fakeChrome = { id: 'chrome-devtools', enabled: false, headers: {} };

beforeEach(() => {
  mockGetServerById.mockReset();
  mockUpdateServerEnabled.mockReset();
  mockPushMcpEnv.mockReset();
  mockFetchWithAuth.mockReset();

  mockGetServerById.mockImplementation((id: string) => {
    if (id === 'playwright') return fakePlaywright;
    if (id === 'chrome-devtools') return fakeChrome;
    return undefined;
  });
  // Make headers mutable per test.
  fakePlaywright.enabled = false;
  fakeChrome.enabled = false;

  mockPushMcpEnv.mockResolvedValue({ ok: true, count: 0 });
  mockFetchWithAuth.mockResolvedValue({
    ok: true,
    json: async () => ({
      ok: true,
      spawned: ['playwright', 'chrome-devtools'],
      alreadyAlive: [],
      failed: [],
      failedDetails: {},
    }),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ensureBrowserMcpServersEnabled', () => {
  it('enables playwright + chrome-devtools and pushes env to sidecar', async () => {
    const r = await ensureBrowserMcpServersEnabled();
    expect(mockUpdateServerEnabled).toHaveBeenCalledWith('playwright', true);
    expect(mockUpdateServerEnabled).toHaveBeenCalledWith('chrome-devtools', true);
    expect(mockPushMcpEnv).toHaveBeenCalledTimes(2);
    expect(r.ok).toBe(true);
    expect(r.serversChanged).toEqual(['playwright', 'chrome-devtools']);
    expect(r.serversFailed).toEqual([]);
    expect(r.supplyReady).toBe(true);
    expect(r.supplyErrors).toEqual({});
  });

  it('rolls back enabled flag when push fails', async () => {
    mockPushMcpEnv.mockImplementation(async (id: string) => {
      if (id === 'playwright') return { ok: false, error: 'network down' };
      return { ok: true, count: 0 };
    });
    const r = await ensureBrowserMcpServersEnabled();
    expect(mockUpdateServerEnabled).toHaveBeenCalledWith('playwright', true);
    // Rollback:
    expect(mockUpdateServerEnabled).toHaveBeenCalledWith('playwright', false);
    // chrome-devtools still got enabled (push succeeded).
    expect(mockUpdateServerEnabled).toHaveBeenCalledWith('chrome-devtools', true);
    expect(r.ok).toBe(false);
    expect(r.serversFailed).toEqual(['playwright']);
    expect(r.errors.playwright).toBe('network down');
  });

  it('does NOT roll back when server was already enabled before this call', async () => {
    fakePlaywright.enabled = true; // already enabled
    const r = await ensureBrowserMcpServersEnabled();
    // No updateServerEnabled call for playwright (was already true).
    expect(mockUpdateServerEnabled).not.toHaveBeenCalledWith('playwright', true);
    expect(mockUpdateServerEnabled).not.toHaveBeenCalledWith('playwright', false);
    // But push still happens (idempotent env mirror).
    expect(mockPushMcpEnv).toHaveBeenCalledWith('playwright', expect.any(Object), true);
    expect(r.serversChanged).not.toContain('playwright');
  });

  it('skips unknown server ids in the registry silently', async () => {
    mockGetServerById.mockReturnValue(undefined);
    const r = await ensureBrowserMcpServersEnabled();
    expect(r.ok).toBe(true);
    expect(r.serversChanged).toEqual([]);
    expect(mockPushMcpEnv).not.toHaveBeenCalled();
  });

  it('fires targeted /api/mcp/reload per browser server and awaits supply', async () => {
    await ensureBrowserMcpServersEnabled();
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
    for (const id of ['playwright', 'chrome-devtools']) {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining('/api/mcp/reload'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ serverId: id }),
        }),
      );
    }
  });

  it('still verifies supply when nothing changed (all already enabled)', async () => {
    fakePlaywright.enabled = true;
    fakeChrome.enabled = true;
    const r = await ensureBrowserMcpServersEnabled();
    // v1.0.39：「已 enabled 但进程早已死掉」必须被验证出来，不能跳过。
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
    expect(r.serversChanged).toEqual([]);
    expect(r.supplyReady).toBe(true);
  });

  it('reload failure is logged but does not roll back enabled flag', async () => {
    mockFetchWithAuth.mockRejectedValue(new Error('reload 500'));
    const r = await ensureBrowserMcpServersEnabled();
    // No throw — env push succeeded; supply is reported as not ready.
    expect(r.ok).toBe(true);
    expect(r.serversChanged).toEqual(['playwright', 'chrome-devtools']);
    // The enabled flags stuck (no rollback).
    expect(mockUpdateServerEnabled).not.toHaveBeenCalledWith('playwright', false);
    expect(r.supplyReady).toBe(false);
    expect(r.supplyErrors.playwright).toContain('reload 500');
  });

  it('surfaces spawn failure via failedDetails without rolling back enabled', async () => {
    mockFetchWithAuth.mockImplementation(async (_url: string, opts?: { body?: string }) => {
      const id = JSON.parse(opts?.body ?? '{}').serverId as string;
      return {
        ok: true,
        json: async () => ({
          ok: true,
          spawned: id === 'chrome-devtools' ? [id] : [],
          alreadyAlive: [],
          failed: id === 'playwright' ? [id] : [],
          failedDetails: { playwright: 'Executable not found in $PATH: "npx"' },
        }),
      };
    });
    const r = await ensureBrowserMcpServersEnabled();
    expect(r.ok).toBe(true); // env push 成功
    expect(r.supplyReady).toBe(false);
    expect(r.supplyErrors.playwright).toBe('Executable not found in $PATH: "npx"');
    expect(r.supplyErrors['chrome-devtools']).toBeUndefined();
    expect(mockUpdateServerEnabled).not.toHaveBeenCalledWith('playwright', false);
  });

  it('reports supply error when server is absent from reload reply', async () => {
    mockFetchWithAuth.mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, spawned: [], alreadyAlive: [], failed: [], failedDetails: {} }),
    });
    const r = await ensureBrowserMcpServersEnabled();
    expect(r.supplyReady).toBe(false);
    expect(r.supplyErrors.playwright).toContain('未被启动');
  });

  it('reports supply error on non-OK HTTP from reload', async () => {
    mockFetchWithAuth.mockResolvedValue({ ok: false, status: 500 });
    const r = await ensureBrowserMcpServersEnabled();
    expect(r.ok).toBe(true);
    expect(r.supplyReady).toBe(false);
    expect(r.supplyErrors.playwright).toContain('HTTP 500');
  });

  it('exposes BROWSER_MCP_SERVER_IDS as the expected ids', () => {
    expect(BROWSER_MCP_SERVER_IDS).toEqual(['playwright', 'chrome-devtools']);
  });
});
