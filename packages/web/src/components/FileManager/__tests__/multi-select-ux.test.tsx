/**
 * multi-select-ux.test.tsx —— 文件树多选守卫（2026-12-06 精简）。
 *
 * 用户 2026-11-17 批注「前面的多选框去掉」⇒ 树行没有勾选框；
 * 多选入口统一为 ctrl/cmd + 单击。
 *
 * ⭐ 2026-12-06 文件模式及其功能（列表勾选框 / 图标卡片 / 列表模式）已删，
 * 原「双栏列表模式」与「图标模式」两组守卫随功能一起移除；树形态的行为继续钉住。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import fileReducer, { setRootPath, type FsEntry } from '../../../store/slices/file.slice';
import FileManager from '../index';

const ROOT = '/ws/demo';

const mock = vi.hoisted(() => ({
  listing: [] as FsEntry[],
  docsChildren: [] as FsEntry[],
  calls: [] as Array<{ cmd: string; path?: string }>,
}));

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string, args?: { path?: string }) => {
    mock.calls.push({ cmd, path: args?.path });
    if (cmd === 'list_directory') {
      if (args?.path === 'docs') return mock.docsChildren;
      return mock.listing;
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

function dir(name: string, path = name): FsEntry {
  return { name, path, is_dir: true, size: 0, modified_at: '2026-11-09T00:00:00Z', extension: null };
}

function file(name: string, path = name): FsEntry {
  return { name, path, is_dir: false, size: 3, modified_at: '2026-11-09T00:00:00Z', extension: 'md' };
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
  return store;
}

async function row(attr: 'data-tree-path', path: string) {
  let el: Element | null = null;
  await waitFor(() => {
    el = document.querySelector(`[${attr}="${path}"]`);
    expect(el).not.toBeNull();
  });
  return el as unknown as HTMLElement;
}

function spaceState(store: ReturnType<typeof mountDock>) {
  return store.getState().file.scopes.space;
}

describe('阅读视图（文件树）：树行**没有**勾选框（v1.0.35 / plan 124）', () => {
  beforeEach(() => {
    mock.listing = [dir('docs'), dir('assets'), file('a.md')];
    mock.docsChildren = [];
    mock.calls = [];
    vi.clearAllMocks();
  });

  it('⭐ 树行里**不再渲染勾选框**（用户 2026-11-17 批注：前面的多选框去掉）', async () => {
    mountDock();

    const docs = await row('data-tree-path', 'docs');
    const a = await row('data-tree-path', 'a.md');

    expect(within(docs).queryByRole('checkbox')).toBeNull();
    expect(within(a).queryByRole('checkbox')).toBeNull();
  });

  it('⭐ 多选入口没丢：ctrl + 单击文件夹行 ⇒ 选中，且**不展开、不进目录**', async () => {
    mock.docsChildren = [file('inner.md')];
    const store = mountDock();

    const docs = await row('data-tree-path', 'docs');
    fireEvent.click(within(docs).getByText('docs'), { ctrlKey: true });

    await waitFor(() => {
      expect(spaceState(store).selectedFiles).toEqual(['docs']);
    });
    expect(screen.queryByText('inner.md')).toBeNull();
    expect(
      mock.calls.filter((c) => c.cmd === 'list_directory' && c.path === 'docs'),
    ).toHaveLength(0);
    expect(spaceState(store).currentPath).toBe('.');
    expect(await screen.findByText('已选择 1 项')).toBeTruthy();
  });

  it('展开仍然走 chevron（原有行为不变）', async () => {
    mock.docsChildren = [file('inner.md')];
    mountDock();

    const docs = await row('data-tree-path', 'docs');
    fireEvent.click(within(docs).getByRole('button'));

    expect(await screen.findByText('inner.md')).toBeTruthy();
  });

  it('ctrl + 单击行仍然切换选中（原有行为不变）', async () => {
    const store = mountDock();

    const a = await row('data-tree-path', 'a.md');
    const name = within(a).getByText('a.md');

    fireEvent.click(name, { ctrlKey: true });
    await waitFor(() => {
      expect(spaceState(store).selectedFiles).toContain('a.md');
    });

    fireEvent.click(name, { ctrlKey: true });
    await waitFor(() => {
      expect(spaceState(store).selectedFiles).not.toContain('a.md');
    });
  });

  it('树行带 select-none', async () => {
    mountDock();

    const docs = await row('data-tree-path', 'docs');
    expect(docs.className).toContain('select-none');
  });
});
