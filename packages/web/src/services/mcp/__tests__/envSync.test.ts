/**
 * Smoke test for services/mcp/envSync.ts — v1.0.10 round 7
 *
 * Validates:
 *   1. `pushMcpEnvToSidecar()` returns `{ ok: false, error }` when
 *      serverId is missing.
 *   2. Successful POST returns `{ ok: true, count }`.
 *   3. The body sent to the gateway includes `{ serverId, env, enabled }`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockFetchWithAuth = vi.fn();
const mockGetGatewayUrl = vi.fn(() => 'http://localhost:5291');

vi.mock('../../../services/http/gatewayService', () => ({
  fetchWithAuth: (...args: unknown[]) => mockFetchWithAuth(...args),
  getGatewayUrl: () => mockGetGatewayUrl(),
}));

describe('envSync.pushMcpEnvToSidecar', () => {
  beforeEach(() => {
    mockFetchWithAuth.mockReset();
  });
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('rejects empty serverId without making a request', async () => {
    const { pushMcpEnvToSidecar } = await import('../envSync');
    const result = await pushMcpEnvToSidecar('', { FOO: 'bar' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/serverId/i);
    expect(mockFetchWithAuth).not.toHaveBeenCalled();
  });

  it('POSTs { serverId, env, enabled: true } to /api/mcp/env', async () => {
    mockFetchWithAuth.mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, count: 2 }),
    });
    const { pushMcpEnvToSidecar } = await import('../envSync');
    const result = await pushMcpEnvToSidecar(
      'gitlab',
      { GITLAB_PERSONAL_ACCESS_TOKEN: 'abc', GITLAB_API_URL: 'https://gl.example.com' },
      true,
    );
    expect(result.ok).toBe(true);
    expect(result.count).toBe(2);
    expect(mockFetchWithAuth).toHaveBeenCalledWith(
      'http://localhost:5291/api/mcp/env',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          serverId: 'gitlab',
          env: { GITLAB_PERSONAL_ACCESS_TOKEN: 'abc', GITLAB_API_URL: 'https://gl.example.com' },
          enabled: true,
        }),
      }),
    );
  });

  it('returns ok:false on HTTP error with detail', async () => {
    mockFetchWithAuth.mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => '{"error":"boom"}',
    });
    const { pushMcpEnvToSidecar } = await import('../envSync');
    const result = await pushMcpEnvToSidecar('gitlab', { X: '1' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/HTTP 500/);
  });

  it('returns ok:false on network failure', async () => {
    mockFetchWithAuth.mockRejectedValue(new Error('ECONNREFUSED'));
    const { pushMcpEnvToSidecar } = await import('../envSync');
    const result = await pushMcpEnvToSidecar('gitlab', { X: '1' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/ECONNREFUSED/);
  });
});