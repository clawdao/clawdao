/**
 * Smoke test for services/mcp/overrides.ts — v1.0.10 round 7
 *
 * Validates:
 *   1. `applyMcpOverride()` returns base when override is null.
 *   2. `applyMcpOverride()` merges override fields on top of base.
 *   3. `setMcpOverride()` writes to the sync cache so subsequent
 *      `getMcpOverrideSync()` returns the value without async.
 *   4. Overrides survive across multiple calls (merge, not replace).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, unknown>();
// The overrides module imports from '../store' (relative to itself), so
// the mock path must match what overrides.ts sees, not what the test sees.
vi.mock('../../store', () => ({
  localStore: {
    getItem: async <T>(k: string): Promise<T | null> =>
      (store.get(k) as T | undefined) ?? null,
    setItem: async <T>(k: string, v: T): Promise<void> => {
      store.set(k, v);
    },
    removeItem: async (k: string): Promise<void> => {
      store.delete(k);
    },
  },
}));

describe('mcp overrides', () => {
  beforeEach(() => {
    store.clear();
  });

  it('applyMcpOverride returns base when override is null', async () => {
    const { applyMcpOverride } = await import('../overrides');
    const base = { id: 'gitlab', name: 'GitLab', authType: 'api_key' as const };
    const merged = applyMcpOverride(base as never, null);
    expect(merged).toBe(base);
  });

  it('applyMcpOverride merges override fields on top of base', async () => {
    const { applyMcpOverride } = await import('../overrides');
    const base = { id: 'gitlab', name: 'GitLab', authType: 'api_key' as const };
    const merged = applyMcpOverride(base as never, { authType: 'http_header' as never });
    expect(merged.authType).toBe('http_header');
    expect(merged.id).toBe('gitlab');
  });

  it('setMcpOverride mirrors to sync cache', async () => {
    const { setMcpOverride, getMcpOverrideSync } = await import('../overrides');
    await setMcpOverride('gitlab', { authType: 'http_header' as never });
    const sync = getMcpOverrideSync('gitlab');
    expect(sync).toEqual({ authType: 'http_header' });
  });

  it('setMcpOverride merges subsequent calls', async () => {
    const { setMcpOverride, getMcpOverrideSync } = await import('../overrides');
    await setMcpOverride('gitlab', { authType: 'http_header' as never });
    await setMcpOverride('gitlab', { command: 'pnpx' });
    const sync = getMcpOverrideSync('gitlab');
    expect(sync).toMatchObject({ authType: 'http_header', command: 'pnpx' });
  });

  it('clearMcpOverride removes the persisted + cached value', async () => {
    const { setMcpOverride, clearMcpOverride, getMcpOverrideSync } = await import('../overrides');
    await setMcpOverride('gitlab', { authType: 'http_header' as never });
    await clearMcpOverride('gitlab');
    expect(getMcpOverrideSync('gitlab')).toBeNull();
  });
});