// @vitest-environment jsdom
/**
 * ImageLightbox.test.tsx —— 图片大图查看器「缩放 + 拖动平移」守卫
 *
 * 用户 2026-12-27 批注（截图）：「点开图片，新增一个缩放功能/拖动功能，方便查看」。
 *
 * 覆盖：
 *   G1 缩放纯函数：大图倍率上限 500% / 拖动偏移夹取；
 *   G2 浮层 pill 的 `+` / `−` / `重置` 与百分比文案；
 *   G3 滚轮缩放（原生非 passive 监听，无需 Ctrl/⌘）；
 *   G4 放大后拖动平移（100% 时不平移）；
 *   G5 键盘 `+` / `-` / `0` 与双击切换；
 *   G6 文件预览 ImagePreview 点开图片 ⇒ 使用共享大图查看器（同一机制）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';

import { ImageLightbox } from '../ImageLightbox';
import { ImagePreview } from '../../FileManager/previews/ImagePreview';
import {
  clampLightboxOffset,
  clampPreviewZoom,
  formatPreviewZoom,
  PREVIEW_LIGHTBOX_ZOOM_MAX,
  stepPreviewZoom,
} from '../../../services/preview/previewZoom';

const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

vi.mock('../../../services/fileBlobUrl', () => ({
  readFileToBlobUrl: vi.fn(async () => PNG_1PX),
  revokeBlobUrl: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: vi.fn(async () => undefined),
}));

function percent(): string {
  return screen.getByTestId('preview-zoom-percent').textContent || '';
}

function stage(): HTMLElement {
  return screen.getByTestId('image-lightbox-stage');
}

function img(): HTMLImageElement {
  return screen.getByTestId('image-lightbox-img') as HTMLImageElement;
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => cleanup());

describe('G1 大图缩放/平移纯函数', () => {
  it('大图上限 500%，普通预览上限仍为 300%', () => {
    expect(clampPreviewZoom(9)).toBe(3);
    expect(clampPreviewZoom(9, PREVIEW_LIGHTBOX_ZOOM_MAX)).toBe(5);
    expect(stepPreviewZoom(5, 1, PREVIEW_LIGHTBOX_ZOOM_MAX)).toBe(5);
    expect(formatPreviewZoom(5, PREVIEW_LIGHTBOX_ZOOM_MAX)).toBe('500%');
  });

  it('100% 时拖动偏移归零；放大后夹在图片覆盖视口的范围内', () => {
    expect(clampLightboxOffset({ x: 80, y: -40 }, 1, { width: 800, height: 600 }, { width: 800, height: 600 }))
      .toEqual({ x: 0, y: 0 });
    // 图片 800x600 放大 2 倍 ⇒ 每边可拖动 (1600-800)/2 = 400 / (1200-600)/2 = 300
    expect(clampLightboxOffset({ x: 999, y: -999 }, 2, { width: 800, height: 600 }, { width: 800, height: 600 }))
      .toEqual({ x: 400, y: -300 });
    // 尺寸未知（未布局）时不误清零
    expect(clampLightboxOffset({ x: 30, y: 10 }, 2, { width: 0, height: 0 }, { width: 0, height: 0 }))
      .toEqual({ x: 30, y: 10 });
  });
});

describe('G2~G5 共享大图查看器交互', () => {
  it('G2 打开即 100%：`+` / `−` / `重置` 生效并同步 transform', () => {
    const onClose = vi.fn();
    render(<ImageLightbox src={PNG_1PX} alt="框架图.png" onClose={onClose} />);

    expect(screen.getByTestId('preview-zoom-toolbar')).toBeTruthy();
    expect(percent()).toBe('100%');
    expect(img().style.transform).toContain('scale(1)');

    fireEvent.click(screen.getByTestId('preview-zoom-in'));
    expect(percent()).toBe('110%');
    expect(img().style.transform).toContain('scale(1.1)');

    fireEvent.click(screen.getByTestId('preview-zoom-out'));
    expect(percent()).toBe('100%');

    fireEvent.click(screen.getByTestId('preview-zoom-in'));
    fireEvent.click(screen.getByTestId('preview-zoom-in'));
    expect(percent()).toBe('120%');
    fireEvent.click(screen.getByTestId('preview-zoom-reset'));
    expect(percent()).toBe('100%');

    fireEvent.click(screen.getByLabelText('关闭预览'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('G3 滚轮缩放（无需 Ctrl/⌘，向上滚放大）', () => {
    render(<ImageLightbox src={PNG_1PX} onClose={() => {}} />);

    fireEvent.wheel(stage(), { deltaY: -100 });
    expect(percent()).toBe('110%');

    fireEvent.wheel(stage(), { deltaY: 100 });
    expect(percent()).toBe('100%');
  });

  it('G4 放大后按住拖动平移；100% 时拖动不产生偏移', () => {
    render(<ImageLightbox src={PNG_1PX} onClose={() => {}} />);

    // 100%：拖动不平移
    fireEvent.pointerDown(stage(), { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(stage(), { pointerId: 1, clientX: 160, clientY: 140 });
    expect(img().style.transform).toContain('translate(0px, 0px)');
    fireEvent.pointerUp(stage(), { pointerId: 1 });

    // 放大到 200% 后拖动
    fireEvent.wheel(stage(), { deltaY: -1000 });
    expect(percent()).toBe('200%');
    fireEvent.pointerDown(stage(), { pointerId: 2, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(stage(), { pointerId: 2, clientX: 160, clientY: 140 });
    expect(img().style.transform).toContain('translate(60px, 40px)');
    fireEvent.pointerUp(stage(), { pointerId: 2 });

    // 重置后平移归零
    fireEvent.click(screen.getByTestId('preview-zoom-reset'));
    expect(img().style.transform).toContain('translate(0px, 0px) scale(1)');
  });

  it('G5 键盘 `+` / `0` 与双击切换生效', () => {
    render(<ImageLightbox src={PNG_1PX} onClose={() => {}} />);

    fireEvent.keyDown(window, { key: '=' });
    expect(percent()).toBe('110%');
    fireEvent.keyDown(window, { key: '0' });
    expect(percent()).toBe('100%');

    fireEvent.doubleClick(stage());
    expect(percent()).toBe('200%');
    fireEvent.doubleClick(stage());
    expect(percent()).toBe('100%');
  });

  it('G6 文件预览点开图片 ⇒ 共享大图查看器（含缩放/拖动）', async () => {
    render(<ImagePreview rootPath="/ws/app" filePath="框架图.png" fileName="框架图.png" />);

    const thumb = await screen.findByAltText('框架图.png');
    fireEvent.click(thumb);

    expect(screen.getByTestId('preview-zoom-toolbar')).toBeTruthy();
    expect(screen.getByTestId('image-lightbox-stage')).toBeTruthy();
    fireEvent.click(screen.getByTestId('preview-zoom-in'));
    expect(percent()).toBe('110%');
  });
});
