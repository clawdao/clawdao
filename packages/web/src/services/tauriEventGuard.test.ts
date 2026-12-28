// tauriEventGuard.test.ts — pins the Tauri v2 unlisten ordering workaround.
//
// Regression under test: tauri-2.11.0 `_unlisten()` deletes the JS
// registry entry (`unregisterListener`) and only THEN invokes Rust,
// whose `unlisten_js_script` reads `listeners[eventId].handlerId` with
// no null guard → `TypeError: undefined is not an object (evaluating
// 'listeners[eventId].handlerId')` on EVERY unlisten().
//
// The guard defers the deletion by a macrotask so the eval can read the
// handlerId. These tests assert that timing property directly against
// a faithful reproduction of Tauri's globals.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const LISTENERS_GLOBAL = '__internal_unstable_listeners_object_id__';

type Listeners = Record<string, Record<number, { handlerId: number }>>;

function installTauriGlobals() {
  const w = window as any;
  w[LISTENERS_GLOBAL] = {} as Listeners;
  const deletions: Array<[string, number]> = [];
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(event: string, eventId: number) {
      deletions.push([event, eventId]);
      delete w[LISTENERS_GLOBAL][event]?.[eventId];
    },
  };
  return deletions;
}

describe('installTauriEventGuard', () => {
  let deletions: Array<[string, number]>;

  beforeEach(() => {
    vi.resetModules();
    deletions = installTauriGlobals();
  });

  afterEach(() => {
    delete (window as any)[LISTENERS_GLOBAL];
    delete (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__;
    vi.useRealTimers();
  });

  it('leaves the registry entry readable for one macrotask (the fix)', async () => {
    const { installTauriEventGuard } = await import('./tauriEventGuard');
    installTauriEventGuard();

    const w = window as any;
    w[LISTENERS_GLOBAL]['deep-link://new-url'] = { 7: { handlerId: 42 } };

    // Tauri calls unregisterListener, then invokes Rust which evals a
    // snippet reading `listeners[eventId].handlerId`.
    w.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener('deep-link://new-url', 7);

    // MUST still be readable — this is the whole point of the guard.
    expect(w[LISTENERS_GLOBAL]['deep-link://new-url']?.[7]?.handlerId).toBe(42);
  });

  it('still deletes the entry on the next macrotask (no leak)', async () => {
    vi.useFakeTimers();
    const { installTauriEventGuard } = await import('./tauriEventGuard');
    installTauriEventGuard();

    const w = window as any;
    w[LISTENERS_GLOBAL]['model:service:status'] = { 3: { handlerId: 9 } };

    w.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener('model:service:status', 3);
    expect(w[LISTENERS_GLOBAL]['model:service:status']?.[3]).toBeDefined();

    vi.runAllTimers();
    expect(w[LISTENERS_GLOBAL]['model:service:status']?.[3]).toBeUndefined();
  });

  it('falls back to the original for unknown events / ids', async () => {
    const { installTauriEventGuard } = await import('./tauriEventGuard');
    installTauriEventGuard();

    const w = window as any;
    // Neither the event nor the id exists — original must run, and it
    // must not throw.
    expect(() =>
      w.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener('nope', 99),
    ).not.toThrow();
    expect(deletions).toContainEqual(['nope', 99]);
  });

  it('is idempotent — double install does not double-wrap', async () => {
    const { installTauriEventGuard } = await import('./tauriEventGuard');
    installTauriEventGuard();
    const first = (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener;
    installTauriEventGuard();
    const second = (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener;
    expect(second).toBe(first);
  });

  it('no-ops safely when Tauri globals are absent', async () => {
    delete (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__;
    const { installTauriEventGuard } = await import('./tauriEventGuard');
    expect(() => installTauriEventGuard()).not.toThrow();
  });
});
