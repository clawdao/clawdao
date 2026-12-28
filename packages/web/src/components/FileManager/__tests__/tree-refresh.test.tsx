/**
 * tree-refresh.test.tsx — 2026-09-10
 *
 * The regression lock for 「新建 / 删除 / 刷新 之后列表不刷新」.
 *
 * `DirectoryTree`'s `DirNode` keeps its own `children` state: redux only
 * holds the *current* directory's `entries`, so a hierarchical tree has to
 * lazy-load each node. It used to fetch exactly once per node — guarded by
 * `children !== null` — and never re-read anything afterwards. Every
 * mutation updated `state.file.scopes[scope].entries` correctly while the
 * tree kept rendering a private, permanently stale snapshot. That is why
 * hotfix after hotfix on the *dispatch* side (threading `scope` into
 * `loadDirectory`, fixing which slot the reducer writes) changed nothing
 * the user could see: the reducer was already right, the tree just wasn't
 * listening.
 *
 * The fix promotes the scope's `entries` array identity into an explicit
 * refetch signal. Revert the `scopeEntries` dependency in
 * `DirectoryTree.tsx` and both tests below fail.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import fileReducer, {
  loadDirectory,
  deleteFiles,
  setRootPath,
  type FsEntry,
} from '../../../store/slices/file.slice';
import FileManager from '../index';

const ROOT = '/ws/demo';

// `vi.mock` factories are hoisted above the module body, so the mutable
// listing has to be hoisted with them.
const mock = vi.hoisted(() => ({ listing: [] as FsEntry[] }));

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === 'list_directory' ? mock.listing : null)),
}));

vi.mock('../../../services/agentRouter', () => ({
  agentRouter: { startFileWatcher: vi.fn(), sendEvent: vi.fn() },
}));

vi.mock('../../../services/openFile', () => ({
  openInFolder: vi.fn(),
  openWithDefaultApp: vi.fn(),
}));

function file(name: string): FsEntry {
  return {
    name,
    path: name,
    is_dir: false,
    size: 3,
    modified_at: '2026-09-10T00:00:00.000Z',
    extension: 'md',
  };
}

function mountDockFileManager() {
  const store = configureStore({
    reducer: {
      file: fileReducer,
      // `selectFilteredEntriesFor` (used by FileList / BatchToolbar) reads
      // artifact provenance; a stub keeps this test on the tree path.
      artifact: (
        s = { entries: [], selectedAgentFilter: null, selectedSessionFilter: null },
      ) => s,
    },
  });
  store.dispatch(setRootPath({ scope: 'space', path: ROOT }));

  render(
    <Provider store={store}>
      {/* the dock's 「空间」 tab: default viewMode is 'reader', i.e. the tree */}
      <FileManager embedded scope="space" />
    </Provider>,
  );

  return store;
}

describe('DirectoryTree follows the scope listings', () => {
  beforeEach(() => {
    mock.listing = [file('a.md')];
  });

  it('↻ 刷新 shows entries that appeared on disk after mount', async () => {
    const store = mountDockFileManager();

    // The tree lazy-loads the root on mount.
    await screen.findByText('a.md');
    expect(screen.queryByText('b.md')).toBeNull();

    // Something else (新建文件夹, another app, finder…) created b.md.
    mock.listing = [file('a.md'), file('b.md')];

    // Exactly what the ↻ button runs.
    await act(async () => {
      await store.dispatch(loadDirectory({ scope: 'space', rootPath: ROOT, path: '.' }));
    });

    await screen.findByText('b.md');
  });

  it('删除 stops showing the removed entry', async () => {
    mock.listing = [file('a.md'), file('b.md')];
    const store = mountDockFileManager();

    await screen.findByText('b.md');

    // The delete flow: file gone from disk, then `deleteFiles.fulfilled`
    // rewrites `scopes[scope].entries` with a filtered copy.
    mock.listing = [file('a.md')];
    act(() => {
      store.dispatch(
        deleteFiles.fulfilled([`${ROOT}/b.md`], 'test-request', {
          rootPath: ROOT,
          paths: [`${ROOT}/b.md`],
        }),
      );
    });

    await screen.findByText('a.md');
    expect(screen.queryByText('b.md')).toBeNull();
  });
});
