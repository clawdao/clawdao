/**
 * create-in-folder.test.tsx — 2026-09-10
 *
 * 「在选中的文件夹下新建内容」。
 *
 * 原来 `handleCreateEntry` 只看 `currentPath`：
 *
 *     const target = currentPath === '.' ? name : `${currentPath}/${name}`;
 *
 * 而默认的阅读视图里，单击文件夹只是**展开**、不进目录，`currentPath` 一直
 * 停在 '.'，所以新建永远落在工作区根目录 —— 用户看到的就是"只能在根目录
 * 下创建"。真正的根因不是路径拼错（那段是对的），是 `currentPath` 在这条
 * 交互里根本不动。
 *
 * 现在两条入口都指向同一个父目录解析：
 *   - 右键某个文件夹 → 点名建在它里面（精确，不需要猜）
 *   - 工具条按钮 → 优先用**唯一选中的文件夹**，否则 `currentPath`
 *
 * 这里把「最终写给 Tauri 的 path」钉死 —— 只断言对话框出现是测不出这个的，
 * 建错目录和建对目录的 UI 表现一模一样。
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
  calls: [] as Array<{ cmd: string; path?: string; content?: string }>,
}));

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string, args?: { path?: string; content?: string }) => {
    mock.calls.push({ cmd, path: args?.path, content: args?.content });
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

/** 走完对话框：填名字 → 点创建。从输入框往上找对话框本体 —— 标题文案
 *  「新建文件」和右键菜单项、工具条按钮是同一个词，直接 getByText 会重。 */
async function submitDialog(name: string) {
  const user = userEvent.setup();
  const input = screen.getByPlaceholderText(/例如/);
  const dialog = input.closest('.bg-claude-surface') as HTMLElement;
  await user.clear(input);
  await user.type(input, name);
  await user.click(within(dialog).getByRole('button', { name: '创建' }));
}

describe('新建 goes into the targeted folder, not the workspace root', () => {
  beforeEach(() => {
    mock.listing = [dir('docs'), file('a.md')];
    mock.calls = [];
    vi.clearAllMocks();
  });

  it('right-clicking a folder creates inside it', async () => {
    mountDock();
    fireEvent.contextMenu(await screen.findByText('docs'));

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '新建文件' }));

    // 对话框要写明落在哪，否则"建完了不知道建哪去了"
    expect(await screen.findByText('位置:docs')).toBeTruthy();

    await submitDialog('plan.md');

    await waitFor(() => {
      expect(mock.calls).toContainEqual({
        cmd: 'write_text_file',
        path: 'docs/plan.md',
        content: '',
      });
    });
  });

  it('right-clicking a folder creates a subfolder inside it', async () => {
    mountDock();
    fireEvent.contextMenu(await screen.findByText('docs'));

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '新建文件夹' }));
    await submitDialog('sub');

    await waitFor(() => {
      expect(mock.calls).toContainEqual({ cmd: 'create_directory', path: 'docs/sub', content: undefined });
    });
  });

  it('the toolbar button targets the selected folder', async () => {
    mountDock();
    // 树上 ctrl + 单击选中文件夹（单击本身只会展开）
    fireEvent.click(await screen.findByText('docs'), { ctrlKey: true });
    expect(await screen.findByText('已选择 1 项')).toBeTruthy();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /新建文件夹/ }));

    expect(await screen.findByText('位置:docs')).toBeTruthy();
    await submitDialog('from-toolbar');

    await waitFor(() => {
      expect(mock.calls).toContainEqual({
        cmd: 'create_directory',
        path: 'docs/from-toolbar',
        content: undefined,
      });
    });
  });

  it('falls back to the workspace root when a FILE is selected', async () => {
    mountDock();
    fireEvent.click(await screen.findByText('a.md'), { ctrlKey: true });
    expect(await screen.findByText('已选择 1 项')).toBeTruthy();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /新建文件夹/ }));
    await submitDialog('at-root');

    // 选中的是文件 → 不能把文件当目录用，回落根目录
    await waitFor(() => {
      expect(mock.calls).toContainEqual({
        cmd: 'create_directory',
        path: 'at-root',
        content: undefined,
      });
    });
  });

  it('files do not offer 新建 in the context menu', async () => {
    mountDock();
    fireEvent.contextMenu(await screen.findByText('a.md'));

    // 先等菜单起来（重命名是菜单项之一）
    expect(await screen.findByRole('button', { name: '重命名' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '新建文件' })).toBeNull();
  });
});
