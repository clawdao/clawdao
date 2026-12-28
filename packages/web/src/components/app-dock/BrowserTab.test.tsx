/**
 * BrowserTab.test.tsx — Plan fix-01 (v1.0.29) · ADR-039
 *
 * 2026-09-10 hotfix-2 regression lock: the auto-add default
 * tab contract plus the new URL bar / in-place replace
 * contract.
 *
 * Bug 1: React 18 StrictMode double-invokes effects on mount.
 * The first version of this hook used a `lastAutoTabRef`
 * that was only WRITTEN in the "skip" branch — so the
 * double mount saw `null` and added a second `about:blank`.
 * The fix flips an in-flight sentinel BEFORE the parent call;
 * the second mount sees it and bails. This file asserts that
 * `onOpenAppTab('about:blank', …)` is called exactly once.
 *
 * Bug 2: clicking 主页 from the apps view dispatched both a
 * `pendingOpen` and a default-tab auto-add. Result: two
 * stacked tabs (default + homepage). The fix has two halves:
 *   - auto-add skips when a `pending.url` is in flight;
 *   - when a pending open arrives and the only existing tab
 *     is the `about:blank` default, the pending path REPLACES
 *     it via `onReplaceCurrentTab` instead of stacking.
 *
 * URL bar: must be a real <input> (not a static <div>), and
 * Enter must commit a normalized URL.
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { act, fireEvent, render } from '@testing-library/react';
import { BrowserTab, type DockAppTab } from './BrowserTab';
import type { AppDockState } from '../../store/slices/appDock.slice';

// 2026-09-10 — heavy deps. useBoundAppForDock reads multiple
// slices (ceoChat, project, session); useProjectRuntime opens
// a Tauri event listener. Both are irrelevant here, so mock
// them out.
vi.mock('../../hooks/useBoundAppForDock', () => ({
  useBoundAppForDock: () => ({ project: null, label: '', source: null }),
}));
vi.mock('../../services/project/useProjectRuntime', () => ({
  useProjectRuntime: () => ({
    runState: 'stopped',
    pid: null,
    entryUrl: null,
    error: null,
    start: vi.fn(async () => true),
    stop: vi.fn(async () => undefined),
  }),
}));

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

interface RenderOpts {
  appTabs: DockAppTab[];
  activeAppTabId: string | null;
  pending?: { url: string; reveal?: 'preview' | 'reveal-in-tree'; requestedAt: number } | null;
  onOpenAppTab?: (url: string, name: string) => void;
  onReplaceCurrentTab?: (url: string, name: string) => void;
  onCloseAppTab?: (id: string) => void;
  onSwitchAppTab?: (id: string) => void;
}

function renderBrowserTab(opts: RenderOpts) {
  const onOpenAppTab = opts.onOpenAppTab ?? vi.fn();
  const onReplaceCurrentTab = opts.onReplaceCurrentTab ?? vi.fn();
  const onCloseAppTab = opts.onCloseAppTab ?? vi.fn();
  const onSwitchAppTab = opts.onSwitchAppTab ?? vi.fn();
  const onNavigateApps = vi.fn();
  return {
    onOpenAppTab,
    onReplaceCurrentTab,
    onCloseAppTab,
    onSwitchAppTab,
    onNavigateApps,
    ...render(
      <Provider store={makeStore({ pendingOpen: opts.pending ?? null })}>
        <BrowserTab
          route="stage"
          appTabs={opts.appTabs}
          activeAppTabId={opts.activeAppTabId}
          onSwitchAppTab={onSwitchAppTab}
          onCloseAppTab={onCloseAppTab}
          onOpenAppTab={onOpenAppTab}
          onReplaceCurrentTab={onReplaceCurrentTab}
          onNavigateApps={onNavigateApps}
        />
      </Provider>,
    ),
  };
}

describe('BrowserTab — 2026-09-10 default-tab hotfix-2', () => {
  it('auto-creates a single `about:blank` tab when the browser mounts empty', () => {
    const onOpenAppTab = vi.fn();
    renderBrowserTab({
      appTabs: [],
      activeAppTabId: null,
      onOpenAppTab,
    });
    expect(onOpenAppTab).toHaveBeenCalledTimes(1);
    expect(onOpenAppTab).toHaveBeenCalledWith('about:blank', '新标签页');
  });

  it('does NOT auto-create when the user already has a tab open', () => {
    const onOpenAppTab = vi.fn();
    renderBrowserTab({
      appTabs: [{ id: 't1', url: 'http://localhost:3000', name: 'demo' }],
      activeAppTabId: 't1',
      onOpenAppTab,
    });
    expect(onOpenAppTab).not.toHaveBeenCalled();
  });

  it('does NOT auto-create when a pendingOpen is in flight', async () => {
    // 2026-09-10 hotfix-2 — the user clicked 主页 from the
    // apps view, which dispatched a `requestOpen({ url })`
    // before the browser tab mounted. Auto-adding a default
    // here would create the "2 tabs" stack. We let the
    // pending path own the tab creation.
    const onOpenAppTab = vi.fn();
    renderBrowserTab({
      appTabs: [],
      activeAppTabId: null,
      pending: { url: 'http://localhost:3000', requestedAt: Date.now() },
      onOpenAppTab,
    });
    // The pending useEffect ran synchronously on mount and
    // called onOpenAppTab for the homepage URL. The name
    // falls back to the URL hostname (no `bound.project` in
    // this test's mock).
    expect(onOpenAppTab).toHaveBeenCalledWith('http://localhost:3000', 'localhost');
    // The default `about:blank` must NOT have been added.
    const defaultCalls = onOpenAppTab.mock.calls.filter(
      ([url]) => url === 'about:blank',
    );
    expect(defaultCalls).toHaveLength(0);
  });

  it('replaces the auto-created default when a pending homepage arrives', () => {
    // Bug: previously the user clicked 主页 and ended up with
    // TWO tabs (default `about:blank` + the homepage URL). The
    // fix has the pending path call onReplaceCurrentTab when
    // the only existing tab is the default — so the homepage
    // REPLACES the default, not stacks on top of it.
    const onOpenAppTab = vi.fn();
    const onReplaceCurrentTab = vi.fn();
    renderBrowserTab({
      // Simulate "BrowserTab just mounted, auto-add already
      // happened this same render": one tab, the default.
      appTabs: [{ id: 'default-1', url: 'about:blank', name: '新标签页' }],
      activeAppTabId: 'default-1',
      pending: { url: 'http://localhost:3000', requestedAt: Date.now() },
      onOpenAppTab,
      onReplaceCurrentTab,
    });
    // The pending path went through onReplaceCurrentTab, NOT
    // onOpenAppTab. Name is the URL hostname (no bound project).
    expect(onReplaceCurrentTab).toHaveBeenCalledWith(
      'http://localhost:3000',
      'localhost',
    );
    // No "open new tab" was issued.
    expect(onOpenAppTab).not.toHaveBeenCalled();
  });

  it('re-creates the default after the user closes the last tab (Chrome-like)', () => {
    // Scenario: user has the default tab, closes it. The
    // browser should auto-recreate another default so the UI
    // doesn't drop to the "暂无打开的应用" empty state.
    // The auto-add sentinel is reset whenever
    // `appTabs.length` becomes > 0, so the next "length === 0"
    // event can re-add.
    const onOpenAppTab = vi.fn();
    const { rerender } = render(
      <Provider store={makeStore()}>
        <BrowserTab
          route="stage"
          appTabs={[{ id: 't1', url: 'about:blank', name: '新标签页' }]}
          activeAppTabId="t1"
          onSwitchAppTab={vi.fn()}
          onCloseAppTab={vi.fn()}
          onOpenAppTab={onOpenAppTab}
          onReplaceCurrentTab={vi.fn()}
          onNavigateApps={vi.fn()}
        />
      </Provider>,
    );
    // First render: the default is already present, no auto-add.
    expect(onOpenAppTab).not.toHaveBeenCalled();
    // User closes the default → parent re-renders with [].
    act(() => {
      rerender(
        <Provider store={makeStore()}>
          <BrowserTab
            route="stage"
            appTabs={[]}
            activeAppTabId={null}
            onSwitchAppTab={vi.fn()}
            onCloseAppTab={vi.fn()}
            onOpenAppTab={onOpenAppTab}
            onReplaceCurrentTab={vi.fn()}
            onNavigateApps={vi.fn()}
          />
        </Provider>,
      );
    });
    // Now the auto-add must re-fire to give the user a fresh
    // blank tab to interact with.
    expect(onOpenAppTab).toHaveBeenCalledWith('about:blank', '新标签页');
  });
});

describe('BrowserTab — URL bar (2026-09-10 hotfix-2)', () => {
  it('renders the active tab URL in an <input> that the user can type into', () => {
    const { getByTestId } = renderBrowserTab({
      appTabs: [{ id: 't1', url: 'http://localhost:3000', name: 'demo' }],
      activeAppTabId: 't1',
    });
    const input = getByTestId('dock-url-input') as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.value).toBe('http://localhost:3000');
  });

  it('commits a normalized URL on Enter (adds http:// for bare hosts)', () => {
    const onReplaceCurrentTab = vi.fn();
    const { getByTestId } = renderBrowserTab({
      appTabs: [{ id: 't1', url: 'about:blank', name: '新标签页' }],
      activeAppTabId: 't1',
      onReplaceCurrentTab,
    });
    const input = getByTestId('dock-url-input') as HTMLInputElement;
    act(() => {
      fireEvent.change(input, { target: { value: 'localhost:5173' } });
    });
    act(() => {
      fireEvent.keyDown(input, { key: 'Enter' });
      fireEvent.blur(input);
    });
    expect(onReplaceCurrentTab).toHaveBeenCalledWith(
      'http://localhost:5173',
      'localhost:5173',
    );
  });

  it('treats a single word with no dot as a DuckDuckGo search', () => {
    const onReplaceCurrentTab = vi.fn();
    const { getByTestId } = renderBrowserTab({
      appTabs: [{ id: 't1', url: 'about:blank', name: '新标签页' }],
      activeAppTabId: 't1',
      onReplaceCurrentTab,
    });
    const input = getByTestId('dock-url-input') as HTMLInputElement;
    act(() => {
      fireEvent.change(input, { target: { value: 'clawdao agent runtime' } });
    });
    act(() => {
      fireEvent.keyDown(input, { key: 'Enter' });
      fireEvent.blur(input);
    });
    expect(onReplaceCurrentTab).toHaveBeenCalledTimes(1);
    const [url, name] = onReplaceCurrentTab.mock.calls[0];
    expect(url).toMatch(/^https:\/\/duckduckgo\.com\/\?q=clawdao/);
    expect(name).toBe('clawdao agent runtime');
  });

  it('Escape reverts the input to the canonical tab URL', () => {
    const onReplaceCurrentTab = vi.fn();
    const { getByTestId } = renderBrowserTab({
      appTabs: [{ id: 't1', url: 'http://localhost:3000', name: 'demo' }],
      activeAppTabId: 't1',
      onReplaceCurrentTab,
    });
    const input = getByTestId('dock-url-input') as HTMLInputElement;
    act(() => {
      fireEvent.change(input, { target: { value: 'something-else' } });
    });
    expect(input.value).toBe('something-else');
    act(() => {
      fireEvent.keyDown(input, { key: 'Escape' });
    });
    expect(input.value).toBe('http://localhost:3000');
    expect(onReplaceCurrentTab).not.toHaveBeenCalled();
  });
});
