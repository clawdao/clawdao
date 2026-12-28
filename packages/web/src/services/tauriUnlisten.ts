// tauriUnlisten — safe cleanup for Tauri `UnlistenFn` handles.
//
// ## Why this exists
//
// Tauri v2 `unlisten()` is `async`: `() => _unlisten(event, eventId)`.
// Internally `_unlisten` calls `invoke('plugin:event|unlisten', …)`,
// and on the Rust side that ships an **evaluated JS snippet**
// (tauri-2.11.0 `src/event/mod.rs:unlisten_js_script`):
//
//   const listeners = (window['__TAURI_EVENT_PLUGIN_LISTENERS__']||{})[event]
//   if (listeners) {
//     __TAURI_INTERNALS__.unregisterCallback(listeners[eventId].handlerId)
//   }
//
// The `listeners[eventId]` lookup is **unguarded** (its sibling
// `event_initialization_script` *does* guard `if (listener)`). So when
// the same event is unlistened twice — or an id is already reaped —
// `listeners[eventId]` is `undefined` and the snippet throws:
//
//   TypeError: undefined is not an object (evaluating
//              'listeners[eventId].handlerId')
//
// Crucially that throw happens **asynchronously, inside the invoke
// promise**, so the extremely common
//
//   try { u(); } catch { /* best effort */ }
//
// does **NOT** catch it — `try/catch` only guards synchronous throws.
// The rejected promise escapes as an **unhandled rejection**, which is
// exactly the "Promise 错误" / `Unhandled Promise Rejection` users see.
// Every one of those `try { u(); } catch {}` call sites in the app was
// a no-op against this.
//
// ## What this does
//
// `safeUnlisten` neutralises BOTH failure modes:
//   1. synchronous throw  → caught by `try`
//   2. async rejection    → caught by `.then(ok, err)` on the result
//
// and is **idempotent-ish**: calling it on an already-cleaned handle is
// harmless (the rejection is swallowed, not rethrown).
//
// ## Usage
//
//   import { safeUnlisten, safeUnlistenAll } from '…/tauriUnlisten';
//
//   return () => safeUnlisten(unlisten);              // one handle
//   return () => safeUnlistenAll(unlisteners);        // an array
//
// Replacing `try { u(); } catch {}` with `safeUnlisten(u)` is the point
// of this module — the try/catch version silently did nothing.

/** A Tauri `UnlistenFn` (returns a promise, may reject on double-unlisten). */
export type Unlisten = () => void | Promise<void>;

/**
 * Invoke a Tauri unlisten handle without letting its async rejection
 * escape as an unhandled promise rejection. Never throws.
 */
export function safeUnlisten(unlisten: Unlisten | null | undefined): void {
  if (typeof unlisten !== 'function') return;
  try {
    const r = unlisten() as void | Promise<void>;
    // `_unlisten` returns a promise; swallow any rejection from it.
    if (r && typeof (r as Promise<void>).then === 'function') {
      (r as Promise<void>).then(
        () => {},
        () => {},
      );
    }
  } catch {
    // best effort — a synchronous throw here is just as harmless.
  }
}

/**
 * Run `safeUnlisten` over an array of handles. Skips null/undefined and
 * non-function entries so partially-initialised listener arrays are safe.
 */
export function safeUnlistenAll(unlisteners: Array<Unlisten | null | undefined>): void {
  if (!Array.isArray(unlisteners)) return;
  for (const u of unlisteners) safeUnlisten(u);
}
