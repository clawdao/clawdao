/**
 * previewFullscreenRegion.test.tsx — v1.0.33 / fix-35 守卫
 *
 * 用户批注（2026-10-27 截图）：预览面板右上角的 ⤢「最好占满文件管理器
 * 的整个区域（黄色线框区域）」。
 *
 * 改之前：`previewFullscreen` 只把「内容区」切成单栏，FileManager 自己的
 * 工具条（阅读/文件 · 新建 · 刷新）和批量条仍然留在上面 ⇒ 预览只占了大半屏，
 * 用户看到的就是「点了全屏还是没占满」。
 *
 * 三条契约：
 *   G1 全屏时**文件管理器工具条必须消失**；
 *   G2 预览容器拿到整个剩余高度（`file-preview-fullscreen` 存在且无工具条祖先）；
 *   G3 退出全屏后工具条必须回来（不能把入口弄丢）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import React from 'react';

import fileReducer, {
  setCurrentPath,
  setPreviewFile,
  setPreviewFullscreen,
  setRootPath,
} from '../../../store/slices/file.slice';
import FileManager from '../index';

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === 'list_directory') return [];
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

function mount(opts: { fullscreen: boolean }) {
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
        modified_at: '2026-10-27T10:00:00.000Z',
        extension: 'html',
      },
    }),
  );
  store.dispatch(setPreviewFullscreen({ scope: 'current-app', fullscreen: opts.fullscreen }));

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

describe('文件预览全屏 —— 占满文件管理器区域', () => {
  it('G1/G2 全屏时工具条消失，预览容器独占整块区域', () => {
    const { container } = mount({ fullscreen: true });

    expect(container.querySelector('[data-guide-id="files.toolbar"]')).toBeNull();
    expect(screen.getByTestId('file-preview-fullscreen')).toBeTruthy();
    // 根节点也把状态挂出来，方便 e2e / 截图验收断言。
    expect(
      container.querySelector('[data-preview-fullscreen="true"]'),
    ).toBeTruthy();
  });

  it('G3 退出全屏后工具条与文件树都回来', () => {
    const { store, container } = mount({ fullscreen: true });
    expect(container.querySelector('[data-guide-id="files.toolbar"]')).toBeNull();

    act(() => {
      store.dispatch(setPreviewFullscreen({ scope: 'current-app', fullscreen: false }));
    });

    expect(container.querySelector('[data-guide-id="files.toolbar"]')).toBeTruthy();
    expect(screen.queryByTestId('file-preview-fullscreen')).toBeNull();
  });

  it('全屏切换按钮仍然在预览面板头部（退出入口不能丢）', () => {
    mount({ fullscreen: true });
    const toggle = screen.getByTestId('preview-fullscreen-toggle');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });
});
