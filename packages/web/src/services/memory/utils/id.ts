/**
 * services/memory/utils/id.ts — Phase 6 review fix #31
 *
 * Single source for memory-system ID generation. Used by manager (mem-*),
 * extractor (ep-*), migration (legacy-*), and any future writer. Centralized
 * so the `crypto.randomUUID` vs Math.random fallback policy lives in ONE
 * place — extending the fallback (e.g. add a counter to defeat collisions
 * on rapid bursts) only needs one edit.
 */

let _counter = 0;

/**
 * Cryptographically random ID when available, else a high-entropy fallback.
 *
 * Modern Tauri WebViews always have `crypto.randomUUID()`. We keep a fallback
 * for headless / web-only / older environments so the memory system can boot
 * without throwing — collisions there are theoretical but possible under
 * rapid bursts, so we mix a monotonic counter into the fallback path.
 */
export function cryptoId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  _counter = (_counter + 1) & 0xffffffff;
  return (
    Math.random().toString(36).slice(2) +
    Date.now().toString(36) +
    _counter.toString(36)
  );
}
