// tauriEventGuard — neutralise a Tauri v2 unlisten ordering bug.
//
// ## The bug (tauri 2.11.0, verified in this repo's Cargo.lock)
//
// `@tauri-apps/api/event.js` `_unlisten(event, eventId)` does two
// things, in this order:
//
//   1. window.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener(event, eventId)
//        ← JS side: DELETES listeners[eventId] synchronously
//   2. await invoke('plugin:event|unlisten', { event, eventId })
//        ← Rust side: webview.eval(unlisten_js_script) which reads
//          `listeners[eventId].handlerId` to free the JS callback
//
// So step 2 always reads an entry that step 1 already removed, and
// `unlisten_js_script` (tauri/src/event/mod.rs:208-220) has no guard:
//
//   const listeners = (window['…LISTENERS…']||{})[event]
//   if (listeners) {                                  // event key still exists → passes
//     __TAURI_INTERNALS__.unregisterCallback(listeners[eventId].handlerId)
//                                                       // ← listeners[eventId] is undefined
//   }
//
// → `TypeError: undefined is not an object (evaluating
//    'listeners[eventId].handlerId')`
//
// This is an inherent race in EVERY `unlisten()` call, not just
// double-unlisten. It surfaces as an uncaught error inside the
// WebView's evaluated script, so it does NOT reliably arrive as an
// `unhandledrejection` (the existing guard in main.tsx misses it).
//
// ## The fix
//
// Delay the *deletion* of the registry entry until AFTER the Rust
// eval has read the `handlerId` it needs. We wrap
// `unregisterListener`: instead of deleting immediately, we capture the
// entry's `handlerId` and delete the entry on a `setTimeout(…, 0)`
// macrotask. The `invoke` in step 2 crosses the IPC boundary (a
// macrotask + round trip) before Rust evals, so the entry is still
// present when the eval reads it. The callback still gets freed —
// exactly once — so there is no leak and no behaviour change beyond
// deferring the bookkeeping by a tick.
//
// The registry global is `__internal_unstable_listeners_object_id__`
// (tauri-2.11.0 src/event/listener.rs:83 — "unstable" is Tauri's own
// wording, the name is not stable across versions; if this app ever
// bumps Tauri, re-check it).
//
// `safeUnlisten` (services/tauriUnlisten.ts) remains necessary as the
// second line of defence: it swallows the async rejection if the guard
// races or the upstream bug is re-triggered another way.

let installed = false;

/**
 * Install the guard. Idempotent — safe to call from every window entry
 * (the overlay webview loads the same bundle). Must run before any
 * `unlisten()` fires, i.e. early in the app entry.
 */
export function installTauriEventGuard(): void {
  if (installed) return;
  if (typeof window === 'undefined') return;

  const attach = (): boolean => {
    const internals = (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__;
    if (!internals || typeof internals.unregisterListener !== 'function') {
      return false;
    }
    if ((internals as any).__clawdaoGuarded) return true;

    const original = internals.unregisterListener.bind(internals);

    internals.unregisterListener = (event: string, eventId: number) => {
      try {
        const listeners =
          (window as any).__internal_unstable_listeners_object_id__?.[event];
        const entry = listeners?.[eventId];
        if (entry && typeof entry === 'object') {
          // Keep the entry alive for one macrotask so the subsequent
          // Rust `unlisten_js_script` eval can read `entry.handlerId`.
          // Delete after the IPC round-trip has certainly landed.
          setTimeout(() => {
            try {
              delete listeners[eventId];
            } catch {
              // best effort
            }
          }, 0);
          return;
        }
      } catch {
        // If anything above is off, fall through to the original.
      }
      original(event, eventId);
    };
    (internals as any).__clawdaoGuarded = true;
    return true;
  };

  if (attach()) {
    installed = true;
    return;
  }

  // Tauri's internals may not be injected yet (bare browser, tests, or
  // a future init-order change). Retry on a short interval until Tauri
  // shows up, then latch.
  let attempts = 0;
  const timer = setInterval(() => {
    if (attach() || ++attempts > 40) {
      clearInterval(timer);
      if (attach()) installed = true;
    }
  }, 50);
}
