/**
 * store/slices/appDock.slice.ts — Plan fix-01 (v1.0.29) · ADR-039
 *
 * Drives the new "App Right Dock" — a right column shared by the
 * boss stage (`activeView === 'stage'`) and the session panel
 * (`activeView === 'sessions'`). Each tab (current-app / space /
 * browser) is independent and the dock is collapsed by
 * default. R15 (product link → in-dock browse) is wired via
 * `pendingOpen` — the dock is the one and only destination for clicks
 * on `ProductLink`.
 *
 * Why Redux (not useState in AppDockLayout)?
 *   - The dock's `open` / `activeTabId` / `pendingOpen` must survive
 *     the user toggling between boss stage and session panel. Both
 *     pages mount the same `AppDockLayout`; useState would reset
 *     every route change.
 *   - `ProductLink` is rendered deep inside `ChatBubble` (markdown
 *     anchor replacement). A click handler that dispatches a Redux
 *     action keeps the click origin decoupled from the dock's mount
 *     point.
 *   - `pendingOpen` is consumed by the target tab regardless of
 *     whether that tab is currently mounted; persistence across
 *     remounts is therefore built in.
 *
 * 2026-09-10 — W1 最小可交付：状态机骨架 + R15 `pendingOpen` 占位。
 */
import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export type DockTabKind = 'current-app' | 'space' | 'browser';

export interface DockTab {
  /** Stable id; for built-in kinds we use the kind itself. */
  id: string;
  kind: DockTabKind;
  title: string;
  closable: boolean;
}

/**
 * Pending "open this in the dock" request, dispatched by
 * `dockOpener.openProductTarget` (see services/appDock/dockOpener.ts).
 * The dock ensures the matching tab, focuses it, and the target tab
 * consumes the request on mount/activation.
 *
 * Staleness is enforced via `requestedAt`: requests older than 5s
 * are treated as stale and ignored, so a long-idle tab can never be
 * hijacked by an ancient pending request.
 */
export interface PendingOpen {
  url?: string;
  absolutePath?: string;
  reveal?: 'preview' | 'reveal-in-tree';
  requestedAt: number;
}

export interface AppDockState {
  /** Whether the dock column is visible. Always `false` on app
   *  start (see plan §4.2 "应用首次启动 → 右栏收起"). */
  open: boolean;
  /** Pixel width in the 280-720 range. Persisted across restarts. */
  width: number;
  /** Open tabs, in display order. Each kind at most once. */
  tabs: DockTab[];
  /** Currently focused tab; `null` when no tabs are open. */
  activeTabId: string | null;
  /** Tab id currently in full-screen mode; `null` when not in
   *  full-screen. Full-screen is per-tab and only collapses the
   *  left/right chrome — it does not change `tabs` or
   *  `activeTabId`. */
  fullscreenTabId: string | null;
  /** Set when something (ProductLink click, ProjectCard 「主页」,
   *  +menu, etc.) wants the dock to surface a specific target.
   *  Cleared by the target tab after consumption. */
  pendingOpen: PendingOpen | null;
}

/* ------------------------------------------------------------------ */
/* Constants                                                          */
/* ------------------------------------------------------------------ */

export const DOCK_TAB_TITLES: Record<DockTabKind, string> = {
  'current-app': '当前应用',
  space: '空间',
  browser: '浏览器',
};

export const DOCK_TAB_IDS: Record<DockTabKind, string> = {
  'current-app': 'current-app',
  space: 'space',
  browser: 'browser',
};

export const ALL_DOCK_TAB_KINDS: DockTabKind[] = [
  'current-app',
  'space',
  'browser',
];

export const MIN_DOCK_WIDTH = 280;
// v1.0.35+ — 删 MAX 上限（用户批注 2026-09-16：右栏可拖到任意大小、一直拉到全屏）。
// 保留 MIN 防止 dock 把主区挤没。
export const DEFAULT_DOCK_WIDTH = 460;
export const PENDING_OPEN_STALE_MS = 5_000;

/* ------------------------------------------------------------------ */
/* Initial state                                                      */
/* ------------------------------------------------------------------ */

const initialState: AppDockState = {
  open: false,
  width: DEFAULT_DOCK_WIDTH,
  tabs: [
    {
      id: DOCK_TAB_IDS['current-app'],
      kind: 'current-app',
      title: DOCK_TAB_TITLES['current-app'],
      closable: true,
    },
  ],
  activeTabId: DOCK_TAB_IDS['current-app'],
  fullscreenTabId: null,
  pendingOpen: null,
};

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function clampWidth(w: number): number {
  if (!Number.isFinite(w)) return DEFAULT_DOCK_WIDTH;
  return Math.max(MIN_DOCK_WIDTH, Math.round(w));
}

function findActiveNeighbor(tabs: DockTab[], removedId: string | null): string | null {
  if (tabs.length === 0) return null;
  // pick first; deterministic, no dependence on previous active.
  return tabs[0].id;
}

/* ------------------------------------------------------------------ */
/* Slice                                                              */
/* ------------------------------------------------------------------ */

const appDockSlice = createSlice({
  name: 'appDock',
  initialState,
  reducers: {
    setOpen(state, action: PayloadAction<boolean>) {
      state.open = action.payload;
      // Exit full-screen when collapsing to avoid an invisible
      // full-screen overlay lingering.
      if (!state.open) state.fullscreenTabId = null;
    },
    toggleOpen(state) {
      state.open = !state.open;
      if (!state.open) state.fullscreenTabId = null;
    },
    setWidth(state, action: PayloadAction<number>) {
      state.width = clampWidth(action.payload);
    },
    /**
     * Add a tab of the given kind. If a tab of the same kind is
     * already open, focus it instead of creating a duplicate (R8).
     */
    addTab(state, action: PayloadAction<{ kind: DockTabKind }>) {
      const { kind } = action.payload;
      const existing = state.tabs.find((t) => t.kind === kind);
      if (existing) {
        state.activeTabId = existing.id;
        state.open = true;
        return;
      }
      const id = DOCK_TAB_IDS[kind];
      const tab: DockTab = {
        id,
        kind,
        title: DOCK_TAB_TITLES[kind],
        closable: true,
      };
      state.tabs.push(tab);
      state.activeTabId = id;
      state.open = true;
    },
    /**
     * Close a tab. If it was active, fall back to a deterministic
     * neighbor. `null` close id = close all tabs (used by
     * "全部关闭" if we add it later; safe to keep available now).
     */
    closeTab(state, action: PayloadAction<{ id: string | null }>) {
      const { id } = action.payload;
      if (id === null) {
        state.tabs = [];
        state.activeTabId = null;
        state.fullscreenTabId = null;
        return;
      }
      const idx = state.tabs.findIndex((t) => t.id === id);
      if (idx < 0) return;
      const wasActive = state.activeTabId === id;
      state.tabs.splice(idx, 1);
      if (state.fullscreenTabId === id) state.fullscreenTabId = null;
      if (wasActive) {
        state.activeTabId = findActiveNeighbor(state.tabs, id);
      }
    },
    setActive(state, action: PayloadAction<{ id: string | null }>) {
      const { id } = action.payload;
      if (id !== null && !state.tabs.some((t) => t.id === id)) return;
      state.activeTabId = id;
    },
    setFullscreen(state, action: PayloadAction<{ id: string | null }>) {
      const { id } = action.payload;
      if (id !== null && !state.tabs.some((t) => t.id === id)) return;
      state.fullscreenTabId = id;
    },
    /**
     * Mark a "user wants this in the dock" request. Caller is
     * responsible for first dispatching `addTab` (or trusting the
     * dock to do so) so the target tab is mounted/active.
     */
    requestOpen(state, action: PayloadAction<Omit<PendingOpen, 'requestedAt'>>) {
      state.pendingOpen = { ...action.payload, requestedAt: Date.now() };
      state.open = true;
    },
    /** Called by the target tab after it has consumed the request. */
    clearPendingOpen(state) {
      state.pendingOpen = null;
    },
  },
});

export const {
  setOpen,
  toggleOpen,
  setWidth,
  addTab,
  closeTab,
  setActive,
  setFullscreen,
  requestOpen,
  clearPendingOpen,
} = appDockSlice.actions;

export const appDockReducer = appDockSlice.reducer;

/* ------------------------------------------------------------------ */
/* Selectors                                                          */
/* ------------------------------------------------------------------ */

export interface RootSliceShape {
  appDock: AppDockState;
}

export const selectAppDock = (s: RootSliceShape) => s.appDock;
export const selectDockOpen = (s: RootSliceShape) => s.appDock.open;
export const selectDockWidth = (s: RootSliceShape) => s.appDock.width;
export const selectDockTabs = (s: RootSliceShape) => s.appDock.tabs;
export const selectDockActiveTabId = (s: RootSliceShape) => s.appDock.activeTabId;
export const selectDockFullscreenTabId = (s: RootSliceShape) => s.appDock.fullscreenTabId;
export const selectDockPendingOpen = (s: RootSliceShape) => s.appDock.pendingOpen;

export const selectActiveDockTab = (s: RootSliceShape) => {
  const { tabs, activeTabId } = s.appDock;
  if (!activeTabId) return null;
  return tabs.find((t) => t.id === activeTabId) ?? null;
};

export const selectFullscreenDockTab = (s: RootSliceShape) => {
  const { tabs, fullscreenTabId } = s.appDock;
  if (!fullscreenTabId) return null;
  return tabs.find((t) => t.id === fullscreenTabId) ?? null;
};

/**
 * Whether the dock currently contains a tab of the given kind.
 * Used by the `+` menu to disable already-open entries (R8).
 */
export const selectHasDockTab =
  (kind: DockTabKind) =>
  (s: RootSliceShape): boolean =>
    s.appDock.tabs.some((t) => t.kind === kind);

/**
 * Returns a PendingOpen only if it is fresh (within
 * PENDING_OPEN_STALE_MS). Stale requests are silently dropped so
 * the dock cannot be hijacked by an ancient event.
 */
export function freshPendingOpen(state: AppDockState): PendingOpen | null {
  if (!state.pendingOpen) return null;
  if (Date.now() - state.pendingOpen.requestedAt > PENDING_OPEN_STALE_MS) {
    return null;
  }
  return state.pendingOpen;
}
