/**
 * context-menu-dialogs.test.tsx — 2026-09-10
 *
 * 「右键菜单里的 重命名 / 删除 点了没反应」的回归锁。
 *
 * `ContextMenu` 把 `RenameDialog` / `DeleteConfirm` 渲染成菜单 div 的**兄弟节点**
 * (fragment 里并列),而菜单的 `ref` 只包住菜单本身,`handleClickOutside` 却挂在
 * `document` 的 mousedown 上。于是打开对话框之后,点在对话框上的第一下 mousedown
 * 就是「菜单外面」→ `onClose()` → 整个 ContextMenu(连同对话框)被卸载 →
 * 真正的 click 还没派发到确认按钮,`onConfirm` 永远不执行。
 *
 * 菜单里其他三项(复制路径 / 在 Finder 中显示 / 在默认应用中打开)都是在菜单按钮
 * 自身的一次 click 里干完活 —— 那个按钮在 `ref` 里面 —— 所以只有这两项看起来是死的。
 * 这也解释了为什么 `删除所选`(BatchToolbar)是好的:它压根没有 click-outside 监听,
 * 模态框自己管自己的生命周期。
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
  calls: [] as string[],
}));

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string) => {
    mock.calls.push(cmd);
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

/** Mount the dock's reader view and right-click the one file in it. */
async function openContextMenuOn(name: string) {
  mock.listing = [file(name)];
  mock.calls = [];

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

  fireEvent.contextMenu(await screen.findByText(name));
}

describe('right-click menu dialogs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('重命名 reaches rename_entry', async () => {
    const user = userEvent.setup();
    await openContextMenuOn('a.md');

    await user.click(screen.getByRole('button', { name: '重命名' }));

    const input = screen.getByDisplayValue('a.md');
    await user.clear(input);
    await user.type(input, 'b.md');
    await user.click(screen.getByRole('button', { name: '确认' }));

    await waitFor(() => {
      expect(mock.calls).toContain('rename_entry');
    });
  });

  it('删除 reaches delete_entry', async () => {
    const user = userEvent.setup();
    await openContextMenuOn('a.md');

    await user.click(screen.getByRole('button', { name: '删除' }));

    // The menu's own 删除 is still mounted behind the dialog — scope to it.
    const dialog = screen.getByText('确认删除').closest('div') as HTMLElement;
    await user.click(within(dialog).getByRole('button', { name: '删除' }));

    await waitFor(() => {
      expect(mock.calls).toContain('delete_entry');
    });
  });
});
