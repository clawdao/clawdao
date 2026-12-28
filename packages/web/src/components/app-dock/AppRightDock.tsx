/**
 * components/app-dock/AppRightDock.tsx — Plan fix-01 (v1.0.29) · ADR-039
 *
 * Outer shell of the App Right Dock. Renders the tab bar, the
 * active tab's body, a draggable left edge for width resize, and
 * the full-screen overlay for whichever tab is in full-screen
 * mode. The dock is owned by `AppDockLayout` (its only mount
 * point) and is hidden entirely when `open === false`.
 *
 * 2026-09-10 — W1: full state-machine wiring (open / close / +
 * menu / full-screen / width drag / Esc to exit full-screen /
 * auto-focus on pendingOpen). Tab bodies are placeholders.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import {
  freshPendingOpen,
  MIN_DOCK_WIDTH,
  selectActiveDockTab,
  selectDockFullscreenTabId,
  selectDockOpen,
  selectDockPendingOpen,
  selectDockWidth,
  setFullscreen,
  setWidth,
} from '../../store/slices/appDock.slice';
import { AppDockTabBar } from './AppDockTabBar';
import { BrowserTab } from './BrowserTab';
import { CurrentAppTab } from './CurrentAppTab';
import { SpaceTab } from './SpaceTab';

function ctxForBody(p: AppRightDockProps) {
  return {
    appTabs: p.appTabs ?? [],
    activeAppTabId: p.activeAppTabId ?? null,
    onSwitchAppTab: p.onSwitchAppTab ?? (() => {}),
    onCloseAppTab: p.onCloseAppTab ?? (() => {}),
    onOpenAppTab: p.onOpenAppTab ?? (() => {}),
    onReplaceCurrentTab: p.onReplaceCurrentTab,
    onNavigateApps: p.onNavigateApps ?? (() => {}),
  };
}

function renderTabBody(
  route: 'stage' | 'sessions',
  kind: string,
  ctx: {
    appTabs: any[];
    activeAppTabId: string | null;
    onSwitchAppTab: (id: string) => void;
    onCloseAppTab: (id: string) => void;
    onOpenAppTab: (url: string, name: string) => void;
    onReplaceCurrentTab?: (url: string, name: string) => void;
    onNavigateApps: () => void;
  },
): React.ReactElement {
  switch (kind) {
    case 'current-app':
      return <CurrentAppTab route={route} />;
    case 'space':
      return <SpaceTab />;
    case 'browser':
      return (
        <BrowserTab
          route={route}
          appTabs={ctx.appTabs}
          activeAppTabId={ctx.activeAppTabId}
          onSwitchAppTab={ctx.onSwitchAppTab}
          onCloseAppTab={ctx.onCloseAppTab}
          onOpenAppTab={ctx.onOpenAppTab}
          onReplaceCurrentTab={ctx.onReplaceCurrentTab}
          onNavigateApps={ctx.onNavigateApps}
        />
      );
    default:
      return <div className="p-3 text-xs text-claude-textTertiary">未知 tab: {kind}</div>;
  }
}

export interface AppRightDockProps {
  /** Route context — forwarded to the active tab in W2. W1 unused. */
  route: 'stage' | 'sessions';
  /** Shared app-tab state from App.tsx (consumed by BrowserTab in
   *  W4). */
  appTabs: Array<{ id: string; url: string; name: string }>;
  activeAppTabId: string | null;
  onSwitchAppTab: (id: string) => void;
  onCloseAppTab: (id: string) => void;
  onOpenAppTab: (url: string, name: string) => void;
  /**
   * 2026-09-10 (hotfix-2) — in-place URL replacement for the
   * active tab. Optional so callers (legacy BossPreviewPanel)
   * that don't have a setter don't break.
   */
  onReplaceCurrentTab?: (url: string, name: string) => void;
  /** Navigate to the dedicated "应用" view (used for empty-state
   *  CTAs in BrowserTab). */
  onNavigateApps: () => void;
}

export function AppRightDock(props: AppRightDockProps): React.ReactElement | null {
  const dispatch = useAppDispatch();
  const open = useAppSelector(selectDockOpen);
  const width = useAppSelector(selectDockWidth);
  const activeTab = useAppSelector(selectActiveDockTab);
  const fullscreenId = useAppSelector(selectDockFullscreenTabId);
  const pendingRaw = useAppSelector(selectDockPendingOpen);

  // Auto-focus: when pendingOpen is set and the matching tab is
  // mounted, focus it. The actual consumption (file reveal / URL
  // navigation) happens inside the tab via W2/W4 logic; here we
  // just ensure visibility.
  useEffect(() => {
    if (!open || !pendingRaw) return;
    const fresh = freshPendingOpen({
      open,
      width,
      tabs: [],
      activeTabId: null,
      fullscreenTabId: null,
      pendingOpen: pendingRaw,
    });
    if (!fresh) return;
    // pendingRaw is fresh; the dispatcher in openProductTarget
    // already called addTab + requestOpen, so the target tab is
    // mounted. We rely on each tab's own effect to consume
    // pendingOpen. Nothing to do here for W1 beyond the
    // already-applied `setOpen(true)` that requestOpen performed.
  }, [open, pendingRaw, width]);

  // Esc exits full-screen.
  useEffect(() => {
    if (!fullscreenId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        dispatch(setFullscreen({ id: null }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dispatch, fullscreenId]);

  // Width drag.
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  // 2026-09-10 (hotfix) — track whether the user is currently
  // mid-drag so the handle can switch into a "grabbing" visual
  // state. Without this the cursor is just `col-resize` even
  // while the user is actively dragging, which feels wrong
  // when the handle's hover highlight also fights with the
  // active drag highlight.
  const [dragging, setDragging] = useState(false);
  const onDragStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      // setPointerCapture 把后续 pointer events 都路由回当前 handle，
      // 解决 macOS 上 mousedown → mousemove 头几帧被浏览器当 click / OS drag
      // 候选造成的「粘滞」。同时 window 上的兜底监听保留一份，确保 mouseup
      // 不会因为 pointer capture 提前释放而漏掉。
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ponytail: setPointerCapture 在某些 Tauri/WebKit 版本上会抛
        // InvalidStateError（pointerId 已释放）。吞掉，走 window 兜底路径。
      }
      dragRef.current = { startX: e.clientX, startW: width };
      setDragging(true);
      const onMove = (ev: PointerEvent) => {
        const start = dragRef.current;
        if (!start) return;
        // v1.0.35+（用户批注 2026-09-16）：右栏 dock 可拖到任意大小，
        // 一直拉到全屏。不再设 MAX 上限；下限保留 MIN_DOCK_WIDTH 防止
        // 把整个主区挤没（MIN 已经在 slice clampWidth 里兜底，再拖就
        // 直接关掉 dock）。
        const delta = start.startX - ev.clientX;
        const next = Math.max(MIN_DOCK_WIDTH, start.startW + delta);
        dispatch(setWidth(next));
      };
      const onUp = (ev: PointerEvent) => {
        if ((ev as PointerEvent).pointerId !== undefined) {
          try {
            e.currentTarget.releasePointerCapture((ev as PointerEvent).pointerId);
          } catch {
            // ponytail: 释放失败（已释放 / element 已卸载）吞掉。
          }
        }
        dragRef.current = null;
        setDragging(false);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [dispatch, width],
  );

  if (!open) return null;

  // Full-screen overlay: the active tab's content fills the
  // AppDockLayout area (not the entire viewport). The global
  // sidebar (老板 / 员工 / 会话 / …) stays visible because the
  // overlay is `absolute inset-0` bounded to the `relative`
  // AppDockLayout parent (not `fixed`).
  if (fullscreenId && activeTab && fullscreenId === activeTab.id) {
    return (
      <div
        className="absolute inset-0 z-50 bg-claude-bg flex flex-col"
        data-testid="dock-fullscreen"
      >
        <AppDockTabBar compact />
        <div className="flex-1 min-h-0">{renderTabBody(props.route, activeTab.kind, ctxForBody(props))}</div>
      </div>
    );
  }

  return (
    <aside
      // 2026-09-10 hotfix-6: left rail is `border-l-2` (was
      // `border-l`) so the dock's left edge is visually
      // distinguishable from the global sidebar's right edge
      // (which uses `border-r border-claude-border/50`).
      // Combined with the always-visible grab dot on the
      // resize handle, the user can see at a glance that the
      // dock has a draggable left edge without hovering.
      className="flex flex-col border-l-2 border-claude-border bg-claude-surface h-full min-h-0 relative"
      style={{ width }}
      data-testid="app-right-dock"
    >
      {/*
        Resize handle (left edge of the right dock). The
        hit-area is widened to 8px (was 1px) so it's actually
        grabbable; the visible "rail" is a separate inner
        element that lights up on hover/drag for visual
        feedback. Both elements share the same onMouseDown so
        the user can grab anywhere in the 8px strip.

        2026-09-10 hotfix: prior implementation had `w-1` with
        a subtle `hover:bg-claude-accent/30` and no drag-time
        visual. Users reported "the divider doesn't move" —
        the actual drag worked but the hit area was 4px and
        there was no "you grabbed it" cue.
      */}
      <div
        // v1.0.35+ — 用 PointerEvent + setPointerCapture 替代 mousedown，
        // 解决 macOS WebKit 的 5px drag threshold（mousedown 后前 5px 视为
        // click / OS drag candidate，不触发 DOM mousemove → 用户感觉「粘滞」）。
        // setPointerCapture 把 pointer 后续事件都绑到本元素，不再依赖 window 兜底，
        // 鼠标拖到 dock 外部也不会丢事件。
        onPointerDown={onDragStart}
        // ponytail: 明确关掉 native drag（HTML5 draggable + OS drag manager）。
        // Tauri dragDropEnabled=true 时 wry 会接管 mousedown 抢去做 OS drag，
        // 导致 macOS 上有 ~5px 起步延迟。draggable=false + preventDefault 拦掉
        // 启动路径后，pointer 事件就直接落到 DOM 拖拽逻辑上。
        draggable={false}
        onDragStart={(e) => e.preventDefault()}
        className={`group absolute left-0 top-0 bottom-0 w-2 -ml-1 cursor-col-resize z-10 select-none touch-none ${
          dragging ? 'cursor-col-resize' : ''
        }`}
        data-testid="dock-resize-handle"
        data-dragging={dragging ? 'true' : 'false'}
        role="separator"
        aria-orientation="vertical"
        aria-label="拖拽调整浏览器面板宽度"
        title="拖拽调整宽度"
      >
        {/* 2026-09-10 hotfix-6: the inner "rail" is no longer
            needed — the parent `<aside>`'s `border-l-2` is
            already the visible rail. We keep the wrapper as
            a hover/active affordance and let the grab dot
            (below) own the visual "you can grab this here"
            cue, always visible.

            hotfix-7: default colour is now neutral grey
            (`claude-border / claude-textTertiary`), only the
            hover / drag state tints to accent. The previous
            `bg-claude-accent/40` always-on tint made the
            divider read like an active UI element ("button
            on the rail") rather than a passive handle, which
            fought the "轻/重对比 with the left sidebar rail"
            intent. The grab affordance now lives in the
            three-state ramp: grey (idle) → grey-tall
            (hover) → accent (drag). */}
        <div
          className={`absolute inset-y-0 left-1 w-0.5 transition-colors duration-150 ${
            dragging
              ? 'bg-claude-accent'
              : 'bg-claude-textTertiary/60 group-hover:bg-claude-accent/70'
          }`}
        />
        {/* hotfix-7: grab dot default colour is neutral grey
            (`bg-claude-textTertiary`), only hover / drag tints
            to accent. The pill is the same size and animation
            ramp as before — what changed is just the default
            hue, so the divider reads as a quiet handle rather
            than a colored affordance when the user first looks
            at the dock. */}
        <div
          className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-all duration-150 ${
            dragging
              ? 'h-8 w-1 bg-claude-accent opacity-100'
              : 'h-6 w-1 bg-claude-textTertiary opacity-70 group-hover:h-8 group-hover:bg-claude-accent group-hover:opacity-100'
          }`}
        />
      </div>
      <AppDockTabBar />
      <div className="flex-1 min-h-0 overflow-hidden">
        {activeTab ? renderTabBody(props.route, activeTab.kind, ctxForBody(props)) : (
          <div className="h-full flex flex-col items-center justify-center text-claude-textTertiary text-xs p-4" data-testid="dock-empty">
            <div>没有打开的 tab</div>
            {/* 2026-09-16 — 空 dock 时 `+` 紧跟 tab 之后，即落在 tab
                条最左侧（有 tab 时才会跑到右边），所以这里说的是左上角。 */}
            <div className="mt-1">点击左上角 + 添加</div>
          </div>
        )}
      </div>
    </aside>
  );
}
