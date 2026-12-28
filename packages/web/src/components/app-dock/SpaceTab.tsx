/**
 * components/app-dock/SpaceTab.tsx — Plan fix-01 (v1.0.29) · ADR-039
 *
 * W2 complete implementation of the "空间" Dock tab. Thin wrapper
 * over `FileManager` with `scope='space'`. The same `FileManager`
 * instance backs the dedicated `activeView === 'files'` page, so
 * toggling between the dock and the files page preserves
 * browsing position (both write to `scopes.space`).
 */
import React, { useEffect } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import {
  selectDockPendingOpen,
  clearPendingOpen,
} from '../../store/slices/appDock.slice';
import {
  selectFileScopeState,
} from '../../store/slices/file.slice';
import { revealPendingPathInScope } from '../../services/appDock/revealInDock';
import FileManager from '../FileManager';

export function SpaceTab(): React.ReactElement {
  const dispatch = useAppDispatch();
  const pending = useAppSelector(selectDockPendingOpen);
  const spaceScope = useAppSelector(selectFileScopeState('space'));

  // Consume R15 `pendingOpen.absolutePath` for the space scope.
  // Same pattern as CurrentAppTab: only navigate if the path is
  // inside the workspace root, and only when `pending.absolutePath`
  // (not `pending.url`, which goes to BrowserTab in W4).
  // 2026-11-23：导航细节（文件→父目录+预览 / 目录→直接进入）抽到
  // `revealPendingPathInScope` 共享（单一机制）。
  useEffect(() => {
    if (!pending || !pending.absolutePath) return;
    const root = spaceScope.rootPath;
    if (!root) return;
    const abs = pending.absolutePath;
    // ⚠️ 分隔符两种都要认：Windows 上 `resolveCanonicalPath` 返回的是
    //   **反斜杠**绝对路径（`C:\a\b\file.txt`）⇒ 只判 `'/'` 时
    //   `startsWith` 恒为 false ⇒ **Windows 上「定位到空间内文件」永远不触发**。
    const rootNorm = root.replace(/[\\/]+$/, '');
    if (abs === root || abs.startsWith(rootNorm + '/') || abs.startsWith(rootNorm + '\\')) {
      void (async () => {
        await revealPendingPathInScope({
          absPath: abs,
          root,
          scope: 'space',
          reveal: pending.reveal,
          dispatch: (a) => dispatch(a as never),
        });
        dispatch(clearPendingOpen());
      })();
    }
  }, [pending, spaceScope.rootPath, dispatch]);

  return (
    <div className="h-full flex flex-col" data-testid="dock-tab-space">
      <div className="flex-1 min-h-0">
        <FileManager embedded scope="space" />
      </div>
    </div>
  );
}
