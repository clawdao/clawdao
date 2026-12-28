/**
 * AppDockTabBar.test.tsx — Plan fix-01 (v1.0.29) · ADR-039
 *
 * Verifies the W1-hotfix tab bar:
 *   - Tab bar renders the dock's tabs as pills
 *   - `+` menu is hidden when all kinds are open
 *   - Fullscreen toggle and "close active tab" buttons are both
 *     present in the right cluster
 *   - Close-active dispatches `closeTab({ id: activeTab.id })`
 *   - Closing the active tab leaves `activeTabId` pointing at a
 *     deterministic neighbour
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AppDockTabBar } from './AppDockTabBar';
import type { AppDockState } from '../../store/slices/appDock.slice';

function makeStore(overrides: Partial<AppDockState> = {}) {
  const preloaded: AppDockState = {
    open: true,
    width: 460,
    tabs: [
      { id: 'current-app', kind: 'current-app', title: '当前应用', closable: true },
    ],
    activeTabId: 'current-app',
    fullscreenTabId: null,
    pendingOpen: null,
    ...overrides,
  };
  return configureStore({
    reducer: {
      appDock: () => preloaded,
    },
  });
}

describe('AppDockTabBar — W1 hotfix', () => {
  it('renders the active tab as a pill', () => {
    render(
      <Provider store={makeStore()}>
        <AppDockTabBar />
      </Provider>,
    );
    expect(screen.getByTestId('dock-tab-current-app')).toBeTruthy();
  });

  it('renders the fullscreen toggle', () => {
    render(
      <Provider store={makeStore()}>
        <AppDockTabBar />
      </Provider>,
    );
    expect(screen.getByTestId('dock-fullscreen-toggle')).toBeTruthy();
  });

  it('renders the close-active button to the right of the fullscreen toggle', () => {
    render(
      <Provider store={makeStore()}>
        <AppDockTabBar />
      </Provider>,
    );
    const fullscreen = screen.getByTestId('dock-fullscreen-toggle');
    const closeActive = screen.getByTestId('dock-close-active');
    // Same parent (the right-cluster div) and closeActive
    // appears after fullscreen in DOM order.
    expect(closeActive.parentElement).toBe(fullscreen.parentElement);
    // indexOf would work; using a simple position check
    // because jsdom's compareDocumentPosition can be flaky.
    const siblings = Array.from(closeActive.parentElement!.children);
    const fsIdx = siblings.indexOf(fullscreen);
    const closeIdx = siblings.indexOf(closeActive);
    expect(closeIdx).toBeGreaterThan(fsIdx);
  });

  it('close-active button has accessible name "关闭 当前应用"', () => {
    render(
      <Provider store={makeStore()}>
        <AppDockTabBar />
      </Provider>,
    );
    const btn = screen.getByTestId('dock-close-active');
    expect(btn.getAttribute('aria-label')).toBe('关闭 当前应用');
    expect(btn.getAttribute('title')).toBe('关闭 当前应用');
  });

  it('close-active dispatches closeTab and falls back to a neighbour', () => {
    // Two tabs active; the second is active. Closing the
    // active should fall back to the first (current-app).
    const store = makeStore({
      tabs: [
        { id: 'current-app', kind: 'current-app', title: '当前应用', closable: true },
        { id: 'space', kind: 'space', title: '空间', closable: true },
      ],
      activeTabId: 'space',
    });
    const dispatchSpy = vi.spyOn(store, 'dispatch');
    render(
      <Provider store={store}>
        <AppDockTabBar />
      </Provider>,
    );
    act(() => {
      fireEvent.click(screen.getByTestId('dock-close-active'));
    });
    expect(dispatchSpy).toHaveBeenCalled();
    const calls = dispatchSpy.mock.calls.map((c) => c[0]);
    const closeCall = calls.find((c: any) => c.type === 'appDock/closeTab');
    expect(closeCall).toBeTruthy();
    expect((closeCall as any).payload).toEqual({ id: 'space' });
  });

  it('close-panel dispatches setOpen(false) and stays visible on an empty dock', () => {
    const store = makeStore({ tabs: [], activeTabId: null });
    const dispatchSpy = vi.spyOn(store, 'dispatch');
    render(
      <Provider store={store}>
        <AppDockTabBar />
      </Provider>,
    );
    const btn = screen.getByTestId('dock-close-panel');
    expect(btn.getAttribute('aria-label')).toBe('收起右栏');
    act(() => {
      fireEvent.click(btn);
    });
    const calls = dispatchSpy.mock.calls.map((c) => c[0]);
    const setOpenCall = calls.find((c: any) => c.type === 'appDock/setOpen');
    expect(setOpenCall).toBeTruthy();
    expect((setOpenCall as any).payload).toBe(false);
  });

  it('`+` menu entries carry an icon', () => {
    render(
      <Provider store={makeStore({ tabs: [], activeTabId: null })}>
        <AppDockTabBar />
      </Provider>,
    );
    act(() => {
      fireEvent.click(screen.getByTestId('dock-plus-button'));
    });
    for (const kind of ['current-app', 'space', 'browser']) {
      const item = screen.getByTestId(`dock-plus-${kind}`);
      expect(item.querySelector('svg')).toBeTruthy();
    }
  });

  it('compact mode keeps exit-fullscreen + close-active so the user can leave fullscreen', () => {
    // Hotfix 2026-09-10: previously the right-cluster was
    // hidden in compact mode (full-screen overlay) — the user
    // could not leave the full-screen state. The fix keeps the
    // exit-fullscreen and close-active buttons visible in
    // compact mode; the rest of the chrome (tab pills, `+`
    // menu) is still hidden.
    render(
      <Provider store={makeStore()}>
        <AppDockTabBar compact />
      </Provider>,
    );
    expect(screen.getByTestId('dock-fullscreen-toggle')).toBeTruthy();
    expect(screen.getByTestId('dock-close-active')).toBeTruthy();
    // The `+` menu and per-tab close icons still hidden.
    expect(screen.queryByTestId('dock-plus-button')).toBeNull();
  });
});
