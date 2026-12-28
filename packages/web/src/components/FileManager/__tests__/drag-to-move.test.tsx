/**
 * drag-to-move.test.tsx — 2026-09-10
 *
 * 「拖着调整包含关系」。
 *
 * 后端不需要新命令：`rename_entry` 就是 `fs::rename`，对目录一样成立，
 * 「移动」只是把新路径的父目录换掉。所以这一条链路唯一的风险在**前端**：
 * 落点判定和几个必须挡掉的边界（拖进自己子孙 / 跨根 / 原样落回）。
 *
 * ⚠️ 2026-12-06 起文件模式已删，产品只有阅读视图（文件树）。
 * 所有用例都拖树的行 —— 落点若只写在已删的 FileList 里，测试必红。
 *
 * 边界挡不掉的后果不是报错，是 `fs::rename` 抛一个用户看不懂的错，或者
 * 悄悄把目录树拧成一个环 —— 所以每个 guard 都单独钉一条。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import fileReducer, { setRootPath, type FsEntry } from '../../../store/slices/file.slice';
import { CLAWDAO_FILE_MIME, encodeDragPayload } from '../../../services/appDock/dragPayload';
import FileManager from '../index';

const ROOT = '/ws/demo';

const mock = vi.hoisted(() => ({
  listing: [] as FsEntry[],
  calls: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    mock.calls.push({ cmd, ...args });
    if (cmd === 'list_directory') return mock.listing;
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

function dir(name: string, path = name): FsEntry {
  return { name, path, is_dir: true, size: 0, modified_at: '2026-09-10T00:00:00Z', extension: null };
}

function file(name: string, path = name): FsEntry {
  return { name, path, is_dir: false, size: 3, modified_at: '2026-09-10T00:00:00Z', extension: 'md' };
}

/** jsdom 没有 DataTransfer。记下 effectAllowed，那条 copyMove 是"移动"能成立的前提。 */
function makeDataTransfer() {
  const store = new Map<string, string>();
  const types: string[] = [];
  return {
    types,
    files: [] as unknown as FileList,
    dropEffect: 'none',
    effectAllowed: 'none',
    setData(type: string, value: string) {
      store.set(type, value);
      if (!types.includes(type)) types.push(type);
    },
    getData(type: string) {
      return store.get(type) ?? '';
    },
  };
}

/** 2026-12-06 起文件模式已删，产品只有阅读视图（文件树）。 */
function mountDock() {
  const store = configureStore({
    reducer: {
      file: fileReducer,
      artifact: (
        s = { entries: [], selectedAgentFilter: null, selectedSessionFilter: null },
      ) => s,
    },
  });
  store.dispatch(setRootPath({ scope: 'space', path: ROOT }));
  render(
    <Provider store={store}>
      <FileManager embedded scope="space" />
    </Provider>,
  );
  return store;
}

/** 按树的行钩子取一行。 */
async function row(path: string) {
  let el: Element | null = null;
  await waitFor(() => {
    el = document.querySelector(`[data-tree-path="${path}"]`);
    expect(el).not.toBeNull();
  });
  return el as unknown as HTMLElement;
}

/** 走一次真实的 dragstart → dragover → drop 序列。 */
async function drag(
  from: HTMLElement,
  to: HTMLElement,
) {
  const dt = makeDataTransfer();
  fireEvent.dragStart(from, { dataTransfer: dt });
  fireEvent.dragOver(to, { dataTransfer: dt });
  fireEvent.drop(to, { dataTransfer: dt });
  fireEvent.dragEnd(from, { dataTransfer: dt });
  return dt;
}

function renameCalls() {
  return mock.calls.filter((c) => c.cmd === 'rename_entry');
}

describe('默认视图（只有文件树）里拖拽移动', () => {
  beforeEach(() => {
    mock.listing = [dir('docs'), file('a.md')];
    mock.calls = [];
    vi.clearAllMocks();
  });

  it('drops a file into a folder → rename_entry with the new parent', async () => {
    mountDock();
    await drag(await row('a.md'), await row('docs'));

    await waitFor(() => {
      expect(renameCalls()).toContainEqual({
        cmd: 'rename_entry',
        root: ROOT,
        oldPath: 'a.md',
        newPath: 'docs/a.md',
      });
    });
  });

  it('drops a folder into a folder', async () => {
    mock.listing = [dir('docs'), dir('assets')];
    mountDock();
    await drag(await row('assets'), await row('docs'));

    await waitFor(() => {
      expect(renameCalls()).toContainEqual({
        cmd: 'rename_entry',
        root: ROOT,
        oldPath: 'assets',
        newPath: 'docs/assets',
      });
    });
  });

  it('drops onto the tree panel (root) → moves back out to the workspace root', async () => {
    // 根目录行已隐藏 ⇒ 落点挂在目录栏容器上（仍是 path '.'），
    // 拼路径要走 "落在根下" 那条分支，不能拼成 './x'
    mock.listing = [dir('b', 'a/b')];
    mountDock();
    const panel = document.querySelector('[data-testid="directory-tree"]') as HTMLElement;
    await drag(await row('a/b'), panel);

    await waitFor(() => {
      expect(renameCalls()).toContainEqual({
        cmd: 'rename_entry',
        root: ROOT,
        oldPath: 'a/b',
        newPath: 'b',
      });
    });
  });

  it('a folder row is a drop target (not just draggable)', async () => {
    mountDock();
    const dst = await row('docs');
    const dt = makeDataTransfer();
    dt.setData(
      CLAWDAO_FILE_MIME,
      encodeDragPayload([
        { version: 1, source: 'space', rootPath: ROOT, path: 'a.md', name: 'a.md', isDir: false },
      ]),
    );
    fireEvent.dragOver(dst, { dataTransfer: dt });

    // dragover 上不 preventDefault 的话浏览器不认这里是落点，drop 根本不触发 ——
    // 这正是"行能拖、但拖上去没反应"的那种坏法。
    expect(dt.dropEffect).toBe('move');
  });
});

describe('必须挡掉的边界', () => {
  beforeEach(() => {
    mock.calls = [];
    vi.clearAllMocks();
  });

  it('refuses to move a folder into its own descendant', async () => {
    // 造一个深层条目当落点：它自己是 docs 的子孙。
    mock.listing = [dir('docs'), dir('sub', 'docs/sub')];
    mountDock();
    const dst = await row('docs/sub');
    await drag(await row('docs'), dst);

    // 先确认落点确实被认了出来（否则这条会因为"什么都没发生"而假通过）
    expect(dst.getAttribute('data-tree-path')).toBe('docs/sub');
    expect(renameCalls()).toHaveLength(0);
  });

  it('does nothing when the drop comes from another root (cross-scope)', async () => {
    mock.listing = [dir('docs'), file('a.md')];
    mountDock();
    const dst = await row('docs');
    const dt = makeDataTransfer();
    // 手工造一份"别的工作区根"的 payload —— 跨根移动要拷贝+删除，不支持。
    dt.setData(
      CLAWDAO_FILE_MIME,
      encodeDragPayload([
        { version: 1, source: 'current-app', rootPath: '/other/app', path: 'x.md', name: 'x.md', isDir: false },
      ]),
    );
    fireEvent.dragOver(dst, { dataTransfer: dt });
    fireEvent.drop(dst, { dataTransfer: dt });

    await waitFor(() => {
      expect(renameCalls()).toHaveLength(0);
    });
  });

  it('files are not drop targets', async () => {
    mock.listing = [dir('docs'), file('a.md')];
    mountDock();
    await drag(await row('docs'), await row('a.md'));

    await waitFor(() => {
      expect(renameCalls()).toHaveLength(0);
    });
  });
});
