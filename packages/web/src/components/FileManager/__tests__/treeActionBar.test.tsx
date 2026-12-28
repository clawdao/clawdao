// @vitest-environment jsdom
/**
 * treeActionBar.test.tsx —— 目录栏顶部按钮栏的行为守卫。
 *
 * 1. 「目录」标题 + 根目录行都不再显示；
 * 2. 新建文件 / 新建文件夹在目录栏顶部；
 *    ⭐ 2026-12-07 批注：「整理」按钮已迁到顶部工具条（「图谱」右侧），
 *      统一搜索框也迁到工具条中间 —— 目录栏只留新建类操作；
 * 3. 按现有从左到右的顺序展开，放不下的收进右侧「更多」下拉。
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import { computeTreeActions, TreeActionBar } from '../DirectoryTree';
import fileReducer, { setRootPath, type FsEntry } from '../../../store/slices/file.slice';
import FileManager from '../index';

const ROOT = '/ws/demo';

const mock = vi.hoisted(() => ({ listing: [] as FsEntry[] }));

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string) => {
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
  return { name, path, is_dir: true, size: 0, modified_at: '2026-12-06T00:00:00Z', extension: null };
}
function file(name: string, path = name): FsEntry {
  return { name, path, is_dir: false, size: 3, modified_at: '2026-12-06T00:00:00Z', extension: 'md' };
}

beforeEach(() => {
  mock.listing = [dir('docs'), file('a.md')];
});
afterEach(() => cleanup());

describe('computeTreeActions —— 折叠优先级', () => {
  it('⭐ 宽面板：两个按钮按现有从左到右顺序全部展开（整理已迁工具条）', () => {
    const { visible, hidden } = computeTreeActions(400, 'space');
    expect(visible.map((a) => a.id)).toEqual(['newFile', 'newFolder']);
    expect(hidden).toEqual([]);
  });

  it('⭐⭐ 变窄：按从左到右的顺序保留，放不下的从右往左依次收起', () => {
    // 两按钮总宽 78+4+96 = 178，240 放得下全部
    expect(computeTreeActions(240, 'space').visible.map((a) => a.id)).toEqual([
      'newFile', 'newFolder',
    ]);
    expect(computeTreeActions(240, 'space').hidden).toEqual([]);
    expect(computeTreeActions(160, 'space').visible.map((a) => a.id)).toEqual(['newFile']);
    expect(computeTreeActions(160, 'space').hidden.map((a) => a.id)).toEqual(['newFolder']);
  });

  it('⭐ 展开的相对顺序永远不变（不会因折叠重排）', () => {
    for (const width of [400, 240, 160]) {
      const ids = computeTreeActions(width, 'space').visible.map((a) => a.id);
      expect(ids).toEqual(['newFile', 'newFolder'].slice(0, ids.length));
    }
  });

  it('⭐ 2026-12-07 批注：整理不再在目录栏按钮里（迁移到工具条）', () => {
    expect(computeTreeActions(400, 'space').visible.map((a) => a.id)).not.toContain('organize');
    expect(computeTreeActions(400, 'current-app').visible.map((a) => a.id)).toEqual([
      'newFile', 'newFolder',
    ]);
  });
});

describe('TreeActionBar —— 渲染与点击', () => {
  function renderBar(width: number, scope: 'space' | 'current-app' = 'space') {
    const onCreate = vi.fn();
    render(
      <TreeActionBar
        width={width}
        scope={scope}
        disabled={false}
        onCreate={onCreate}
      />,
    );
    return { onCreate };
  }

  it('⭐ 按钮触发原有回调（目录栏不再有整理入口）', async () => {
    const user = userEvent.setup();
    const { onCreate } = renderBar(400);
    await user.click(screen.getByTitle('新建 Markdown 文件'));
    expect(onCreate).toHaveBeenCalledWith('file');
    await user.click(screen.getByTitle('新建文件夹'));
    expect(onCreate).toHaveBeenCalledWith('folder');
    expect(screen.queryByTitle(/整理：/)).toBeNull();
  });

  it('⭐⭐ 收起的按钮进「更多」下拉，点开后仍能触发', async () => {
    const user = userEvent.setup();
    const { onCreate } = renderBar(160);
    // 展开区没有新建文件夹，只有「更多」
    expect(screen.queryByTitle('新建文件夹')).toBeNull();
    await user.click(screen.getByTestId('tree-actions-more'));
    await user.click(screen.getByTitle('新建文件夹'));
    expect(onCreate).toHaveBeenCalledWith('folder');
  });

  it('⭐ 放得下全部时不出现「更多」按钮', () => {
    renderBar(400);
    expect(screen.queryByTestId('tree-actions-more')).toBeNull();
  });
});

describe('目录树结构 —— 标题与根节点隐藏', () => {
  it('⭐⭐ 渲染后没有根目录行，也没有「目录」标题；按钮栏在顶部', async () => {
    const store = configureStore({ reducer: { file: fileReducer } });
    store.dispatch(setRootPath({ scope: 'space', path: ROOT }));
    render(
      <Provider store={store as any}>
        <FileManager embedded scope="space" />
      </Provider>,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-tree-path="docs"]')).not.toBeNull();
    });
    expect(document.querySelector('[data-tree-path="."]')).toBeNull();
    expect(screen.queryByText('目录')).toBeNull();
    expect(screen.getByTestId('tree-action-bar')).toBeTruthy();
  });

  it('⭐⭐ 2026-12-06 批注：按钮栏固定，只有目录树滚动（搜索框已迁工具条）', async () => {
    const store = configureStore({ reducer: { file: fileReducer } });
    store.dispatch(setRootPath({ scope: 'space', path: ROOT }));
    render(
      <Provider store={store as any}>
        <FileManager embedded scope="space" />
      </Provider>,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-tree-path="docs"]')).not.toBeNull();
    });

    const header = screen.getByTestId('tree-fixed-header');
    const scroll = screen.getByTestId('tree-scroll-area');
    expect(header.className).toContain('shrink-0');
    expect(scroll.className).toContain('flex-1');
    expect(scroll.className).toContain('overflow-y-auto');
    // 搜索框已在顶部工具条（2026-12-07 批注）⇒ 目录栏固定头部只有按钮栏。
    expect(within(header).queryByTestId('unified-search')).toBeNull();
    expect(screen.getByTestId('unified-search')).toBeTruthy();
    expect(within(header).getByTestId('tree-action-bar')).toBeTruthy();
    expect(scroll.querySelector('[data-tree-path="docs"]')).not.toBeNull();
    // 面板本体不再整体滚动（否则固定头部仍会跟着滚走）。
    expect(screen.getByTestId('file-tree-panel').querySelector('.overflow-auto')).toBeNull();
  });
});
