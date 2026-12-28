/**
 * previewSizeGuard.test.tsx —— v1.0.37 / plan 148：**大文件预览闸门**守卫。
 *
 * ## 真机现场（2026-11-24）
 *
 * 用户打开 `base_full_v1.json`（**2.3MB、1 行**）⇒ 桌面端**整个卡死**。
 * 取证（WKWebView = 桌面端真实运行时）：
 *
 * | 体积 | 到可见 |
 * |---|---|
 * | 256KB | 282ms |
 * | 512KB | 1.06s |
 * | 1MB | 3.77s |
 * | **2.3MB** | **19.1s**（= 卡死） |
 *
 * ⚠️ 同一份文档在 Chromium 只要 383ms ⇒ 阈值必须按 **WKWebView** 定。
 *
 * ## 这里钉住的 4 条契约
 *
 * | # | 契约 |
 * |---|---|
 * | G1 | 超预算的文件 ⇒ **压根不读**（零 I/O、零渲染）⇒ 不可能卡 |
 * | G2 | 正常体积的文件 ⇒ 行为**完全不变**（照常读） |
 * | G3 | 「只看开头」⇒ 以 `maxBytes` 限量读（服务端只读前 N 字节） |
 * | G4 | 截断内容**不可编辑、不可落盘**（否则一次编辑就毁掉原文件） |
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, renderHook, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import React from 'react';

import fileReducer, {
  setCurrentPath,
  setPreviewFile,
  setRootPath,
} from '../../../store/slices/file.slice';
import FileManager from '../index';
import { usePreviewTextContent } from '../usePreviewTextContent';
import { PREVIEW_HEAD_BYTES } from '../../../services/preview/previewLimits';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock('../../../services/tauri', () => ({ invoke: mocks.invoke }));
vi.mock('../../../services/agentRouter', () => ({
  agentRouter: { startFileWatcher: vi.fn(), sendEvent: vi.fn() },
}));
vi.mock('../../../services/openFile', () => ({
  openInFolder: vi.fn(),
  openWithDefaultApp: vi.fn(),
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

/** 挂一个「正在预览」的文件。 */
function mountPreview(size: number, extension = 'json', name = 'base_full_v1.json') {
  const store = makeStore();
  store.dispatch(setRootPath({ scope: 'current-app', path: '/ws/app' }));
  store.dispatch(setCurrentPath({ scope: 'current-app', path: '.' }));
  store.dispatch(
    setPreviewFile({
      scope: 'current-app',
      file: {
        name,
        path: name,
        is_dir: false,
        size,
        modified_at: '2026-11-24T10:00:00.000Z',
        extension,
      },
    }),
  );
  return render(
    <Provider store={store}>
      <div style={{ height: 600 }}>
        <FileManager embedded scope="current-app" />
      </div>
    </Provider>,
  );
}

const readCalls = () => mocks.invoke.mock.calls.filter((c) => c[0] === 'read_text_file');

beforeEach(() => {
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'list_directory') return [];
    if (cmd === 'read_text_file') return '{"ok":true}';
    return null;
  });
});

describe('G1/G2 —— 闸门本体', () => {
  it('⭐⭐ 超预算的文件 ⇒ 压根不读（零 I/O）且给出「文件过大」卡片', async () => {
    mountPreview(2_408_390);
    await waitFor(() => expect(screen.getByTestId('preview-too-large')).toBeTruthy());
    // ⭐ 核心断言：**一次 read_text_file 都没发生** ⇒ 不可能触发 WebKit 的超长行排版。
    expect(readCalls()).toHaveLength(0);
    expect(screen.getByText(/文件过大/)).toBeTruthy();
  });

  it('⭐ 正常体积的文件 ⇒ 照常读（行为不变，没有「文件过大」卡片）', async () => {
    mountPreview(1024);
    await waitFor(() => expect(readCalls()).toHaveLength(1));
    expect(screen.queryByTestId('preview-too-large')).toBeNull();
  });
});

describe('G3 —— 「只看开头」', () => {
  it('⭐⭐ 点「只看开头」⇒ 以 maxBytes 限量读（服务端只读前 N 字节）', async () => {
    mountPreview(2_408_390);
    await waitFor(() => expect(screen.getByTestId('preview-too-large')).toBeTruthy());

    fireEvent.click(screen.getByText(/只看开头/));

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        'read_text_file',
        expect.objectContaining({ maxBytes: PREVIEW_HEAD_BYTES }),
      ),
    );
    await waitFor(() => expect(screen.getByTestId('preview-head-banner')).toBeTruthy());
    // 横幅必须说清「只读」—— 截断内容不是文件内容。
    expect(screen.getByTestId('preview-head-banner').textContent || '').toMatch(/只读/);
  });
});

describe('G4 —— 截断内容不可编辑、不可落盘', () => {
  it('⭐⭐ 截断模式下「编辑」不改变内容（不会伪造文件）', async () => {
    const { result } = renderHook(() =>
      usePreviewTextContent({
        rootPath: '/ws/app',
        path: 'base_full_v1.json',
        enabled: true,
        isMarkdown: false,
        sizeBytes: 2_408_390,
      }),
    );

    await waitFor(() => expect(result.current.oversized).toBe(true));
    expect(readCalls()).toHaveLength(0);

    act(() => result.current.showHead());
    await waitFor(() => expect(result.current.headOnly).toBe(true));
    await waitFor(() => expect(result.current.content).not.toBe(''));

    // 模拟「用户改了点东西」⇒ 内容必须**保持原样**（截断视图是只读的）。
    act(() => result.current.updateContent('hacked'));
    expect(result.current.content).not.toBe('hacked');
  });
});
