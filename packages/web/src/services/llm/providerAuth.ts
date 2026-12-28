/**
 * modelRegistry.ts — Sub-Plan H U2
 *
 * Renderer-side LLM provider config registry. Backed by the Pi HTTP
 * Gateway (Bun sidecar at http://127.0.0.1:5291), not in-memory storage.
 *
 * ## Design
 *
 * initProviderAuth() hydrates the local _providers cache from the
 * sidecar via GET /api/auth/list + GET /api/auth/get/:provider on startup.
 * setProviderAuth() writes to the sidecar via POST /api/auth/set, then calls
 * POST /api/auth/reload so the sidecar's AuthStorage picks up the new key.
 * getProviderAuth() first hits the local cache, then falls back to
 * GET /api/auth/get/:provider for lazy on-demand loading.
 *
 * No AuthStorage/ModelRegistry import from pi-types.ts — this module is
 * the renderer-side registry; the sidecar owns persistence via auth.json.
 *
 * Plan 037 v3 §3.2 (D-2) — the cache is an apiKey-only mirror of
 * auth.json. baseUrl/model used to be writable here via
 * updateProviderConfig(), but they were never hydrated from auth.json
 * (which doesn't store them), so any value read back was volatile
 * in-memory state that vanished on restart. They are removed from the
 * types; baseUrl/model live on ModelEntry (store.bin) instead.
 */

import { fetchWithAuth } from '../http/gatewayService';
import { providerIdFromDisplayName } from './providerId';

/** Single source of truth for one provider's clawdao-side credential. */
export interface ProviderAuth {
  id: string;
  apiKey: string;
}

let _providers: Map<string, ProviderAuth> = new Map();
let _initialized = false;
let _initPromise: Promise<void> | null = null;

/** Normalize provider id to a single canonical form.
 *
 * 2026-08-20 — Plan 36 deep refactor. The old recipe
 *   `id.toLowerCase().replace(/\s+/g, '')`
 * left parens alone, so "MiniMax (CN)" → "minimax(cn)" — which doesn't
 * match pi-ai's catalog key "minimax-cn" (dash, not parens). Symptom:
 * the auth.json entry landed under `"minimax(cn)"` but the LLM-call
 * path looked it up under `"minimax-cn"`, producing the confusing
 * "No API key found for minimax-cn" error.
 *
 * Now delegates to the shared `providerIdFromDisplayName` so the catalog
 * lookup, save path, and wire id derivation are all consistent.
 */
function normalizeId(id: string): string {
  return providerIdFromDisplayName(id);
}

/** Find provider by any-casing id (case-insensitive search). */
function findProvider(id: string): ProviderAuth | undefined {
  const lower = normalizeId(id);
  for (const p of _providers.values()) {
    if (p.id.toLowerCase() === lower) return p;
  }
  return undefined;
}

/** Get or create provider entry by normalized id. */
function getOrCreateProvider(id: string): ProviderAuth {
  const normalized = normalizeId(id);
  let entry = findProvider(normalized);
  if (!entry) {
    entry = { id: normalized, apiKey: '' };
    _providers.set(normalized, entry);
  }
  return entry;
}

export async function initProviderAuth(): Promise<void> {
  if (_initialized) return;
  if (_initPromise) return _initPromise;

  _initPromise = (async () => {
    try {
      // GET /api/auth/list → [providerId, ...]
      // On 401/403 we retry once: fetchWithAuth handles the token refresh
      // internally for 403, but 401 (missing header) means no token was
      // available on the first try — usually the gateway just finished
      // starting. A short wait + retry covers that startup race.
      let providerIds: string[] = [];
      const fetchProviderList = async (): Promise<{ ok: boolean; status: number; ids: string[] }> => {
        try {
          const res = await fetchWithAuth('/api/auth/list');
          if (res.ok) {
            const body = await res.json() as { providers?: Array<{ id: string; hasKey: boolean }> };
            return { ok: true, status: res.status, ids: (body?.providers ?? []).map((p) => p.id) };
          }
          return { ok: false, status: res.status, ids: [] };
        } catch (err) {
          console.warn('[providerAuth] GET /api/auth/list error (sidecar not running?):', err);
          return { ok: false, status: 0, ids: [] };
        }
      };

      let result = await fetchProviderList();
      if (!result.ok && (result.status === 401 || result.status === 403)) {
        // Token race: gateway just came up, our token may have been stale.
        // fetchWithAuth already refreshed on 403; on 401 we just wait.
        console.warn(`[providerAuth] auth failed (${result.status}), retrying once after 250ms`);
        await new Promise((r) => setTimeout(r, 250));
        result = await fetchProviderList();
      }
      if (!result.ok) {
        console.warn('[providerAuth] GET /api/auth/list failed:', result.status);
      }
      providerIds = result.ids;

      // For each provider id, GET /api/auth/get/:provider → {provider, apiKey}
      const fetchAll = providerIds.map(async (id) => {
        try {
          const res = await fetchWithAuth(`/api/auth/get/${encodeURIComponent(id)}`);
          if (res.ok) {
            const result = await res.json() as { provider?: string; apiKey?: string | null };
            const pid = result?.provider ?? id;
            const apiKey = result?.apiKey ?? '';
            const entry = getOrCreateProvider(pid);
            entry.apiKey = apiKey;
          }
        } catch {
          // Individual provider fetch failed — skip, don't block init
        }
      });

      await Promise.all(fetchAll);
      _initialized = true;
    } catch (err) {
      console.warn('[providerAuth] initProviderAuth failed, starting empty:', err);
      _providers = new Map();
      _initialized = true;
    }
  })();

  return _initPromise;
}

/**
 * Force a re-hydration of the provider cache from the sidecar.
 *
 * Use this after recovering from a 401/403 (e.g. the user restarted the
 * gateway, or the token was just refreshed): the previous init() may have
 * silently completed with an empty registry, leaving downstream code
 * thinking no providers exist.
 */
export async function reloadProviderAuth(): Promise<void> {
  _initialized = false;
  _initPromise = null;
  _providers = new Map();
  return initProviderAuth();
}

function ensureReady(): void {
  if (!_initialized) {
    throw new Error('[providerAuth] initProviderAuth() must be awaited before use');
  }
}

export function getProviderAuth(id: string): ProviderAuth | null {
  ensureReady();

  // Cache hit
  const cached = findProvider(id);
  if (cached) {
    return {
      id: cached.id,
      apiKey: cached.apiKey,
    };
  }

  // Cache miss — async fetch is not possible here (sync API).
  // Return null; callers that need it can call fetchProviderAuth() first.
  return null;
}

/**
 * Non-throwing apiKey lookup. Unlike getProviderAuth(), this swallows
 * the not-initialized error and returns undefined, so it is safe to call
 * from sync paths that may run before initProviderAuth() completes
 * (e.g. toProviderConfig() during early render).
 *
 * Plan 037 v3 §3.2 (D-1) — auth.json (via this cache) is the single
 * persistent source for apiKeys; consumers that used to read
 * `ModelEntry.apiKey` should fall back to this helper.
 */
export function getProviderApiKey(id: string): string | undefined {
  try {
    return getProviderAuth(id)?.apiKey || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Async variant of getProviderAuth. Fetches from sidecar if not in cache,
 * then returns the entry. Updates the local cache on success.
 */
export async function fetchProviderAuth(id: string): Promise<ProviderAuth | null> {
  ensureReady();
  const normalized = normalizeId(id);

  try {
    const res = await fetchWithAuth(`/api/auth/get/${encodeURIComponent(normalized)}`);
    if (res.ok) {
      const result = await res.json() as { provider?: string; apiKey?: string | null };
      const pid = result?.provider ?? normalized;
      const apiKey = result?.apiKey ?? '';
      const entry = getOrCreateProvider(pid);
      entry.apiKey = apiKey;
      return {
        id: entry.id,
        apiKey: entry.apiKey,
      };
    }
  } catch (err) {
    console.warn('[providerAuth] fetchProviderAuth error:', err);
  }

  return null;
}

export function listProviderIds(): string[] {
  ensureReady();
  return [..._providers.keys()];
}

/**
 * Set (or update) the API key for a provider.
 *
 * Flow:
 *   1. POST /api/auth/set {provider, apiKey}
 *   2. Update local cache
 *   3. POST /api/auth/reload
 */
export async function setProviderAuth(id: string, apiKey: string): Promise<void> {
  ensureReady();
  const normalized = normalizeId(id);

  // Step 1: persist to sidecar
  let persisted = false;
  try {
    const res = await fetchWithAuth('/api/auth/set', {
      method: 'POST',
      body: JSON.stringify({ provider: normalized, apiKey }),
    });
    if (res.ok) {
      persisted = true;
    } else {
      console.warn('[providerAuth] POST /api/auth/set failed:', res.status);
    }
  } catch (err) {
    console.warn('[providerAuth] POST /api/auth/set error:', err);
  }

  // Step 2: update local cache (even if HTTP failed — next retry succeeds)
  const entry = getOrCreateProvider(normalized);
  entry.apiKey = apiKey;

  // Step 3: reload sidecar AuthStorage only after successful write
  // so employee sessions pick up the key without a stale read window
  if (persisted) {
    await notifySidecarAuthReload();
  }
}

/**
 * Delete credentials for a provider. Idempotent — no-op if not found.
 */
export async function deleteProviderAuth(id: string): Promise<void> {
  ensureReady();
  const normalized = normalizeId(id);

  try {
    const res = await fetchWithAuth(`/api/auth/delete/${encodeURIComponent(normalized)}`, {
      method: 'POST',
    });
    if (!res.ok) {
      console.warn('[providerAuth] POST /api/auth/delete failed:', res.status);
    }
  } catch (err) {
    console.warn('[providerAuth] POST /api/auth/delete error:', err);
  }

  // Remove from local cache
  _providers.delete(normalized);

  // Reload so sidecar forgets it too
  await notifySidecarAuthReload();
}

async function notifySidecarAuthReload(): Promise<void> {
  // Skip if sidecar is not running (avoids 404 console spam)
  try {
    const { getGatewayStatus } = await import('../http/gatewayService');
    const status = await getGatewayStatus();
    if (status?.status !== 'running') return;
    await fetchWithAuth('/api/auth/reload', { method: 'POST' });
  } catch {
    // Sidecar not running — LLM calls still work because renderer passes apiKey inline
  }
}

export function __resetForTest(): void {
  _providers = new Map();
  _initialized = false;
  _initPromise = null;
}