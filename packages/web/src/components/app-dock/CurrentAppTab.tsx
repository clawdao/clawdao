/**
 * components/app-dock/CurrentAppTab.tsx — Plan fix-01 (v1.0.29) · ADR-039
 *
 * W2 complete implementation of the "当前应用" Dock tab.
 *
 * Layout:
 *   ┌────────────────────────────────────────────┐
 *   │ header — app name + path + run-state dot   │  ← CurrentAppHeader
 *   │ action bar — 启动/停止 / 主页 / 终端 / 详情│  ← CurrentAppActions
 *   ├────────────────────────────────────────────┤
 *   │ FileManager (scope='current-app')          │  ← only when app.path is set
 *   └────────────────────────────────────────────┘
 *   (AppRunnerModal overlay — opened by 详情)        ← shared with ProjectsPage
 *
 * When no app is bound (no active session with a projectId, no
 * draft project), the tab shows the empty-state copy (no
 * picker / creator buttons; the ChatInput's app chip is the
 * single source of truth for app selection — see
 * CurrentAppEmpty).
 *
 * 2026-09-10 hotfix-10: the "详情" button no longer routes to
 * the dedicated "应用" view (which would lose the user's dock
 * scroll position and force a route round-trip just to read a
 * few paragraphs of README). It opens `<AppRunnerModal />`
 * in-place — the same shared component that `<ProjectCard />`
 * in the "应用" view opens from its own "详情" button. Both
 * surfaces now show the same modal, with no risk of drift
 * because there's exactly one `<AppRunnerModal />` in the
 * tree.
 */
import React, { useEffect, useState } from 'react';
import { useAppDispatch } from '../../store/hooks';
import { selectDockPendingOpen, clearPendingOpen } from '../../store/slices/appDock.slice';
import {
  setCurrentPath,
  setRootPath,
  selectFileScopeState,
} from '../../store/slices/file.slice';
import { revealPendingPathInScope } from '../../services/appDock/revealInDock';
import { useBoundAppForDock } from '../../hooks/useBoundAppForDock';
import { useProjectRuntime } from '../../services/project/useProjectRuntime';
import FileManager from '../FileManager';
import { openProductTarget } from '../../services/appDock/dockOpener';
import { useAppSelector } from '../../store/hooks';
import { AppRunnerModal } from '../Apps/AppRunnerModal';
import { CurrentAppHeader } from './CurrentAppHeader';
import { CurrentAppActions } from './CurrentAppActions';
import { CurrentAppEmpty } from './CurrentAppEmpty';
import { pathBasename } from '../../utils/pathBasename';

export interface CurrentAppTabProps {
  route: 'stage' | 'sessions';
}

export function CurrentAppTab({ route }: CurrentAppTabProps): React.ReactElement {
  const bound = useBoundAppForDock(route);
  const dispatch = useAppDispatch();
  const pending = useAppSelector(selectDockPendingOpen);
  const currentAppScope = useAppSelector(selectFileScopeState('current-app'));
  // 2026-09-10 hotfix-10: 详情 modal lives in this tab, so the
  // "详情" button in the action bar can open it without a route
  // round-trip through the dedicated "应用" view.
  const [detailOpen, setDetailOpen] = useState(false);
  // 2026-09-10 hotfix-5: hoist `useProjectRuntime` above the
  // empty-state early-return. Rules of Hooks require a stable
  // hook count across renders, and previously the empty-state
  // branch returned before calling this hook — fine while the
  // dock was always empty, broken the moment a chip selection
  // could flip `bound.project` from null to a project. The hook
  // itself now accepts `string | null` and short-circuits all
  // side effects when unbound; passing `null` here keeps the
  // hook count stable while costing nothing when the dock is
  // empty.
  const runtime = useProjectRuntime(bound.project?.path ?? null);

  // When an app is bound and the current-app scope has no root,
  // point it at the bound app's path. This is the ONLY place
  // that writes to `scopes['current-app'].rootPath`; the legacy
  // main-stage `openFolderMode` side-effect (ADR-039 §C3) is
  // removed. When the bound app changes, the scope follows.
  useEffect(() => {
    const target = bound.project?.path ?? null;
    if (target && currentAppScope.rootPath !== target) {
      dispatch(setRootPath({ scope: 'current-app', path: target }));
      dispatch(setCurrentPath({ scope: 'current-app', path: '.' }));
    }
    if (!target && currentAppScope.rootPath) {
      // The bound app was cleared (e.g. session switch). Reset
      // the scope so the FileManager empty-state copy is shown.
      dispatch(setRootPath({ scope: 'current-app', path: '' }));
    }
  }, [bound.project?.path, currentAppScope.rootPath, dispatch]);

  // Consume R15 `pendingOpen.absolutePath` when it targets this
  // tab. The dock's BrowserTab in W4 will use the same
  // pattern for `pendingOpen.url`.
  // 2026-11-23：导航细节（文件→父目录+预览 / 目录→直接进入）抽到
  // `revealPendingPathInScope` 共享（与 SpaceTab 单一机制）。
  useEffect(() => {
    if (!pending) return;
    if (pending.absolutePath && bound.project?.path) {
      const root = bound.project.path;
      const abs = pending.absolutePath;
      // Only reveal if the path is inside the bound app.
      // ⚠️ 分隔符两种都要认：Windows 上 `resolveCanonicalPath` 返回的是
      //   **反斜杠**绝对路径（`C:\a\b\file.txt`）⇒ 只判 `'/'` 时
      //   `startsWith` 恒为 false ⇒ **Windows 上「定位到应用内文件」永远不触发**。
      const rootNorm = root.replace(/[\\/]+$/, '');
      if (
        abs === root ||
        abs.startsWith(rootNorm + '/') ||
        abs.startsWith(rootNorm + '\\')
      ) {
        let cancelled = false;
        void (async () => {
          if (cancelled) return;
          await revealPendingPathInScope({
            absPath: abs,
            root,
            scope: 'current-app',
            reveal: pending.reveal,
            dispatch: (a) => dispatch(a as never),
          });
          // Acknowledge so other tabs (Browser / Space) don't
          // re-claim this pending entry.
          if (!cancelled) dispatch(clearPendingOpen());
        })();
        return () => {
          cancelled = true;
        };
      }
    }
  }, [pending, bound.project?.path, dispatch]);

  if (!bound.project) {
    return <CurrentAppEmpty />;
  }

  // App bound — render the file tree plus header + actions.
  // `useProjectRuntime` is hoisted above this early-return
  // (see hotfix-5 comment); we just read its return value here.
  //
  // v1.0.33 / fix-35 —— 预览全屏时，本 tab 也让位：
  // 用户要的是「预览占满文件管理器所在的整个区域」（截图里的黄色线框），
  // 而应用头（运营管理）/ 动作条（启动·主页·详情）在 FileManager 之上，
  // 光靠 FileManager 自己收起工具条仍然只占了半屏。
  // ⚠️ 退出入口仍在：预览面板 header 的 ⤢ / Esc 都能退出全屏。
  const previewFullscreen = Boolean(currentAppScope.previewFullscreen && currentAppScope.previewFile);
  return (
    <div className="h-full flex flex-col" data-testid="dock-tab-current-app" data-preview-fullscreen={previewFullscreen ? 'true' : 'false'}>
      {!previewFullscreen && <CurrentAppHeader project={bound.project} runtime={runtime} />}
      {!previewFullscreen && (
        <CurrentAppActions
          project={bound.project}
          runtime={runtime}
          onOpenHomepage={() => {
            // 主页走 dockOpener，复用 ProjectCard 主页按钮的
            // 同一管道（R15 §13.6）：保证用户在消息里点主页链接
            // 和点这里的按钮行为一致。
            const url = runtime.entryUrl;
            if (url) {
              void openProductTarget(url, {
                currentAppPath: bound.project?.path ?? null,
                spaceRootPath: null,
                dispatch: (a) => dispatch(a as never),
              });
            }
          }}
          onOpenDetails={() => setDetailOpen(true)}
        />
      )}
      <div className="flex-1 min-h-0">
        <FileManager embedded scope="current-app" />
      </div>
      {detailOpen && (
        <AppRunnerModal
          projectPath={bound.project.path}
          // v1.0.30 — was `bound.project.path.split('/').pop()`, which
          // returned the full path on Windows. Use the cross-platform
          // helper, and also fall back when `bound.project.name` is the
          // legacy path-as-name (see `displayProjectName`).
          fallbackName={
            bound.project.name && bound.project.name !== bound.project.path
              ? bound.project.name
              : pathBasename(bound.project.path)
          }
          onClose={() => setDetailOpen(false)}
        />
      )}
    </div>
  );
}
