/**
 * file.scope.test.ts — Plan fix-01 (v1.0.29) · ADR-039 · W2
 *
 * Verifies the per-scope file state isolation. Plan §C3 and §5.2.3
 * require that `current-app` and `space` scopes cannot
 * cross-contaminate: writing to one must not show up in the
 * other, and the legacy bare-string form must still default to
 * the active scope (back-compat for code that hasn't been
 * threaded with the W2 scope).
 */
import { describe, expect, test } from 'vitest';
import fileReducer, {
  clearSelection,
  initialFileState,
  loadDirectory,
  navigateUp,
  selectFileScopeState,
  selectAllFiles,
  setActiveScope,
  setCurrentPath,
  setListMode,
  setPreviewFile,
  setPreviewFullscreen,
  setRootPath,
  setViewMode,
  toggleExpandedDir,
  toggleFileSelection,
  type FsEntry,
} from './file.slice';

const sampleFile: FsEntry = {
  name: 'README.md',
  path: 'README.md',
  is_dir: false,
  size: 1024,
  modified_at: '2026-09-10T00:00:00Z',
  extension: 'md',
};

describe('file slice — W2 scope isolation', () => {
  test('initial state: both scopes have empty roots and `space` is active', () => {
    const s = fileReducer(undefined, { type: '@@INIT' });
    expect(s.activeScope).toBe('space');
    expect(s.scopes.space.rootPath).toBe('');
    expect(s.scopes['current-app'].rootPath).toBe('');
    expect(s.scopes.space.currentPath).toBe('.');
    expect(s.scopes['current-app'].currentPath).toBe('.');
  });

  test('setRootPath with explicit scope targets only that scope', () => {
    let s = fileReducer(
      undefined,
      setRootPath({ scope: 'space', path: '/Users/me/space' }),
    );
    s = fileReducer(s, setRootPath({ scope: 'current-app', path: '/Users/me/app' }));
    expect(s.scopes.space.rootPath).toBe('/Users/me/space');
    expect(s.scopes['current-app'].rootPath).toBe('/Users/me/app');
    expect(s.activeScope).toBe('space'); // unchanged
  });

  test('setRootPath with bare string targets active scope (legacy compat)', () => {
    let s = fileReducer(undefined, { type: '@@INIT' });
    s = fileReducer(s, setRootPath('/Users/me/legacy-string'));
    expect(s.scopes.space.rootPath).toBe('/Users/me/legacy-string');
    expect(s.scopes['current-app'].rootPath).toBe('');
  });

  test('setCurrentPath with explicit scope is isolated', () => {
    let s = fileReducer(
      undefined,
      setRootPath({ scope: 'space', path: '/Users/me/space' }),
    );
    s = fileReducer(s, setRootPath({ scope: 'current-app', path: '/Users/me/app' }));
    s = fileReducer(s, setCurrentPath({ scope: 'space', path: 'docs' }));
    s = fileReducer(s, setCurrentPath({ scope: 'current-app', path: 'src' }));
    expect(s.scopes.space.currentPath).toBe('docs');
    expect(s.scopes['current-app'].currentPath).toBe('src');
  });

  test('toggleFileSelection on space does not affect current-app', () => {
    let s = fileReducer(
      undefined,
      setActiveScope('space'),
    );
    s = fileReducer(s, toggleFileSelection('foo.md'));
    expect(s.scopes.space.selectedFiles).toContain('foo.md');
    expect(s.scopes['current-app'].selectedFiles).toEqual([]);
  });

  test('setPreviewFile respects scope', () => {
    let s = fileReducer(undefined, { type: '@@INIT' });
    s = fileReducer(s, setPreviewFile({ scope: 'current-app', file: sampleFile }));
    expect(s.scopes['current-app'].previewFile?.name).toBe('README.md');
    expect(s.scopes.space.previewFile).toBeNull();
  });

  test('setPreviewFile with bare FsEntry falls back to active scope', () => {
    let s = fileReducer(undefined, setActiveScope('current-app'));
    s = fileReducer(s, setPreviewFile(sampleFile));
    expect(s.scopes['current-app'].previewFile?.name).toBe('README.md');
    expect(s.scopes.space.previewFile).toBeNull();
  });

  test('setViewMode with bare string falls back to active scope', () => {
    let s = fileReducer(undefined, setActiveScope('current-app'));
    s = fileReducer(s, setViewMode('dual-pane'));
    expect(s.scopes['current-app'].viewMode).toBe('dual-pane');
    expect(s.scopes.space.viewMode).toBe('reader');
  });

  test('setListMode bare-string compat', () => {
    let s = fileReducer(undefined, setActiveScope('space'));
    s = fileReducer(s, setListMode('icon'));
    expect(s.scopes.space.listMode).toBe('icon');
    expect(s.scopes['current-app'].listMode).toBe('list');
  });

  test('setPreviewFullscreen bare-boolean compat', () => {
    let s = fileReducer(undefined, setActiveScope('space'));
    s = fileReducer(s, setPreviewFullscreen(true));
    expect(s.scopes.space.previewFullscreen).toBe(true);
    expect(s.scopes['current-app'].previewFullscreen).toBe(false);
  });

  test('toggleExpandedDir bare-string compat', () => {
    let s = fileReducer(undefined, setActiveScope('current-app'));
    s = fileReducer(s, toggleExpandedDir('docs'));
    expect(s.scopes['current-app'].expandedDirs).toContain('docs');
    expect(s.scopes.space.expandedDirs).toEqual([]);
  });

  test('clearSelection / selectAllFiles bare-undefined compat', () => {
    let s = fileReducer(undefined, setActiveScope('current-app'));
    // Stage some entries via loadDirectory.fulfilled so
    // selectAllFiles has something to pick.
    s = {
      ...s,
      scopes: {
        ...s.scopes,
        'current-app': {
          ...s.scopes['current-app'],
          entries: [sampleFile],
        },
      },
    };
    s = fileReducer(s, selectAllFiles());
    expect(s.scopes['current-app'].selectedFiles).toContain('README.md');
    s = fileReducer(s, clearSelection());
    expect(s.scopes['current-app'].selectedFiles).toEqual([]);
  });

  test('navigateUp bare-undefined walks the active scope', () => {
    let s = fileReducer(
      undefined,
      setRootPath({ scope: 'space', path: '/Users/me/space' }),
    );
    s = fileReducer(s, setCurrentPath({ scope: 'space', path: 'a/b' }));
    s = fileReducer(s, setActiveScope('space'));
    s = fileReducer(s, navigateUp());
    expect(s.scopes.space.currentPath).toBe('a');
  });

  test('loadDirectory.fulfilled targets the requested scope', () => {
    let s = fileReducer(undefined, { type: '@@INIT' });
    const action = {
      type: loadDirectory.fulfilled.type,
      payload: {
        entries: [sampleFile],
        path: 'src',
        scope: 'current-app' as const,
      },
    };
    s = fileReducer(s, action);
    expect(s.scopes['current-app'].entries).toHaveLength(1);
    expect(s.scopes['current-app'].currentPath).toBe('src');
    expect(s.scopes.space.entries).toEqual([]);
  });

  // 2026-09-10 hotfix-12 — regression lock for the
  // "dock 里的删除/重命名不刷新" bug. Before the fix,
  // ContextMenu / PreviewPanel / BatchToolbar dispatched
  // `loadDirectory({ rootPath, path })` WITHOUT a `scope`,
  // so the thunk's `scope ?? 'space'` fallback always
  // wrote to `scopes.space` — even when the user was
  // operating inside the App Right Dock's `current-app`
  // FileManager. Result: the file vanished on disk
  // (deleteFiles fired) but the dock's tree never updated
  // because the refresh hit the wrong slot. The three
  // callers were patched to thread `scope` through
  // (see hotfix-12 comments in each file); this test pins
  // the contract that loadDirectory MUST be told which
  // scope to refresh, by exercising the fulfilled path
  // for both scopes and asserting the other scope's
  // entries stay untouched.
  test('hotfix-12: loadDirectory on current-app never touches space', () => {
    let s = fileReducer(undefined, { type: '@@INIT' });
    // Seed `space` so we can prove it stays untouched.
    s = fileReducer(s, {
      type: loadDirectory.fulfilled.type,
      payload: { entries: [sampleFile], path: 'space-seed', scope: 'space' as const },
    });
    expect(s.scopes.space.entries).toHaveLength(1);

    // Now dispatch a refresh targeted at current-app.
    s = fileReducer(s, {
      type: loadDirectory.fulfilled.type,
      payload: { entries: [], path: 'current-app-seed', scope: 'current-app' as const },
    });

    // current-app got the refresh …
    expect(s.scopes['current-app'].currentPath).toBe('current-app-seed');
    expect(s.scopes['current-app'].entries).toEqual([]);
    // … and space is unchanged.
    expect(s.scopes.space.currentPath).toBe('space-seed');
    expect(s.scopes.space.entries).toHaveLength(1);
  });

  test('selectFileScopeState reads the requested scope', () => {
    const s = fileReducer(
      undefined,
      setRootPath({ scope: 'space', path: '/A' }),
    );
    const sel = selectFileScopeState('space');
    expect(sel({ file: s } as never).rootPath).toBe('/A');
  });

  test('initial state is the documented default', () => {
    expect(initialFileState.activeScope).toBe('space');
    expect(initialFileState.sortBy).toBe('name');
    expect(initialFileState.sortOrder).toBe('asc');
  });
});
