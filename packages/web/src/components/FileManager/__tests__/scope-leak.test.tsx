/**
 * scope-leak.test.tsx — 2026-09-10 (W2 follow-up)
 *
 * Pins the invariant that a `FileManager`'s `scope` prop is the
 * single authority for what it and its children render.
 *
 * The bug this locks down: after the W2 scope split, `FileManager`
 * read its own state via `selectFileScopeState(scope)`, but every
 * child (DirectoryTree / FileList / PreviewPanel / ContextMenu /
 * BatchToolbar / BreadcrumbNav / RootFolderSelector / GoToInput /
 * QuickSwitcher) still read via
 * `selectFileState`, which projects **`state.file.activeScope`** —
 * a global that any mounted `FileManager` overwrites in its mount
 * effect. With two `FileManager`s alive at once (the boss page's
 * 「文件夹」 preview panel + the App Right Dock's 「当前应用」 tab)
 * the last one to run its effect owned what BOTH trees displayed.
 *
 * Symptoms that sent everyone hunting in the wrong place: the dock's
 * ↻ 刷新 did nothing, 新建文件夹 did nothing, and 删除 looked like a
 * no-op — because the reducer was writing the correct slot while the
 * tree rendered the other one. Fixing the *dispatch* side
 * (`loadDirectory({ scope })`, hotfix-12) could never help.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import fileReducer, { setActiveScope, setRootPath } from '../../../store/slices/file.slice';
import FileManager from '../index';

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string, args?: { root?: string }) => {
    if (cmd === 'list_directory') {
      // 根目录行已隐藏 ⇒ 用各自 scope 的**子项**来判定两棵树没串台。
      const name = args?.root === '/ws/space-root' ? 'space-only'
        : args?.root === '/ws/app-root' ? 'app-only' : null;
      return name
        ? [{ name, path: name, is_dir: true, size: 0, modified_at: '', extension: null }]
        : [];
    }
    return null;
  }),
}));

vi.mock('../../../services/agentRouter', () => ({
  agentRouter: { startFileWatcher: vi.fn(), sendEvent: vi.fn() },
}));

vi.mock('../../../services/openFile', () => ({
  openInFolder: vi.fn(),
  openWithDefaultApp: vi.fn(),
}));

function makeStore() {
  return configureStore({
    reducer: {
      file: fileReducer,
      // `selectFilteredEntriesFor` reads artifact provenance; a
      // minimal stub keeps this test focused on the file scope.
      artifact: (
        s = { entries: [], selectedAgentFilter: null, selectedSessionFilter: null },
      ) => s,
    },
  });
}

/** Both FileManagers mounted at once, exactly like the boss page. */
function mountTwoFileManagers() {
  const store = makeStore();
  store.dispatch(setRootPath({ scope: 'space', path: '/ws/space-root' }));
  store.dispatch(setRootPath({ scope: 'current-app', path: '/ws/app-root' }));

  render(
    <Provider store={store}>
      <div data-testid="boss-folder-panel">
        <FileManager embedded scope="space" />
      </div>
      <div data-testid="app-right-dock">
        <FileManager embedded scope="current-app" />
      </div>
    </Provider>,
  );

  return store;
}

describe('FileManager scope isolation (W2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('each FileManager renders its OWN root, not the global activeScope', async () => {
    mountTwoFileManagers();

    // Both trees are on screen and each shows its own scope's root.
    // Before the fix, whichever FileManager mounted last owned both
    // trees: the dock showed the workspace root (or vice versa) and
    // every file operation in the loser looked like a no-op.
    expect(await screen.findByText('space-only')).toBeTruthy();
    expect(await screen.findByText('app-only')).toBeTruthy();
  });

  it('a later `setActiveScope` from another mount does not hijack either tree', async () => {
    const store = mountTwoFileManagers();

    // Simulates the boss page's 「文件夹」 preview panel: a
    // `React.lazy` chunk whose mount effect fires *after* the
    // dock's FileManager has already claimed the global.
    act(() => {
      store.dispatch(setActiveScope('space'));
    });

    expect(await screen.findByText('space-only')).toBeTruthy();
    expect(await screen.findByText('app-only')).toBeTruthy();

    act(() => {
      store.dispatch(setActiveScope('current-app'));
    });

    expect(await screen.findByText('space-only')).toBeTruthy();
    expect(await screen.findByText('app-only')).toBeTruthy();
  });
});
