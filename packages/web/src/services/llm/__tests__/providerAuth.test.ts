/**
 * modelRegistry.test.ts — Sub-Plan H U2
 *
 * Tests for the HTTP-API-backed modelRegistry.
 *
 * Strategy: mock the entire gatewayService module so that fetchWithAuth
 * hits our controlled mock and never calls into the real Tauri invoke.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// Capture intercepted calls for assertions
const interceptedCalls: Array<{ path: string; method: string; body: unknown }> = [];

function mockResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

// Mutable override map — populated in each test before calling the module
const _fetchOverrides: Record<string, () => Response> = {};

function createFetchWithAuth(_path: string, opts?: RequestInit): Promise<Response> {
  // Normalize path (remove base URL)
  const path = _path.replace('http://127.0.0.1:5291', '');
  const override = _fetchOverrides[path];
  if (!override) return Promise.resolve(mockResponse({ error: 'not mocked' }, 404));

  const body = opts?.body ? JSON.parse(opts.body as string) : null;
  interceptedCalls.push({ path, method: opts?.method ?? 'GET', body });
  return Promise.resolve(override());
}

// ── Mock gatewayService module ──────────────────────────────────────────
vi.mock('../../http/gatewayService', () => ({
  fetchWithAuth: createFetchWithAuth,
  getGatewayStatus: () => Promise.resolve({ status: 'running', port: 5291, hostname: '127.0.0.1', pid: 1234, token: 'test-token', startedAt: new Date().toISOString(), error: null }),
  getGatewayUrl: () => 'http://127.0.0.1:5291',
  getGatewayToken: () => Promise.resolve('test-token'),
  startGateway: () => Promise.resolve({ success: true, info: { status: 'running', port: 5291, hostname: '127.0.0.1', pid: 1234, token: 'test-token', startedAt: new Date().toISOString(), error: null }, error: null }),
  stopGateway: () => Promise.resolve(),
  restartGateway: () => Promise.resolve({ success: true, info: { status: 'running', port: 5291, hostname: '127.0.0.1', pid: 1234, token: 'test-token', startedAt: new Date().toISOString(), error: null }, error: null }),
  setGatewayToken: () => {},
}));

import {
  initProviderAuth,
  getProviderAuth,
  getProviderApiKey,
  listProviderIds,
  setProviderAuth,
  deleteProviderAuth,
  __resetForTest,
} from '../providerAuth';

// ── Helpers ─────────────────────────────────────────────────────────────

function setOverrides(overrides: Record<string, () => Response>) {
  Object.keys(_fetchOverrides).forEach(k => delete _fetchOverrides[k]);
  Object.assign(_fetchOverrides, overrides);
}

function mockList(ids: string[]) {
  // The sidecar returns an array of {id, hasKey} objects; map the
  // test's simple string[] input to that shape.
  return () => mockResponse({ providers: ids.map((id) => ({ id, hasKey: true })) });
}
function mockGet(provider: string, apiKey: string) {
  return () => mockResponse({ provider, apiKey });
}
function mockOk() {
  return () => mockResponse({ success: true });
}
function mockFail(status = 500) {
  return () => mockResponse({ error: 'server error' }, status);
}

// ── Tests ───────────────────────────────────────────────────────────────

describe('initProviderAuth', () => {
  beforeEach(() => {
    __resetForTest();
    interceptedCalls.length = 0;
    setOverrides({});
  });

  it('loads providers from sidecar GET /api/auth/list', async () => {
    setOverrides({
      '/api/auth/list': mockList(['anthropic', 'ollama']),
      '/api/auth/get/anthropic': mockGet('anthropic', 'sk-anthropic-secret'),
      '/api/auth/get/ollama': mockGet('ollama', 'ollama-key'),
    });

    await initProviderAuth();

    const ids = listProviderIds();
    expect(ids).toContain('anthropic');
    expect(ids).toContain('ollama');
  });

  it('degrades to empty list when sidecar returns empty', async () => {
    setOverrides({ '/api/auth/list': mockList([]) });
    await initProviderAuth();
    expect(listProviderIds()).toEqual([]);
  });

  it('degrades to empty list when sidecar is unreachable', async () => {
    setOverrides({ '/api/auth/list': () => { throw new Error('connection refused'); } });
    await initProviderAuth();
    expect(listProviderIds()).toEqual([]);
  });

  it('is idempotent — calling twice does not double-fetch', async () => {
    let listCalls = 0;
    setOverrides({
      '/api/auth/list': () => { listCalls++; return mockList(['anthropic'])(); },
      '/api/auth/get/anthropic': mockGet('anthropic', 'sk-test'),
    });

    await initProviderAuth();
    await initProviderAuth();
    expect(listCalls).toBe(1);
  });
});

describe('setProviderAuth', () => {
  beforeEach(() => {
    __resetForTest();
    interceptedCalls.length = 0;
    setOverrides({});
  });

  it('calls POST /api/auth/set with normalized id then POST /api/auth/reload', async () => {
    setOverrides({
      '/api/auth/set': mockOk(),
      '/api/auth/reload': mockOk(),
    });

    await initProviderAuth();
    await setProviderAuth('DeepSeek', 'sk-deepseek-123');

    const setCall = interceptedCalls.find(c => c.path === '/api/auth/set');
    expect(setCall?.body).toEqual({ provider: 'deepseek', apiKey: 'sk-deepseek-123' });

    const reloadCall = interceptedCalls.find(c => c.path === '/api/auth/reload');
    expect(reloadCall).toBeDefined();
    expect(reloadCall?.method).toBe('POST');
  });

  it('updates local cache even if POST /api/auth/set fails', async () => {
    setOverrides({
      '/api/auth/set': mockFail(500),
      '/api/auth/reload': mockOk(),
    });

    await initProviderAuth();
    await setProviderAuth('anthropic', 'sk-fallback-test');

    const entry = getProviderAuth('anthropic');
    expect(entry?.apiKey).toBe('sk-fallback-test');
  });

  it('updates existing provider key in place', async () => {
    setOverrides({
      '/api/auth/list': mockList(['anthropic']),
      '/api/auth/get/anthropic': mockGet('anthropic', 'old-key'),
      '/api/auth/set': mockOk(),
      '/api/auth/reload': mockOk(),
    });

    await initProviderAuth();
    await setProviderAuth('anthropic', 'new-key');

    const entry = getProviderAuth('anthropic');
    expect(entry?.apiKey).toBe('new-key');
  });
});

describe('getProviderAuth', () => {
  beforeEach(() => {
    __resetForTest();
    interceptedCalls.length = 0;
    setOverrides({});
  });

  it('returns null for unknown provider', async () => {
    setOverrides({ '/api/auth/list': mockList([]) });
    await initProviderAuth();
    expect(getProviderAuth('nope')).toBeNull();
  });

  it('returns apiKey-only entry (D-2: no baseUrl/model/source on the view)', async () => {
    setOverrides({
      '/api/auth/list': mockList(['anthropic']),
      '/api/auth/get/anthropic': mockGet('anthropic', 'sk-cached'),
    });

    await initProviderAuth();
    const entry = getProviderAuth('anthropic');
    expect(entry).toEqual({
      id: 'anthropic',
      apiKey: 'sk-cached',
    });
  });

  it('treats provider id lookups as case-insensitive', async () => {
    setOverrides({
      '/api/auth/list': mockList(['deepseek']),
      '/api/auth/get/deepseek': mockGet('deepseek', 'sk-deepseek'),
    });

    await initProviderAuth();

    const a = getProviderAuth('DeepSeek');
    const b = getProviderAuth('deepseek');
    const c = getProviderAuth('DEEPSEEK');
    expect(a?.apiKey).toBe('sk-deepseek');
    expect(b?.apiKey).toBe('sk-deepseek');
    expect(c?.apiKey).toBe('sk-deepseek');
  });
});

describe('getProviderApiKey', () => {
  beforeEach(() => {
    __resetForTest();
    interceptedCalls.length = 0;
    setOverrides({});
  });

  it('returns undefined instead of throwing when registry is not initialized', () => {
    expect(getProviderApiKey('anthropic')).toBeUndefined();
  });

  it('returns the cached key after init', async () => {
    setOverrides({
      '/api/auth/list': mockList(['anthropic']),
      '/api/auth/get/anthropic': mockGet('anthropic', 'sk-cached'),
    });
    await initProviderAuth();
    expect(getProviderApiKey('anthropic')).toBe('sk-cached');
  });

  it('returns undefined for unknown provider', async () => {
    setOverrides({ '/api/auth/list': mockList([]) });
    await initProviderAuth();
    expect(getProviderApiKey('nope')).toBeUndefined();
  });
});

describe('deleteProviderAuth', () => {
  beforeEach(() => {
    __resetForTest();
    interceptedCalls.length = 0;
    setOverrides({});
  });

  it('removes provider from local cache', async () => {
    setOverrides({
      '/api/auth/list': mockList(['anthropic']),
      '/api/auth/get/anthropic': mockGet('anthropic', 'sk-test'),
      '/api/auth/delete/anthropic': mockOk(),
      '/api/auth/reload': mockOk(),
    });

    await initProviderAuth();
    expect(listProviderIds()).toContain('anthropic');

    await deleteProviderAuth('anthropic');
    expect(listProviderIds()).not.toContain('anthropic');
  });
});

describe('listProviderIds', () => {
  beforeEach(() => {
    __resetForTest();
    interceptedCalls.length = 0;
    setOverrides({});
  });

  it('returns all provider ids loaded from sidecar', async () => {
    setOverrides({
      '/api/auth/list': mockList(['ollama', 'anthropic']),
      '/api/auth/get/ollama': mockGet('ollama', 'o'),
      '/api/auth/get/anthropic': mockGet('anthropic', 'a'),
    });

    await initProviderAuth();
    const ids = listProviderIds();
    expect(ids).toContain('ollama');
    expect(ids).toContain('anthropic');
  });
});