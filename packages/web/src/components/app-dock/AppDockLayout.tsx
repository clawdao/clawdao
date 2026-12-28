/**
 * components/app-dock/AppDockLayout.tsx — Plan fix-01 (v1.0.29) · ADR-039
 *
 * Route-level wrapper shared by `activeView === 'stage'` and
 * `activeView === 'sessions'`. Renders the route's child (the
 * unmodified boss stage or the unmodified session panel) on the
 * left, and the new App Right Dock on the right.
 *
 * Why route-level, not App-global?
 *   - The dock's content (current app, space, browser) is only
 *     relevant in the boss stage and the session panel. Other
 *     routes (settings, capabilities, files, knowledge, apps,
 *     marketplace, …) have no business showing a dock column.
 *   - Wrapping here means a route switch (e.g. user clicks
 *     "settings") unmounts the dock and its PTY sessions can be
 *     cleanly torn down if/when we choose to. (W5 adds the
 *     lifecycle hooks; for now the dock unmounts cleanly.)
 *   - When the user toggles between `stage` and `sessions`, the
 *     `AppDockLayout` instance is reused (its parent key never
 *     changes), so dock state, including any active PTY, is
 *     preserved.
 *
 * 2026-09-10 — W1: minimal wrapper. Dock contents are placeholders;
 * the layout itself is the contract that the rest of the
 * implementation depends on.
 */
import React from 'react';
import { AppRightDock } from './AppRightDock';

export interface AppDockLayoutProps {
  /** Which route is currently mounted under the dock. */
  route: 'stage' | 'sessions';
  /** Shared app-tab state from App.tsx (forwarded to AppRightDock
   *  → BrowserTab in W4). */
  appTabs: Array<{ id: string; url: string; name: string }>;
  activeAppTabId: string | null;
  onSwitchAppTab: (id: string) => void;
  onCloseAppTab: (id: string) => void;
  onOpenAppTab: (url: string, name: string) => void;
  /**
   * 2026-09-10 (hotfix-2) — in-place URL replacement for the
   * active tab (URL bar submit, pending-open replacement of
   * the default `about:blank`). Optional so the legacy
   * BossPreviewPanel callsite keeps compiling. App.tsx wires
   * this for both `stage` and `sessions` mounts.
   */
  onReplaceCurrentTab?: (url: string, name: string) => void;
  /** Navigate to the dedicated "应用" view (forwarded to
   *  BrowserTab for empty-state CTAs in W4). */
  onNavigateApps: () => void;
  children: React.ReactNode;
}

export function AppDockLayout({
  route,
  appTabs,
  activeAppTabId,
  onSwitchAppTab,
  onCloseAppTab,
  onOpenAppTab,
  onReplaceCurrentTab,
  onNavigateApps,
  children,
}: AppDockLayoutProps): React.ReactElement {
  return (
    // v1.0.29 (fix-01 W1 hotfix) — use `h-full` (100% of
    // parent) instead of `flex-1`. The parent in App.tsx is
    // `<div className="ml-16 h-screen">` — it is NOT a flex
    // container, so `flex-1` collapses to 0 height and the
    // boss stage's Top Bar disappears off-screen. `h-full`
    // makes the dock layout fill the parent's `h-screen`
    // regardless of the parent's display mode, while
    // `min-h-0` keeps the inner scroll sane.
    //
    // 2026-09-10 (hotfix) — also add `relative` so the dock's
    // full-screen overlay (an `absolute inset-0` element
    // inside `AppRightDock`) is bounded to this layout instead
    // of the viewport. That keeps the global sidebar (老板 /
    // 员工 / 会话 / …) visible while a dock tab is full-screened.
    <div
      className="h-full flex flex-row min-h-0 min-w-0 relative"
      data-testid={`app-dock-layout-${route}`}
    >
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">{children}</div>
      <AppRightDock
        route={route}
        appTabs={appTabs}
        activeAppTabId={activeAppTabId}
        onSwitchAppTab={onSwitchAppTab}
        onCloseAppTab={onCloseAppTab}
        onOpenAppTab={onOpenAppTab}
        onReplaceCurrentTab={onReplaceCurrentTab}
        onNavigateApps={onNavigateApps}
      />
    </div>
  );
}
