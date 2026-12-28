/**
 * services/session/sessionEmployeeStore.ts — v1.0.29-pi bug 003 fix
 *
 * Persistence helper for the `{ sessionId → { characterId, agentIds } }`
 * mapping. Lives in the legacy Tauri Store `settings.json` under the key
 * `sessionEmployeeBindings` so employee bindings survive app reload.
 *
 * Extracted out of `sessionSlice.ts` so unit tests can mock this module
 * without spinning up a real `@tauri-apps/plugin-store`.
 *
 * ## Why not embed in the JSONL session file?
 *
 * The sidecar SessionManager (Pi gateway) owns the JSONL format and does
 * not expose a "metadata" write endpoint. Rather than modifying the
 * sidecar protocol, we follow the same pattern as `sessionProjectStore.ts`
 * — a separate key-value store in Tauri Store `settings.json`.
 */

const STORE_FILE = 'settings.json';
const KEY = 'sessionEmployeeBindings';

interface EmployeeBinding {
  characterId: string | null;
  agentIds: string[];
}

async function getStore(): Promise<{ get: (k: string) => Promise<unknown>; set: (k: string, v: unknown) => Promise<void>; save: () => Promise<void> }> {
  const { Store } = await import('@tauri-apps/plugin-store');
  return Store.load(STORE_FILE) as any;
}

export async function loadSessionEmployeeBindings(): Promise<Record<string, EmployeeBinding>> {
  try {
    const store = await getStore();
    const raw = await store.get(KEY);
    if (raw && typeof raw === 'object') return raw as Record<string, EmployeeBinding>;
  } catch {
    /* Tauri Store unavailable — return empty map */
  }
  return {};
}

export async function persistSessionEmployeeBinding(
  sessionId: string,
  binding: EmployeeBinding,
): Promise<void> {
  try {
    const store = await getStore();
    const raw = await store.get(KEY);
    const map = (raw && typeof raw === 'object' ? raw : {}) as Record<string, EmployeeBinding>;
    map[sessionId] = binding;
    await store.set(KEY, map);
    await store.save();
  } catch (e) {
    // best-effort: caller decides whether to surface the failure
    console.warn('[sessionEmployeeStore] persist failed:', e);
  }
}
