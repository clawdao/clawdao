/**
 * delete-selected.test.tsx — 2026-09-10
 *
 * 「删除所选」对文件夹生效 —— 要三处一起成立,缺一个都回到「点了没反应」:
 *
 *   1. `DirectoryTree` 的 `DirNode` 以前**没有任何选中入口**(单击展开、
 *      双击进入、右键菜单),阅读视图(默认)下文件夹永远进不了
 *      `selectedFiles`,于是「删除所选」看起来只认文件。FileList 侧
 *      一直支持 ctrl/shift 勾文件夹 —— 差的只是树上这条路。
 *   2. `BatchToolbar` 把 `selectedFiles` 原样交给 `deleteFiles`,而 Rust
 *      的 `delete_entry` 本来就 `metadata.is_dir() → remove_dir_all`。
 *   3. 确认框原来写死「此文件」,删文件夹时也在说"文件"。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import fileReducer, { setRootPath, type FsEntry } from '../../../store/slices/file.slice';
import FileManager from '../index';

const ROOT = '/ws/demo';

const mock = vi.hoisted(() => ({
  listing: [] as FsEntry[],
  calls: [] as Array<{ cmd: string; path?: string }>,
}));

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string, args?: { path?: string }) => {
    mock.calls.push({ cmd, path: args?.path });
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

function dir(name: string): FsEntry {
  return { name, path: name, is_dir: true, size: 0, modified_at: '2026-09-10T00:00:00Z', extension: null };
}

function file(name: string): FsEntry {
  return { name, path: name, is_dir: false, size: 3, modified_at: '2026-09-10T00:00:00Z', extension: 'md' };
}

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
}

describe('删除所选 on folders', () => {
  beforeEach(() => {
    mock.listing = [dir('docs'), file('a.md')];
    mock.calls = [];
    vi.clearAllMocks();
  });

  it('ctrl-click a folder in the tree, then 删除所选 deletes it', async () => {
    const user = userEvent.setup();
    mountDock();

    // 树上 ctrl + 单击文件夹 —— 新增的入口
    fireEvent.click(await screen.findByText('docs'), { ctrlKey: true });

    expect(await screen.findByText('已选择 1 项')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '删除所选' }));

    // 文件夹要有文件夹的措辞,不能再说「此文件」
    // ⚠️ v1.0.38 / plan 166 W0-4：删除不再永久 ⇒ 文案改成「移入垃圾箱，30 天内可还原」。
    //    <p> 的直接文本节点被 <b> 打断 ⇒ getByText 的整串精确匹配会失配 ⇒ 用正则匹配前缀，
    //    再单独断言「垃圾箱」三个字（它在自己的 <b> 里）。
    expect(screen.getByText(/确定要删除此文件夹及其全部内容吗/)).toBeTruthy();

    const dialog = screen.getByText('确认删除').closest('div') as HTMLElement;
    expect(within(dialog).getByText('垃圾箱')).toBeTruthy();
    expect(within(dialog).getByText(/30 天内可还原/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: '删除' }));

    await waitFor(() => {
      expect(mock.calls).toContainEqual({ cmd: 'delete_entry', path: 'docs' });
    });

    // 删完收摊:选择清空,工具条消失
    await waitFor(() => {
      expect(screen.queryByText('已选择 1 项')).toBeNull();
    });
  });
});
