/**
 * file.slice.test.ts — Plan fix-01 (v1.0.29) · W2 / hotfix-9
 *
 * Regression lock for the W2 scope split (`state.file.scopes[scope].*`
 * instead of flat `state.file.*`). Selectors must read the file list
 * from an **explicitly named** scope slot — not from the root
 * `state.file`, and not from `state.file.activeScope` — otherwise
 * the FileList that mounts in the App Right Dock's `<CurrentAppTab />`
 * throws "undefined is not an object (evaluating 'filtered.map')",
 * or (worse, and silently) renders a *different* FileManager's tree.
 *
 * 2026-09-10 hotfix-9 — `selectFilteredEntries` was destructuring
 * `entries` from `state.file` directly. After the W2 split, the root
 * `FileState` no longer has `entries` (it lives under `scopes[scope]`),
 * so `filtered` was `undefined` and the very first call to
 * `.map(...)` crashed the FileList.
 *
 * 2026-09-10 (scope-read fix) — the selector then read
 * `scopes[state.file.activeScope]`, which is a *global* that
 * `FileManager` overwrites in a mount effect. With two
 * `FileManager`s mounted at once (boss page 「文件夹」 preview +
 * dock 「当前应用」) the last one to mount decided what both trees
 * showed, so every refresh / create / delete looked like a no-op.
 * `selectFilteredEntriesFor(scope)` takes the scope as an argument
 * now; the tests below pin that the argument wins even when
 * `activeScope` disagrees.
 *
 * These tests construct the state directly (no thunk / no
 * dispatch) because the contract we are pinning is purely
 * "read from the right slot" — the actions that populate the
 * slots are exercised by the FileManager's own E2E.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import fileReducer, {
  deleteFiles,
  initialFileState,
  selectFilteredEntriesFor,
  type FileScope,
  type FsEntry,
} from './file.slice';
import { invoke } from '../../services/tauri';
import type { RootState } from '..';

vi.mock('../../services/tauri', () => ({ invoke: vi.fn() }));

const mockInvoke = vi.mocked(invoke);

function makeStore() {
  return configureStore({
    reducer: {
      file: fileReducer,
      artifact: (
        s = { entries: [], selectedAgentFilter: null, selectedSessionFilter: null },
      ) => s,
    },
  });
}

/** The `path` argument of every `delete_entry` call, in order. */
function deletedPaths(): string[] {
  return mockInvoke.mock.calls.map(([, args]) => (args as { path: string }).path);
}

function makeState(
  entries: { space?: FsEntry[]; 'current-app'?: FsEntry[] } = {},
  activeScope: 'space' | 'current-app' = 'space',
): RootState {
  return {
    file: {
      ...initialFileState,
      activeScope,
      scopes: {
        space: { ...initialFileState.scopes.space, entries: entries.space ?? [] },
        'current-app': {
          ...initialFileState.scopes['current-app'],
          entries: entries['current-app'] ?? [],
        },
      },
    },
    artifact: { entries: [], selectedAgentFilter: null, selectedSessionFilter: null },
  } as unknown as RootState;
}

const SAMPLE_ENTRIES: FsEntry[] = [
  {
    name: 'README.md',
    path: '/Users/me/app/README.md',
    is_dir: false,
    size: 1234,
    modified_at: '2026-09-10T00:00:00Z',
    extension: 'md',
  },
  {
    name: 'src',
    path: '/Users/me/app/src',
    is_dir: true,
    size: 0,
    modified_at: '2026-09-10T00:00:00Z',
    extension: '',
  },
];

describe('selectFilteredEntriesFor (hotfix-9 + scope-read fix)', () => {
  it('reads entries from the named scope, not from the root state', () => {
    // Before hotfix-9: `state.file.entries` was undefined, so
    // the selector crashed with "undefined is not an object
    // (evaluating 'filtered.map')". Pin the contract: the
    // selector must read `entries` from `state.file.scopes[scope]`.
    const state = makeState({ space: SAMPLE_ENTRIES }, 'space');
    const select = selectFilteredEntriesFor('space');
    expect(() => select(state)).not.toThrow();
    const result = select(state);
    expect(result).toHaveLength(2);
    expect(result.map((e) => e.name).sort()).toEqual(['README.md', 'src']);
  });

  it('returns the scope it was asked for, ignoring the global `activeScope`', () => {
    // The regression this pins: the dock's FileManager is bound
    // to `current-app` while `activeScope` says `space` (because
    // the boss page's 「文件夹」 preview panel mounted after it and
    // overwrote the global). The dock must still render the
    // current-app tree — the old `selectFilteredEntries(state)`
    // returned the `space` entries here and every refresh /
    // create / delete in the dock looked like a no-op.
    const state = makeState(
      {
        space: [SAMPLE_ENTRIES[0]],
        'current-app': [SAMPLE_ENTRIES[1]],
      },
      'space', // ← the global disagrees on purpose
    );
    const result = selectFilteredEntriesFor('current-app')(state);
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('src');
  });

  it('keys the selector identity off the scope, so memoised use is safe', () => {
    const state = makeState({ space: SAMPLE_ENTRIES }, 'space');
    expect(selectFilteredEntriesFor('space')(state)).toHaveLength(2);
    expect(selectFilteredEntriesFor('current-app')(state)).toEqual([]);
  });

  it('handles an empty scope without crashing', () => {
    const state = makeState({ space: [] }, 'space');
    expect(selectFilteredEntriesFor('space')(state)).toEqual([]);
  });

  it('returns an empty array (not undefined) when both scopes are empty', () => {
    const state = makeState({}, 'space');
    expect(selectFilteredEntriesFor('space')(state)).toEqual([]);
  });

  it.each<FileScope>(['space', 'current-app'])(
    'is safe to call on the freshly-initialised state (%s)',
    (scope) => {
      // The actual "first render" path: a brand-new app boot
      // mounts the FileList in the dock's CurrentAppTab, which
      // calls the selector before any thunk has had a chance to
      // populate `scopes[scope].entries`. Before hotfix-9 this
      // threw on the very first render.
      const state = {
        file: { ...initialFileState, activeScope: 'current-app' as const },
        artifact: { entries: [], selectedAgentFilter: null, selectedSessionFilter: null },
      } as unknown as RootState;
      const select = selectFilteredEntriesFor(scope);
      expect(() => select(state)).not.toThrow();
      expect(select(state)).toEqual([]);
    },
  );
});

describe('deleteFiles — nested selection hardening', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue(null as never);
  });

  it('deletes only the outermost paths when the selection is nested', async () => {
    // 勾选可以互相嵌套:ctrl 勾中文件夹,再进去勾它里面的文件。
    // 父目录被 remove_dir_all 删掉后,子路径再删就是 NotFound →
    // 老实现串行遇到第一个错就 reject,调用方的 loadDirectory /
    // clearSelection 全在 try 里,一起被跳过 —— 东西删了界面却不动,
    // 而且结果取决于勾选顺序。只删最外层即可。
    const store = makeStore();
    await store.dispatch(
      deleteFiles({ rootPath: '/ws', paths: ['foo', 'foo/a.md', 'bar/b.md'] }),
    );

    expect(deletedPaths()).toEqual(['foo', 'bar/b.md']);
  });

  it('keeps going when one path fails, and reports only the failures', async () => {
    mockInvoke.mockImplementation(async (_cmd, args) => {
      if ((args as { path: string }).path === 'locked.md') throw new Error('EACCES');
      return null as never;
    });
    const store = makeStore();

    await expect(
      store
        .dispatch(deleteFiles({ rootPath: '/ws', paths: ['locked.md', 'ok.md'] }))
        .unwrap(),
    ).rejects.toContain('locked.md');

    // 一个删不掉不该拖垮其余
    expect(deletedPaths()).toEqual(['locked.md', 'ok.md']);
  });
});
