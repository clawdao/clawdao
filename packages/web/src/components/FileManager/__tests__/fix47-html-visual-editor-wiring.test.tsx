/**
 * fix-47 —— 「可视化编辑」与预览的**接线**守卫。
 *
 * 用户诉求（2026-10-30 截图）：「这个 html 页面，希望添加可视化编辑器」。
 *
 * 钉住 3 件事：
 *   ① HTML 预览的工具条上出现「可视化」按钮；
 *   ② 点开 ⇒ **可视化面板与预览并存**（不是把预览顶掉 —— 用户要边看边改）；
 *   ③ 再点一次 ⇒ 收起；换文件 ⇒ 自动收起（否则会对着上一个文件编辑）。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import React from 'react';

import fileReducer, {
  setCurrentPath,
  setPreviewFile,
  setRootPath,
} from '../../../store/slices/file.slice';
import FileManager from '../index';

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === 'list_directory') return [];
    if (cmd === 'read_text_file') return '<html><body><h1>hi</h1></body></html>';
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
vi.mock('../../../services/preview/htmlPreview', () => ({
  buildHtmlPreviewSrc: vi.fn(async () => 'http://127.0.0.1:5291/api/preview/tok/index.html'),
}));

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

function mount() {
  const store = makeStore();
  store.dispatch(setRootPath({ scope: 'current-app', path: '/ws/app' }));
  store.dispatch(setCurrentPath({ scope: 'current-app', path: '.' }));
  store.dispatch(
    setPreviewFile({
      scope: 'current-app',
      file: {
        name: 'index.html',
        path: 'index.html',
        is_dir: false,
        size: 1234,
        modified_at: '2026-10-30T10:00:00.000Z',
        extension: 'html',
      },
    }),
  );

  const utils = render(
    <Provider store={store}>
      <div style={{ height: 600 }}>
        <FileManager embedded scope="current-app" />
      </div>
    </Provider>,
  );
  return { store, ...utils };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('fix-47 —— HTML 可视化编辑器接线', () => {
  it('① 预览工具条上有「可视化」按钮', () => {
    mount();
    expect(screen.getByTestId('html-visual-edit-button')).toBeTruthy();
  });

  it('② 点开 ⇒ 面板与预览**并存**', async () => {
    const { container } = mount();
    expect(screen.queryByTestId('html-visual-editor')).toBeNull();

    // 预览还在加载时按钮是禁用的 ⇒ 等它可用
    const btn = screen.getByTestId('html-visual-edit-button');
    await waitFor(() => expect(btn).not.toBeDisabled());
    fireEvent.click(btn);

    await waitFor(() => expect(screen.getByTestId('html-visual-editor')).toBeTruthy());
    // ⭐ 预览**没被顶掉** —— 用户要边看边改
    expect(container.querySelector('iframe')).toBeTruthy();
  });

  it('③ 再点一次 ⇒ 收起', async () => {
    mount();
    const btn = screen.getByTestId('html-visual-edit-button');
    await waitFor(() => expect(btn).not.toBeDisabled());
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId('html-visual-editor')).toBeTruthy());
    fireEvent.click(btn);
    expect(screen.queryByTestId('html-visual-editor')).toBeNull();
  });

  it('④ 换文件 ⇒ 自动收起（别对着上一个文件编辑）', async () => {
    const { store } = mount();
    const btn = screen.getByTestId('html-visual-edit-button');
    await waitFor(() => expect(btn).not.toBeDisabled());
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId('html-visual-editor')).toBeTruthy());

    act(() => {
      store.dispatch(
        setPreviewFile({
          scope: 'current-app',
          file: {
            name: 'other.html',
            path: 'other.html',
            is_dir: false,
            size: 10,
            modified_at: '2026-10-30T10:00:00.000Z',
            extension: 'html',
          },
        }),
      );
    });

    expect(screen.queryByTestId('html-visual-editor')).toBeNull();
  });
});
