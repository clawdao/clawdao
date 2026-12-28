/**
 * components/app-dock/AppDockTabBar.tsx — Plan fix-01 (v1.0.29) · ADR-039
 *
 * Tab bar for the App Right Dock. Each tab kind is unique (R8):
 * opening one of a kind that is already open just focuses it.
 * The `+` menu shows the kinds that are not yet open.
 *
 * 2026-09-10 — W1: skeleton with full state-machine wiring. Tabs
 * are placeholders; the dock itself is fully functional (open /
 * close / focus / full-screen / width / +menu / dedup).
 */
import React, { useCallback, useMemo, useState } from 'react';
import {
  FolderOpenIcon,
  GlobeAltIcon,
  PuzzlePieceIcon,
} from '@heroicons/react/24/solid';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import {
  ALL_DOCK_TAB_KINDS,
  DOCK_TAB_TITLES,
  addTab,
  closeTab,
  selectActiveDockTab,
  selectDockActiveTabId,
  selectDockFullscreenTabId,
  selectDockTabs,
  setActive,
  setFullscreen,
  setOpen,
  type DockTab,
  type DockTabKind,
} from '../../store/slices/appDock.slice';

/**
 * Icon per `+` menu entry. Matches the left sidebar's vocabulary
 * (应用 = puzzle piece, 空间 = open folder) so the menu reads as
 * the same concept the user already knows; browser gets the globe.
 * Kept here rather than in the slice so the slice stays React-free.
 */
const DOCK_TAB_ICONS = {
  'current-app': PuzzlePieceIcon,
  space: FolderOpenIcon,
  browser: GlobeAltIcon,
} as const;

function PlusIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" {...props}>
      <path d="M8 3v10M3 8h10" strokeLinecap="round" />
    </svg>
  );
}

function CloseIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" {...props}>
      <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
    </svg>
  );
}

/** 「》」— 收起整个右栏。用双箭头而不是 ✕，避免和「关闭当前
 *  tab」的 ✕ 看起来是同一个动作。 */
function CollapseRightIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" {...props}>
      <path
        d="M3.5 3.5L8 8l-4.5 4.5M8.5 3.5L13 8l-4.5 4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function FullscreenIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" {...props}>
      <path d="M3 6V3h3M13 6V3h-3M3 10v3h3M13 10v3h-3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ExitFullscreenIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" {...props}>
      <path d="M6 3v3H3M10 3v3h3M6 13v-3H3M10 13v-3h3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export interface AppDockTabBarProps {
  /** When true, the bar renders compactly (no close button on the
   *  active tab) and the `+` menu is hidden — used inside
   *  full-screen mode. */
  compact?: boolean;
}

export function AppDockTabBar({ compact = false }: AppDockTabBarProps): React.ReactElement {
  const dispatch = useAppDispatch();
  const tabs = useAppSelector(selectDockTabs);
  const activeId = useAppSelector(selectDockActiveTabId);
  const fullscreenId = useAppSelector(selectDockFullscreenTabId);
  const activeTab = useAppSelector(selectActiveDockTab);
  const [plusOpen, setPlusOpen] = useState(false);

  const openKinds = useMemo(() => new Set(tabs.map((t) => t.kind)), [tabs]);
  const availableKinds = useMemo(
    () => ALL_DOCK_TAB_KINDS.filter((k) => !openKinds.has(k)),
    [openKinds],
  );

  const onAdd = useCallback(
    (kind: DockTabKind) => {
      dispatch(addTab({ kind }));
      setPlusOpen(false);
    },
    [dispatch],
  );

  const onClose = useCallback(
    (id: string, e: React.MouseEvent) => {
      e.stopPropagation();
      dispatch(closeTab({ id }));
    },
    [dispatch],
  );

  const onToggleFullscreen = useCallback(() => {
    if (!activeTab) return;
    dispatch(setFullscreen({ id: fullscreenId === activeTab.id ? null : activeTab.id }));
  }, [dispatch, activeTab, fullscreenId]);

  return (
    <div
      className="flex items-center gap-1 px-2 h-9 border-b border-claude-border bg-claude-surface shrink-0 select-none"
      data-testid="dock-tab-bar"
    >
      {tabs.map((tab) => (
        <DockTabPill
          key={tab.id}
          tab={tab}
          active={tab.id === activeId}
          onSelect={() => dispatch(setActive({ id: tab.id }))}
          onClose={tab.closable && !compact ? (e) => onClose(tab.id, e) : undefined}
        />
      ))}
      {!compact && availableKinds.length > 0 && (
        <div className="relative ml-1">
          <button
            onClick={() => setPlusOpen((v) => !v)}
            className="w-6 h-6 rounded flex items-center justify-center text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text"
            title="打开新 tab"
            aria-label="打开新 Dock tab"
            data-testid="dock-plus-button"
          >
            <PlusIcon className="w-3.5 h-3.5" />
          </button>
          {plusOpen && (
            <div
              className="absolute right-0 top-7 z-20 min-w-[120px] rounded-md border border-claude-border bg-claude-surface shadow-lg py-1"
              onMouseLeave={() => setPlusOpen(false)}
              data-testid="dock-plus-menu"
            >
              {availableKinds.map((kind) => {
                const Icon = DOCK_TAB_ICONS[kind];
                return (
                  <button
                    key={kind}
                    onClick={() => onAdd(kind)}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-claude-text hover:bg-claude-surfaceInset"
                    data-testid={`dock-plus-${kind}`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0 text-claude-textSecondary" />
                    {DOCK_TAB_TITLES[kind]}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
      <div className="ml-auto flex items-center gap-0.5">
        {/* Hotfix 2026-09-10 — In compact mode (full-screen
            overlay) the user previously had no way to leave the
            full-screen state: the right cluster was hidden. The
            exit-fullscreen + close-active icons must remain
            visible in compact mode so the user can recover. We
            keep the rest of the chrome (tab pills, `+` menu)
            hidden in compact mode, but the right cluster stays. */}
        {activeTab && (
          <button
            onClick={onToggleFullscreen}
            className="w-6 h-6 rounded flex items-center justify-center text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text"
            title={fullscreenId === activeTab.id ? '退出全屏' : '全屏当前 tab'}
            data-testid="dock-fullscreen-toggle"
          >
            {fullscreenId === activeTab.id ? (
              <ExitFullscreenIcon className="w-3.5 h-3.5" />
            ) : (
              <FullscreenIcon className="w-3.5 h-3.5" />
            )}
          </button>
        )}
        {activeTab && activeTab.closable && (
          <button
            onClick={() => dispatch(closeTab({ id: activeTab.id }))}
            className="w-6 h-6 rounded flex items-center justify-center text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text"
            title={`关闭 ${activeTab.title}`}
            aria-label={`关闭 ${activeTab.title}`}
            data-testid="dock-close-active"
          >
            <CloseIcon className="w-3.5 h-3.5" />
          </button>
        )}
        {/* 2026-09-16 — 收起整个右栏。页头的 DockToggleButton 不显眼，
            用户在空态下找不到收栏入口。`ml-1 border-l` 把它和上面
            「关闭当前 tab」的 tab 级操作分开。 */}
        <button
          onClick={() => dispatch(setOpen(false))}
          className="ml-1 border-l border-claude-border/60 w-6 h-6 rounded flex items-center justify-center text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text"
          title="收起右栏"
          aria-label="收起右栏"
          data-testid="dock-close-panel"
        >
          <CollapseRightIcon className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

interface DockTabPillProps {
  tab: DockTab;
  active: boolean;
  onSelect: () => void;
  onClose?: (e: React.MouseEvent) => void;
}

function DockTabPill({ tab, active, onSelect, onClose }: DockTabPillProps): React.ReactElement {
  return (
    <button
      onClick={onSelect}
      className={`group h-6 px-2 inline-flex items-center gap-1 rounded text-xs font-medium transition-colors ${
        active
          ? 'bg-claude-accent/15 text-claude-accent'
          : 'text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text'
      }`}
      data-testid={`dock-tab-${tab.kind}`}
      data-active={active ? 'true' : 'false'}
    >
      <span className="truncate max-w-[80px]">{tab.title}</span>
      {onClose && (
        <span
          role="button"
          aria-label={`关闭 ${tab.title}`}
          onClick={onClose}
          className="ml-0.5 -mr-1 w-3.5 h-3.5 rounded-sm flex items-center justify-center hover:bg-claude-accent/20"
          data-testid={`dock-tab-close-${tab.kind}`}
        >
          <CloseIcon className="w-2.5 h-2.5" />
        </span>
      )}
    </button>
  );
}
