/**
 * services/session/sessionProjectStore.ts — v1.0.29-pi plan 23 stage 0
 *
 * Tiny persistence helper for the `{ sessionId → projectPath }` mapping.
 * Lives in the legacy Tauri Store `settings.json` under the key
 * `sessionProjects` so that ceo-chat-service / pi-adapter readers keep
 * working unchanged (those modules are out of scope for plan 23 but
 * already read this map for backwards compat).
 *
 * Extracted out of `sessionSlice.ts` so unit tests can mock this module
 * without spinning up a real `@tauri-apps/plugin-store`.
 */

const STORE_FILE = 'settings.json';
const KEY = 'sessionProjects';

async function getStore(): Promise<{ get: (k: string) => Promise<unknown>; set: (k: string, v: unknown) => Promise<void>; save: () => Promise<void> }> {
  const { Store } = await import('@tauri-apps/plugin-store');
  return Store.load(STORE_FILE) as any;
}

export async function loadSessionProjects(): Promise<Record<string, string>> {
  try {
    const store = await getStore();
    const raw = await store.get(KEY);
    if (raw && typeof raw === 'object') return raw as Record<string, string>;
  } catch {
    /* Tauri Store unavailable — return empty map */
  }
  return {};
}

export async function persistSessionProject(sessionId: string, projectPath: string | null): Promise<void> {
  try {
    const store = await getStore();
    const raw = await store.get(KEY);
    const map = (raw && typeof raw === 'object' ? raw : {}) as Record<string, string>;
    if (projectPath) {
      map[sessionId] = projectPath;
    } else {
      delete map[sessionId];
    }
    await store.set(KEY, map);
    await store.save();
  } catch (e) {
    // best-effort: caller decides whether to surface the failure
    console.warn('[sessionProjectStore] persist failed:', e);
  }
}
