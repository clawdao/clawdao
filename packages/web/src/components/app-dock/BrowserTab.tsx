/**
 * components/app-dock/BrowserTab.tsx — Plan fix-01 (v1.0.29) · ADR-039
 *
 * W4 complete implementation of the "浏览器" Dock tab. The
 * iframe + URL bar + multi-tab UI is the migration target of
 * `BossPreviewPanel`'s browser mode (plan §5.4). Both the
 * dedicated `boss-preview` surface and the dock share the
 * `appTabs` state from `App.tsx`; the dock tab is the only
 * place that consumes it now, and `BossPreviewPanel` becomes
 * legacy.
 *
 * Plan §5.4.2 — boundary with the "当前应用" tab:
 *   - "当前应用" owns start / stop / actions.
 *   - "浏览器" only renders running apps.
 *   - Same URL → reuse the existing tab; opening a homepage
 *     from a project's action bar does NOT create a duplicate
 *     tab.
 *   - App process stop does NOT close the browser tab; the
 *     user sees a "页面加载失败" state and can refresh.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  XMarkIcon,
  ArrowPathIcon,
  GlobeAltIcon,
  PuzzlePieceIcon,
} from '@heroicons/react/24/solid';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import {
  selectDockPendingOpen,
  clearPendingOpen,
} from '../../store/slices/appDock.slice';
import { PendingOpenNotice } from './PendingOpenNotice';
import { useBoundAppForDock } from '../../hooks/useBoundAppForDock';
import { useProjectRuntime } from '../../services/project/useProjectRuntime';

export interface DockAppTab {
  id: string;
  url: string;
  name: string;
}

export interface BrowserTabProps {
  route: 'stage' | 'sessions';
  appTabs: DockAppTab[];
  activeAppTabId: string | null;
  onSwitchAppTab: (id: string) => void;
  onCloseAppTab: (id: string) => void;
  onOpenAppTab: (url: string, name: string) => void;
  /**
   * 2026-09-10 (hotfix-2) — replace the URL of the currently
   * active tab in-place (used by the URL bar's "navigate" action
   * and by `pendingOpen` when the only existing tab is the
   * auto-added `about:blank` default). Optional because the
   * legacy `BossPreviewPanel` callsite may not wire it up; when
   * absent, the dock falls back to the old "open new tab" path.
   */
  onReplaceCurrentTab?: (url: string, name: string) => void;
  onNavigateApps: () => void;
}

export function BrowserTab({
  route,
  appTabs,
  activeAppTabId,
  onSwitchAppTab,
  onCloseAppTab,
  onOpenAppTab,
  onReplaceCurrentTab,
  onNavigateApps,
}: BrowserTabProps): React.ReactElement {
  const dispatch = useAppDispatch();
  const pending = useAppSelector(selectDockPendingOpen);
  const bound = useBoundAppForDock(route);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const iframeRefs = useRef<Record<string, HTMLIFrameElement | null>>({});
  const activeTab = appTabs.find((t) => t.id === activeAppTabId);
  // 2026-09-10 (hotfix-2) — StrictMode-safe auto-add guard.
  // React 18 StrictMode in dev double-invokes effects on mount
  // (mount → cleanup → mount). The previous `lastAutoTabRef`
  // was only written in the "skip" branch, so the second mount
  // saw `null` and added a second `about:blank` tab. The fix:
  // flip a synchronous "I am about to call onOpenAppTab"
  // sentinel BEFORE calling the parent. The second mount sees
  // the sentinel and bails out. The sentinel is reset whenever
  // `appTabs.length` becomes > 0 (so a subsequent close → empty
  // cycle can re-create the default, Chrome-like).
  const autoAddInFlightRef = useRef(false);

  // R15: consume `pendingOpen.url` for the browser tab. Same
  // pattern as the file tabs: dedupe by URL via the existing
  // `appTabs` reducer; clear after consumption.
  useEffect(() => {
    if (!pending || !pending.url) return;
    const existing = appTabs.find((t) => t.url === pending.url);
    if (existing) {
      onSwitchAppTab(existing.id);
    } else {
      // ProjectCard's homepage button passes the bound project's
      // name; if the user opens a URL that didn't come from a
      // project (e.g. external link in a chat reply), fall back
      // to the URL's host as a readable tab title.
      let name = bound.project?.name ?? '';
      try {
        const u = new URL(pending.url);
        name = name || u.hostname;
      } catch {
        // ignore
      }
      // 2026-09-10 (hotfix-2) — if the only existing tab is
      // the auto-created default `about:blank`, REPLACE it
      // instead of stacking. This prevents the "click 主页 →
      // 2 tabs" bug where the default tab sits next to the
      // real homepage tab.
      if (
        appTabs.length === 1 &&
        appTabs[0].url === 'about:blank' &&
        onReplaceCurrentTab
      ) {
        onReplaceCurrentTab(pending.url, name);
      } else {
        onOpenAppTab(pending.url, name);
      }
    }
    dispatch(clearPendingOpen());
  }, [pending, appTabs, onOpenAppTab, onReplaceCurrentTab, onSwitchAppTab, bound.project?.name, dispatch]);

  // 2026-09-10 (hotfix-2) — auto-create a single default
  // `about:blank` tab when the browser is empty. Replaces the
  // "暂无打开的应用" empty state with a real (but blank) tab
  // the user can interact with immediately.
  //
  // Three guards, in order:
  //   1. `appTabs.length > 0` — nothing to do; reset sentinel
  //      so the next close → empty cycle can re-create.
  //   2. `autoAddInFlightRef.current` — StrictMode double-invoke
  //      guard. The first mount flips the sentinel before
  //      calling onOpenAppTab; the second mount sees it and
  //      bails out.
  //   3. `pending && pending.url` — if a pending open is in
  //      flight (e.g. user just clicked 主页 from the apps
  //      view), let IT create the tab. Auto-adding a default
  //      here would produce the "click 主页 → 2 tabs" bug.
  useEffect(() => {
    if (appTabs.length > 0) {
      autoAddInFlightRef.current = false;
      return;
    }
    if (autoAddInFlightRef.current) return;
    if (pending && pending.url) return;
    autoAddInFlightRef.current = true;
    onOpenAppTab('about:blank', '新标签页');
    // Depend only on `appTabs.length` and `pending` (the URL
    // field, surfaced via `pending.url` below). `onOpenAppTab`
    // identity is unstable when `appTabs` changes (parent uses
    // a useCallback with `appTabs` in its deps), so we keep
    // it out of the deps list to avoid spurious re-fires; the
    // parent passes a stable `handleOpenAppInline` per render
    // that always behaves identically.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appTabs.length, pending]);

  const handleRefresh = useCallback(() => {
    const tab = appTabs.find((t) => t.id === activeAppTabId);
    if (tab && iframeRefs.current[tab.id]) {
      setLoading(true);
      setError(null);
      iframeRefs.current[tab.id]!.src = tab.url;
    }
  }, [appTabs, activeAppTabId]);

  const handleIframeLoad = useCallback(() => {
    setLoading(false);
  }, []);

  const handleIframeError = useCallback(() => {
    setLoading(false);
    setError('页面加载失败，请确认应用是否正在运行');
  }, []);

  useEffect(() => {
    setError(null);
    setLoading(true);
  }, [activeAppTabId]);

  return (
    <div className="h-full flex flex-col" data-testid="dock-tab-browser">
      <PendingOpenNotice pending={pending} scope="browser" />

      {/* Bound project launcher (start / stop / open homepage).
          Same pattern as BossPreviewPanel's BoundAppLauncher,
          minus the wrapping `mode` prop. */}
      {bound.project && (
        <BoundAppLauncher
          projectPath={bound.project.path}
          projectName={bound.project.name ?? bound.project.path}
          tabs={appTabs}
          onOpenAppTab={onOpenAppTab}
        />
      )}

      {/* Tab strip */}
      {appTabs.length > 0 && (
        <div className="flex items-stretch gap-0 border-b border-claude-border bg-claude-bg/50 dark:bg-claude-surfaceInset/30 shrink-0 overflow-x-auto">
          {appTabs.map((tab) => (
            <div
              key={tab.id}
              className={`flex items-center gap-1 px-2.5 py-1.5 text-[11px] cursor-pointer border-r border-claude-borderLight shrink-0 max-w-[140px] transition-colors ${
                tab.id === activeAppTabId
                  ? 'bg-white dark:bg-claude-surface text-claude-text'
                  : 'text-claude-textSecondary hover:bg-claude-surfaceInset/50'
              }`}
              onClick={() => onSwitchAppTab(tab.id)}
              title={tab.url}
            >
              <GlobeAltIcon className="w-3 h-3 shrink-0" />
              <span className="truncate">{tab.name}</span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseAppTab(tab.id);
                }}
                className="p-0.5 rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text ml-auto shrink-0"
                title="关闭标签"
              >
                <XMarkIcon className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* URL bar — 2026-09-10 (hotfix-2) editable. The bar is now
          a real <input> the user can type into. Enter / Blur
          commit; Escape reverts. Submitting goes through
          onReplaceCurrentTab so the current tab's URL is
          updated in-place (no new tab is opened). When the
          parent doesn't wire onReplaceCurrentTab, we fall back
          to onOpenAppTab so the legacy path still works. */}
      {activeTab && (
        <UrlBar
          key={activeTab.id}
          tab={activeTab}
          error={error}
          loading={loading}
          onRefresh={handleRefresh}
          onNavigate={(url, name) => {
            if (onReplaceCurrentTab) {
              onReplaceCurrentTab(url, name);
            } else {
              onOpenAppTab(url, name);
            }
          }}
        />
      )}

      {/* iframe area / empty state */}
      <div className="flex-1 relative overflow-hidden bg-white dark:bg-claude-bg">
        {appTabs.length === 0 ? (
          <div className="h-full flex items-center justify-center text-claude-textSecondary p-6">
            {bound.project ? (
              <div className="text-center">
                <GlobeAltIcon className="w-10 h-10 mx-auto mb-3 opacity-30" />
                <p className="text-sm">还没有打开应用页面</p>
                <p className="text-[11px] mt-1.5 leading-relaxed">
                  当前会话关联「{bound.project.name}」
                  <br />
                  点上方「▶ 启动」运行后会自动打开浏览；
                  <br />
                  已运行的其他应用也可点「去应用页」打开
                </p>
                <button
                  onClick={onNavigateApps}
                  className="mt-3 px-3 py-1.5 text-xs font-medium text-claude-textSecondary border border-claude-borderLight rounded-lg hover:bg-claude-surfaceInset transition-colors"
                >
                  去「应用」页
                </button>
              </div>
            ) : (
              <div className="text-center">
                <PuzzlePieceIcon className="w-10 h-10 mx-auto mb-3 opacity-30" />
                <p className="text-sm">暂无打开的应用</p>
                <p className="text-[11px] mt-1.5 leading-relaxed">
                  在「应用」里点「主页」打开一个应用，
                  <br />
                  这里的预览就会立刻可用。
                </p>
                <button
                  onClick={onNavigateApps}
                  className="mt-3 px-3 py-1.5 text-xs font-medium text-white bg-claude-accent rounded-lg hover:bg-claude-accent/90 transition-colors"
                >
                  前往「应用」
                </button>
              </div>
            )}
          </div>
        ) : (
          appTabs.map((tab) => (
            <iframe
              key={tab.id}
              ref={(el) => {
                iframeRefs.current[tab.id] = el;
              }}
              src={tab.id === activeAppTabId ? tab.url : undefined}
              className={`absolute inset-0 w-full h-full border-0 transition-opacity ${
                tab.id === activeAppTabId ? 'z-10 opacity-100' : 'z-0 opacity-0 pointer-events-none'
              }`}
              onLoad={handleIframeLoad}
              onError={handleIframeError}
              title={tab.name}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
            />
          ))
        )}
      </div>
    </div>
  );
}

interface BoundAppLauncherProps {
  projectPath: string;
  projectName: string;
  tabs: DockAppTab[];
  onOpenAppTab: (url: string, name: string) => void;
}

function BoundAppLauncher({
  projectPath,
  projectName,
  tabs,
  onOpenAppTab,
}: BoundAppLauncherProps): React.ReactElement {
  const runtime = useProjectRuntime(projectPath);
  const { runState, entryUrl, error } = runtime;
  const [launching, setLaunching] = useState(false);
  const boundTabOpen = !!entryUrl && tabs.some((t) => t.url === entryUrl);

  useEffect(() => {
    if (!launching) return;
    if (runState === 'running' && entryUrl && !boundTabOpen) {
      setLaunching(false);
      onOpenAppTab(entryUrl, projectName);
    } else if (runState === 'error' || runState === 'stopped') {
      setLaunching(false);
    }
  }, [launching, runState, entryUrl, boundTabOpen, onOpenAppTab, projectName]);

  const handleStart = useCallback(async () => {
    setLaunching(true);
    // ⭐ 失败原因统一由 `useProjectRuntime` 写进 `error`（下面直接展示）；
    //   它不再 reject，所以这里不会漏成 unhandledrejection。
    const ok = await runtime.start();
    if (!ok) setLaunching(false);
  }, [runtime]);

  const handleStop = useCallback(async () => {
    await runtime.stop();
  }, [runtime]);

  const running = runState === 'running';

  return (
    <div
      className="flex items-center gap-2 px-3 py-1.5 border-b border-claude-borderLight bg-claude-bg/50 dark:bg-claude-surfaceInset/30 shrink-0"
      data-testid="boss-launch-strip"
    >
      {runState === 'stopped' || runState === 'error' ? (
        <>
          <button
            onClick={handleStart}
            disabled={launching}
            data-testid="boss-launch-start"
            className="flex items-center gap-1 px-2 py-0.5 rounded bg-claude-accent text-white text-[11px] font-medium hover:bg-claude-accent/90 transition-colors disabled:opacity-50"
            title={`启动项目 ${projectPath}`}
          >
            {launching ? '启动中…' : `启动 ${projectName}`}
          </button>
          {error && (
            <span className="text-[10px] text-red-500 truncate" title={error}>
              {error}
            </span>
          )}
          <span className="text-[10px] text-claude-textTertiary ml-auto shrink-0">
            未运行 · 启动后自动打开浏览
          </span>
        </>
      ) : runState === 'starting' || launching ? (
        <>
          <ArrowPathIcon className="w-3 h-3 animate-spin text-claude-accent" />
          <span className="text-[11px] text-claude-textSecondary">启动中…</span>
        </>
      ) : running ? (
        <>
          {boundTabOpen ? (
            <>
              <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
              <span className="text-[11px] text-claude-text truncate max-w-[220px]" title={entryUrl ?? ''}>
                运行中 · {entryUrl}
              </span>
            </>
          ) : entryUrl ? (
            <button
              onClick={() => onOpenAppTab(entryUrl, projectName)}
              data-testid="boss-launch-open"
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-claude-accent text-white text-[11px] font-medium hover:bg-claude-accent/90 transition-colors"
              title={entryUrl}
            >
              <GlobeAltIcon className="w-3 h-3" /> 打开 {projectName}
            </button>
          ) : (
            <>
              <ArrowPathIcon className="w-3 h-3 animate-spin text-claude-accent" />
              <span className="text-[11px] text-claude-textSecondary">
                运行中…正在探测入口地址
              </span>
            </>
          )}
          <button
            onClick={handleStop}
            data-testid="boss-launch-stop"
            className="ml-auto flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-red-500 hover:bg-red-500/10 transition-colors shrink-0"
            title={`停止项目 ${projectPath}（不关页面）`}
          >
            停止
          </button>
        </>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* UrlBar — editable URL input.                                        */
/* ------------------------------------------------------------------ */

/**
 * Normalize user-typed input into a navigable URL. Mirrors
 * what every browser does:
 *   - already a URL with a scheme → return as-is
 *   - looks like `host[:port][/path]` with no scheme → `http://…`
 *   - looks like a single word / search → `https://www.duckduckgo.com/?q=…`
 *
 * The `name` argument is what the dock tab will display; we
 * keep the host (or search term) for readability.
 */
function normalizeTypedUrl(input: string): { url: string; name: string } {
  const raw = input.trim();
  if (!raw) return { url: 'about:blank', name: '新标签页' };

  // Already has a scheme — use as-is.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      return { url: u.toString(), name: u.hostname || u.toString() };
    } catch {
      return { url: raw, name: raw };
    }
  }

  // Looks like a host[:port][/path] — bare domain or localhost.
  // Conservative: require a dot OR a colon (port) so we don't
  // promote "foo" into a search.
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(raw) || /^localhost(:\d+)?(\/.*)?$/i.test(raw)) {
    const url = `http://${raw}`;
    const name = raw.split('/')[0];
    return { url, name };
  }

  // Otherwise treat as a search query.
  const url = `https://duckduckgo.com/?q=${encodeURIComponent(raw)}`;
  return { url, name: raw };
}

interface UrlBarProps {
  tab: DockAppTab;
  error: string | null;
  loading: boolean;
  onRefresh: () => void;
  onNavigate: (url: string, name: string) => void;
}

function UrlBar({ tab, error, loading, onRefresh, onNavigate }: UrlBarProps): React.ReactElement {
  // Local draft so the user can type freely; we only commit
  // back to the parent's tab state on Enter / Blur. Reset to
  // the canonical URL when the active tab changes (the `key`
  // prop on UrlBar in the parent guarantees a remount per
  // tab, so this is mostly a safety net).
  const [draft, setDraft] = useState(tab.url);
  const [editing, setEditing] = useState(false);

  // 2026-09-10 (hotfix-2) — when the active tab is replaced
  // (e.g. by the pending-open path that swaps the default
  // `about:blank` for the real homepage URL), the parent's
  // `tab` prop changes. We want the input to follow without
  // firing a navigate — only the user pressing Enter or
  // blurring should commit. So: while NOT editing, sync the
  // draft to the canonical URL. While editing, leave it.
  useEffect(() => {
    if (!editing) setDraft(tab.url);
  }, [tab.url, editing]);

  const commit = useCallback(() => {
    setEditing(false);
    const next = draft.trim();
    if (!next || next === tab.url) {
      // Nothing to navigate; just snap back.
      setDraft(tab.url);
      return;
    }
    const { url, name } = normalizeTypedUrl(next);
    onNavigate(url, name);
  }, [draft, tab.url, onNavigate]);

  return (
    <div
      className="flex items-center gap-2 px-3 py-1.5 border-b border-claude-borderLight shrink-0"
      data-testid="dock-url-bar"
    >
      <div className="w-5 h-5 rounded bg-claude-accent/10 flex items-center justify-center text-claude-accent shrink-0">
        <GlobeAltIcon className="w-3 h-3" />
      </div>
      <span className="text-[11px] font-semibold text-claude-text truncate max-w-[100px]">
        {tab.name}
      </span>
      <input
        value={draft}
        onChange={(e) => {
          setEditing(true);
          setDraft(e.target.value);
        }}
        onFocus={(e) => {
          setEditing(true);
          // Select-all on focus so the user can immediately
          // retype, matching every browser's address bar.
          e.currentTarget.select();
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            (e.currentTarget as HTMLInputElement).blur(); // triggers commit via onBlur
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setDraft(tab.url);
            setEditing(false);
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
        spellCheck={false}
        autoComplete="off"
        placeholder="输入网址 / 搜索"
        className="flex-1 px-2 py-0.5 rounded bg-claude-surfaceInset border border-claude-borderLight text-[10px] font-mono text-claude-text focus:outline-none focus:border-claude-accent focus:bg-white dark:focus:bg-claude-surface transition-colors min-w-0"
        data-testid="dock-url-input"
        aria-label="URL 地址栏"
      />
      {error && (
        <span className="text-[10px] text-red-500 truncate max-w-[80px]" title={error}>
          {error}
        </span>
      )}
      <button
        onClick={onRefresh}
        disabled={loading}
        className="p-1 rounded text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors disabled:opacity-40 shrink-0"
        title="刷新"
        data-testid="dock-url-refresh"
      >
        <ArrowPathIcon className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
      </button>
    </div>
  );
}
