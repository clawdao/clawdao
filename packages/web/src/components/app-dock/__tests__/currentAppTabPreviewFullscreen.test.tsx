/**
 * currentAppTabPreviewFullscreen.test.tsx — v1.0.33 / fix-35 守卫
 *
 * 「当前应用」tab 的布局是：应用头（运营管理）→ 动作条（启动/主页/详情）
 * → FileManager。预览全屏如果只让 FileManager 自己收起工具条，上面两层还占着
 * 高度 ⇒ 用户看到的仍是「点了全屏没占满」。
 *
 * 契约：`current-app` scope 进入预览全屏 ⇒ 应用头 + 动作条**都必须让位**；
 * 退出全屏 ⇒ 两者回来（不能把「启动/主页/详情」弄丢）。
 */
import { describe, expect, it, vi } from 'vitest';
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
import { appDockReducer } from '../../../store/slices/appDock.slice';

vi.mock('../../../hooks/useBoundAppForDock', () => ({
  useBoundAppForDock: () => ({
    project: { id: 'p1', name: '运营管理', path: '/ws/app' },
  }),
}));
vi.mock('../../../services/project/useProjectRuntime', () => ({
  useProjectRuntime: () => ({ state: 'running', entryUrl: 'http://127.0.0.1:5180' }),
}));
vi.mock('../../FileManager', () => ({
  default: () => <div data-testid="file-manager" />,
}));
vi.mock('../CurrentAppHeader', () => ({
  CurrentAppHeader: () => <div data-testid="current-app-header" />,
}));
vi.mock('../CurrentAppActions', () => ({
  CurrentAppActions: () => <div data-testid="current-app-actions" />,
}));
vi.mock('../../Apps/AppRunnerModal', () => ({
  AppRunnerModal: () => <div data-testid="app-runner-modal" />,
}));

import { CurrentAppTab } from '../CurrentAppTab';

function mount(fullscreen: boolean) {
  const store = configureStore({
    reducer: {
      file: fileReducer,
      appDock: appDockReducer,
      artifact: (
        s = { entries: [], selectedAgentFilter: null, selectedSessionFilter: null },
      ) => s,
    },
  });
  // 先绑定租：`CurrentAppTab` 的 effect 在 rootPath 与项目路径不一致时会
  // 重设根目录（并清空预览状态）—— 真实使用中用户也是先有应用再点文件。
  store.dispatch(setRootPath({ scope: 'current-app', path: '/ws/app' }));
  store.dispatch(setCurrentPath({ scope: 'current-app', path: '.' }));
  store.dispatch(
    setPreviewFile({
      scope: 'current-app',
      file: {
        name: 'index.html',
        path: 'index.html',
        is_dir: false,
        size: 10,
        modified_at: '2026-10-27T10:00:00.000Z',
        extension: 'html',
      },
    }),
  );
  store.dispatch(setPreviewFullscreen({ scope: 'current-app', fullscreen }));

  const utils = render(
    <Provider store={store}>
      <CurrentAppTab route="stage" />
    </Provider>,
  );
  return { store, ...utils };
}

describe('当前应用 tab —— 预览全屏让位', () => {
  it('全屏时应用头与动作条消失，文件管理器独占整块区域', () => {
    const { container } = mount(true);
    expect(screen.queryByTestId('current-app-header')).toBeNull();
    expect(screen.queryByTestId('current-app-actions')).toBeNull();
    expect(screen.getByTestId('file-manager')).toBeTruthy();
    expect(
      container.querySelector('[data-testid="dock-tab-current-app"]')?.getAttribute('data-preview-fullscreen'),
    ).toBe('true');
  });

  it('非全屏时应用头与动作条都在', () => {
    mount(false);
    expect(screen.getByTestId('current-app-header')).toBeTruthy();
    expect(screen.getByTestId('current-app-actions')).toBeTruthy();
  });

  it('从全屏退出后两者回来（启动/主页/详情不能丢）', () => {
    const { store } = mount(true);
    expect(screen.queryByTestId('current-app-actions')).toBeNull();
    act(() => {
      store.dispatch(setPreviewFullscreen({ scope: 'current-app', fullscreen: false }));
    });
    expect(screen.getByTestId('current-app-actions')).toBeTruthy();
    expect(screen.getByTestId('current-app-header')).toBeTruthy();
  });
});
