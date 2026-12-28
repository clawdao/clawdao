/**
 * appDock.slice.test.ts — Plan fix-01 (v1.0.29) · ADR-039
 *
 * State-machine tests for the App Right Dock. Verifies the four
 * contractually-important behaviors called out in the plan:
 *
 *   1. App start = dock collapsed (R3, plan §4.2)
 *   2. First expand focuses the current-app tab (R4)
 *   3. `+` menu cannot duplicate an already-open kind (R8)
 *   4. Closing the active tab falls back to a deterministic
 *      neighbor; closing the only tab clears the dock.
 *   5. `pendingOpen` is consumed once and is staleness-checked.
 *   6. `setWidth` clamps to [280, 720].
 */
import { describe, expect, test } from 'vitest';
import {
  addTab,
  appDockReducer,
  clearPendingOpen,
  closeTab,
  freshPendingOpen,
  MIN_DOCK_WIDTH,
  PENDING_OPEN_STALE_MS,
  requestOpen,
  selectActiveDockTab,
  selectDockOpen,
  selectHasDockTab,
  setActive,
  setFullscreen,
  setOpen,
  setWidth,
  toggleOpen,
} from './appDock.slice';

describe('appDock slice', () => {
  test('initial state: collapsed + current-app tab open', () => {
    const s = appDockReducer(undefined, { type: '@@INIT' });
    expect(s.open).toBe(false);
    expect(s.tabs).toHaveLength(1);
    expect(s.tabs[0].kind).toBe('current-app');
    expect(s.activeTabId).toBe('current-app');
    expect(s.fullscreenTabId).toBeNull();
    expect(s.pendingOpen).toBeNull();
    expect(s.width).toBe(460);
  });

  test('toggleOpen flips open and clears full-screen on close', () => {
    let s = appDockReducer(undefined, { type: '@@INIT' });
    s = appDockReducer(s, setOpen(true));
    expect(s.open).toBe(true);
    s = appDockReducer(s, setFullscreen({ id: 'current-app' }));
    expect(s.fullscreenTabId).toBe('current-app');
    s = appDockReducer(s, setOpen(false));
    expect(s.open).toBe(false);
    expect(s.fullscreenTabId).toBeNull();
  });

  test('first expand focuses current-app (R4)', () => {
    let s = appDockReducer(undefined, { type: '@@INIT' });
    s = appDockReducer(s, toggleOpen());
    expect(s.open).toBe(true);
    expect(selectActiveDockTab({ appDock: s })?.kind).toBe('current-app');
  });

  test('addTab of an already-open kind focuses instead of duplicating (R8)', () => {
    let s = appDockReducer(undefined, { type: '@@INIT' });
    s = appDockReducer(s, addTab({ kind: 'space' }));
    expect(s.tabs.map((t) => t.kind)).toEqual(['current-app', 'space']);
    expect(s.activeTabId).toBe('space');
    s = appDockReducer(s, addTab({ kind: 'space' }));
    // still just one space tab
    expect(s.tabs.filter((t) => t.kind === 'space')).toHaveLength(1);
    expect(s.activeTabId).toBe('space');
  });

  test('addTab opens the dock if it was closed', () => {
    let s = appDockReducer(undefined, { type: '@@INIT' });
    expect(s.open).toBe(false);
    s = appDockReducer(s, addTab({ kind: 'browser' }));
    expect(s.open).toBe(true);
    expect(s.activeTabId).toBe('browser');
  });

  test('closeTab on the active tab falls back to the first remaining tab', () => {
    let s = appDockReducer(undefined, { type: '@@INIT' });
    s = appDockReducer(s, addTab({ kind: 'space' }));
    s = appDockReducer(s, addTab({ kind: 'browser' }));
    // active = browser
    s = appDockReducer(s, closeTab({ id: 'browser' }));
    expect(s.tabs.map((t) => t.kind)).toEqual(['current-app', 'space']);
    expect(s.activeTabId).toBe('current-app');
    s = appDockReducer(s, closeTab({ id: 'current-app' }));
    expect(s.tabs.map((t) => t.kind)).toEqual(['space']);
    expect(s.activeTabId).toBe('space');
  });

  test('closeTab on the only tab clears the dock', () => {
    let s = appDockReducer(undefined, { type: '@@INIT' });
    s = appDockReducer(s, closeTab({ id: 'current-app' }));
    expect(s.tabs).toHaveLength(0);
    expect(s.activeTabId).toBeNull();
  });

  test('setActive to an unknown id is a no-op', () => {
    const s = appDockReducer(undefined, setActive({ id: 'no-such-tab' }));
    expect(s.activeTabId).toBe('current-app');
  });

  test('setWidth clamps only the lower bound (v1.0.35+ no MAX)', () => {
    let s = appDockReducer(undefined, { type: '@@INIT' });
    s = appDockReducer(s, setWidth(123));
    expect(s.width).toBe(MIN_DOCK_WIDTH);
    // v1.0.35+ — MAX 已删，右栏可拖到任意宽度（含全屏）。
    s = appDockReducer(s, setWidth(9999));
    expect(s.width).toBe(9999);
    s = appDockReducer(s, setWidth(420));
    expect(s.width).toBe(420);
  });

  test('requestOpen sets pendingOpen and forces open=true', () => {
    let s = appDockReducer(undefined, { type: '@@INIT' });
    s = appDockReducer(s, requestOpen({ url: 'https://example.com' }));
    expect(s.open).toBe(true);
    expect(s.pendingOpen?.url).toBe('https://example.com');
    expect(typeof s.pendingOpen?.requestedAt).toBe('number');
  });

  test('clearPendingOpen nulls pendingOpen', () => {
    let s = appDockReducer(undefined, { type: '@@INIT' });
    s = appDockReducer(s, requestOpen({ absolutePath: '/tmp/x' }));
    s = appDockReducer(s, clearPendingOpen());
    expect(s.pendingOpen).toBeNull();
  });

  test('selectDockOpen reads the open flag', () => {
    const s = appDockReducer(undefined, { type: '@@INIT' });
    expect(selectDockOpen({ appDock: s })).toBe(false);
  });

  test('selectHasDockTab reports membership for the + menu', () => {
    const s = appDockReducer(undefined, { type: '@@INIT' });
    expect(selectHasDockTab('current-app')({ appDock: s })).toBe(true);
    expect(selectHasDockTab('space')({ appDock: s })).toBe(false);
    expect(selectHasDockTab('browser')({ appDock: s })).toBe(false);
  });
});

describe('freshPendingOpen', () => {
  test('returns null when pendingOpen is null', () => {
    const s = appDockReducer(undefined, { type: '@@INIT' });
    expect(freshPendingOpen(s)).toBeNull();
  });

  test('returns the pendingOpen when fresh', () => {
    let s = appDockReducer(undefined, { type: '@@INIT' });
    s = appDockReducer(s, requestOpen({ url: 'https://x' }));
    expect(freshPendingOpen(s)?.url).toBe('https://x');
  });

  test('returns null when stale (>5s old)', () => {
    let s = appDockReducer(undefined, { type: '@@INIT' });
    s = appDockReducer(s, requestOpen({ url: 'https://x' }));
    // Re-stamp the requestedAt to be ancient (Immer freezes the
    // state, so copy first instead of mutating in place).
    const stale: typeof s = {
      ...s,
      pendingOpen: {
        ...s.pendingOpen!,
        requestedAt: Date.now() - (PENDING_OPEN_STALE_MS + 100),
      },
    };
    expect(freshPendingOpen(stale)).toBeNull();
  });
});
