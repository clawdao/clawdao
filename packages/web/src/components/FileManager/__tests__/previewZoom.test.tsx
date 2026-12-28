/**
 * previewZoom.test.tsx —— v1.0.34 / plan 121 守卫：文件管理器预览缩放
 *
 * 用户 2026-11-14 批注（图1 / 图2）：
 *   「添加一个缩放功能，按住 ctrl + 滚轮 可以放大页面文字浏览」
 *   「添加一个快捷缩放功能，按住 ctrl + 滚轮 可自由放大缩小」
 *
 * 六条契约：
 *   G1 档位语义（纯函数）：clamp / 步进 / 百分比文案 / 滚轮累计 / 快捷键命中；
 *   G2 预览区**原生** wheel 监听：Ctrl/⌘ + 滚轮 ⇒ 倍率变化（浮层百分比跟着变）；
 *   G3 浮层 pill 的 `+` / `−` / `重置` 三键真的生效；
 *   G4 键盘 `Ctrl/⌘ + +` / `-` / `0` 生效（且**输入框里不抢键**）；
 *   G5 换预览文件 ⇒ 倍率回到 100%（倍率是「看这份文件时的视角」，不是全局偏好）；
 *   G6 三类预览（md / 图片 / html）都把倍率挂到了**自己的最小可缩放节点**上。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import React from 'react';

import fileReducer, {
  setCurrentPath,
  setPreviewFile,
  setRootPath,
} from '../../../store/slices/file.slice';
import FileManager from '../index';
import {
  accumulateZoomDelta,
  clampPreviewZoom,
  formatPreviewZoom,
  isEditableTarget,
  PREVIEW_ZOOM_DEFAULT,
  PREVIEW_ZOOM_MAX,
  PREVIEW_ZOOM_MIN,
  previewZoomKeyAction,
  stepPreviewZoom,
} from '../../../services/preview/previewZoom';

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === 'list_directory') return [];
    if (cmd === 'read_text_file') return '# 标题\n\n正文一段。';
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

function mountMd() {
  const store = makeStore();
  store.dispatch(setRootPath({ scope: 'current-app', path: '/ws/app' }));
  store.dispatch(setCurrentPath({ scope: 'current-app', path: '.' }));
  store.dispatch(
    setPreviewFile({
      scope: 'current-app',
      file: {
        name: 'readme.md',
        path: 'readme.md',
        is_dir: false,
        size: 100,
        modified_at: '2026-11-14T10:00:00.000Z',
        extension: 'md',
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

function percent(): string {
  return screen.getByTestId('preview-zoom-percent').textContent || '';
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ── G1 档位语义（纯函数）────────────────────────────────────────────────

describe('G1 缩放档位（纯函数）', () => {
  it('clamp：越界夹回区间，非数字回默认', () => {
    expect(clampPreviewZoom(0.1)).toBe(PREVIEW_ZOOM_MIN);
    expect(clampPreviewZoom(9)).toBe(PREVIEW_ZOOM_MAX);
    expect(clampPreviewZoom(Number.NaN)).toBe(PREVIEW_ZOOM_DEFAULT);
  });

  it('步进：放大 / 缩小 / 到边界停住', () => {
    expect(stepPreviewZoom(1, 1)).toBe(1.1);
    expect(stepPreviewZoom(1, -1)).toBe(0.9);
    expect(stepPreviewZoom(PREVIEW_ZOOM_MAX, 1)).toBe(PREVIEW_ZOOM_MAX);
    expect(stepPreviewZoom(PREVIEW_ZOOM_MIN, -1)).toBe(PREVIEW_ZOOM_MIN);
  });

  it('百分比文案：110% / 100%', () => {
    expect(formatPreviewZoom(1)).toBe('100%');
    expect(formatPreviewZoom(1.1)).toBe('110%');
  });

  it('滚轮累计：满一格（100px）才走一档，余数留到下一格', () => {
    // 触控板：小步进 ⇒ 攒着不动
    expect(accumulateZoomDelta(0, -40)).toEqual({ acc: -40, steps: 0 });
    // 攒够一格 ⇒ 走一档，且只消费整格部分
    expect(accumulateZoomDelta(-40, -60)).toEqual({ acc: 0, steps: -1 });
    // 鼠标滚轮一格 ≈ 100px ⇒ 正好一档
    expect(accumulateZoomDelta(0, -100)).toEqual({ acc: 0, steps: -1 });
  });

  it('快捷键命中：+ / - / 0', () => {
    expect(previewZoomKeyAction('+')).toBe('in');
    expect(previewZoomKeyAction('=')).toBe('in');
    expect(previewZoomKeyAction('-')).toBe('out');
    expect(previewZoomKeyAction('0')).toBe('reset');
    expect(previewZoomKeyAction('a')).toBeNull();
  });

  it('可编辑目标：输入框 / CodeMirror 都要挡住快捷键', () => {
    const input = document.createElement('input');
    expect(isEditableTarget(input)).toBe(true);
    const div = document.createElement('div');
    expect(isEditableTarget(div)).toBe(false);
  });
});

// ── G2~G6 行为 ─────────────────────────────────────────────────────────

describe('G2~G6 预览缩放（行为）', () => {
  it('G2 缩放浮层在，且初始是 100%', () => {
    mountMd();
    expect(screen.getByTestId('preview-zoom-toolbar')).toBeTruthy();
    expect(percent()).toBe('100%');
  });

  it('G2 Ctrl/⌘ + 滚轮 ⇒ 倍率变化（向上滚 = 放大）', () => {
    const { container } = mountMd();
    const host = container.querySelector('[data-testid="preview-zoom-toolbar"]')
      ?.parentElement as HTMLElement;
    expect(host).toBeTruthy();

    fireEvent.wheel(host, { ctrlKey: true, deltaY: -120 });
    expect(percent()).toBe('110%');

    fireEvent.wheel(host, { ctrlKey: true, deltaY: 120 });
    expect(percent()).toBe('100%');
  });

  it('G2 不按 Ctrl 的普通滚轮**不**改倍率', () => {
    const { container } = mountMd();
    const host = container.querySelector('[data-testid="preview-zoom-toolbar"]')
      ?.parentElement as HTMLElement;
    fireEvent.wheel(host, { deltaY: -120 });
    expect(percent()).toBe('100%');
  });

  it('G3 浮层三键：`+` / `−` / `重置`', () => {
    mountMd();
    fireEvent.click(screen.getByTestId('preview-zoom-in'));
    expect(percent()).toBe('110%');
    fireEvent.click(screen.getByTestId('preview-zoom-out'));
    expect(percent()).toBe('100%');
    fireEvent.click(screen.getByTestId('preview-zoom-in'));
    fireEvent.click(screen.getByTestId('preview-zoom-in'));
    expect(percent()).toBe('120%');
    fireEvent.click(screen.getByTestId('preview-zoom-reset'));
    expect(percent()).toBe('100%');
  });

  it('G4 键盘 Ctrl+=/Ctrl+0 生效', () => {
    const { container } = mountMd();
    const host = container.querySelector('[data-testid="preview-zoom-toolbar"]')
      ?.parentElement as HTMLElement;
    // 指针悬停 ⇒ 快捷键生效条件之一
    fireEvent.mouseEnter(host);
    fireEvent.keyDown(window, { key: '=', ctrlKey: true });
    expect(percent()).toBe('110%');
    fireEvent.keyDown(window, { key: '0', ctrlKey: true });
    expect(percent()).toBe('100%');
  });

  it('G5 换预览文件 ⇒ 倍率回到 100%', () => {
    const { store } = mountMd();
    const host = screen.getByTestId('preview-zoom-toolbar').parentElement as HTMLElement;
    fireEvent.mouseEnter(host);
    fireEvent.keyDown(window, { key: '=', ctrlKey: true });
    expect(percent()).toBe('110%');

    act(() => {
      store.dispatch(
        setPreviewFile({
          scope: 'current-app',
          file: {
            name: 'other.md',
            path: 'other.md',
            is_dir: false,
            size: 100,
            modified_at: '2026-11-14T10:00:00.000Z',
            extension: 'md',
          },
        }),
      );
    });

    expect(percent()).toBe('100%');
  });

  it('G6 md 预览：倍率挂在正文（#output）上', async () => {
    mountMd();
    const output = await screen.findByText('标题');
    const content = output.closest('#output') as HTMLElement;
    expect(content).toBeTruthy();
    expect(content.getAttribute('data-preview-zoom')).toBe('1');
  });
});
