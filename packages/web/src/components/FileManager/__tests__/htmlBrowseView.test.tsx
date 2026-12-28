/**
 * HtmlBrowseView（fix-34）的守卫 —— 「预览必须换源，否则交互全死」。
 *
 * ## 背景（2026-10-27 用户实测）
 *
 * `srcDoc` 预览文档**继承宿主页 CSP**（宿主 `script-src 'self'`）⇒ 预览里的
 * 内联 `<script>` 全被拦 ⇒ 演示稿/看板/原型的按钮全哑。修复 = iframe 用
 * `src=/api/preview/<token>/<rel>`（sidecar 的独立源 + 自带宽松 CSP）。
 *
 * ## 这里钉住的 4 条契约
 *
 * 1. **主通道是 `src`**（`srcDoc` 只作为旧 sidecar 的兼容兜底）；
 * 2. 预览 URL 由 `buildHtmlPreviewSrc(root, path)` 产出（root 是 FileManager 的根）；
 * 3. ⭐ `sandbox` **不含 `allow-same-origin`** —— 预览是不可信内容，不能让它
 *    读 sidecar 的会话 cookie（那等于把 gateway 控制权交出去）；
 * 4. 会话拿不到时**降级**到 `srcDoc`（内容仍可见），而不是白屏。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor, fireEvent } from '@testing-library/react';
import React from 'react';

const mocks = vi.hoisted(() => ({
  buildHtmlPreviewSrc: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('../../../services/preview/htmlPreview', () => ({
  buildHtmlPreviewSrc: mocks.buildHtmlPreviewSrc,
}));
vi.mock('../../../services/tauri', () => ({ invoke: mocks.invoke }));

import { HtmlBrowseView } from '../HtmlBrowseView';

function renderView(
  overrides: Partial<{ rootPath: string; filePath: string; onVisualEdit: () => void; refreshToken: number }> = {},
) {
  return render(
    <HtmlBrowseView
      rootPath={overrides.rootPath ?? '/Users/me/project'}
      filePath={overrides.filePath ?? 'index.html'}
      fileName="index.html"
      onEdit={() => {}}
      onVisualEdit={overrides.onVisualEdit}
      refreshToken={overrides.refreshToken}
    />,
  );
}

beforeEach(() => {
  mocks.buildHtmlPreviewSrc.mockReset();
  mocks.invoke.mockReset();
});

describe('HtmlBrowseView —— 预览通道', () => {
  it('⭐ 主通道是 src（sidecar 独立源），不是 srcDoc', async () => {
    mocks.buildHtmlPreviewSrc.mockResolvedValue(
      'http://127.0.0.1:5291/api/preview/tok/index.html',
    );
    const { container } = renderView();
    await waitFor(() => expect(container.querySelector('iframe')).toBeTruthy());

    const iframe = container.querySelector('iframe')!;
    expect(iframe.getAttribute('src')).toBe('http://127.0.0.1:5291/api/preview/tok/index.html');
    expect(iframe.hasAttribute('srcdoc')).toBe(false);
    expect(iframe.getAttribute('data-preview-mode')).toBe('server');
    // 会话用的是 FileManager 的根目录（相对路径才能在同一棵目录树里解析）
    expect(mocks.buildHtmlPreviewSrc).toHaveBeenCalledWith('/Users/me/project', 'index.html');
  });

  it('⭐⭐ sandbox 必须允许脚本/弹窗，但**不给 allow-same-origin**', async () => {
    mocks.buildHtmlPreviewSrc.mockResolvedValue('http://127.0.0.1:5291/api/preview/tok/index.html');
    const { container } = renderView();
    await waitFor(() => expect(container.querySelector('iframe')).toBeTruthy());

    const sandbox = container.querySelector('iframe')!.getAttribute('sandbox') ?? '';
    expect(sandbox).toContain('allow-scripts');
    expect(sandbox).toContain('allow-popups');
    // ⭐ 安全契约：沙箱里跑的是任意 HTML，同源就等于能读 sidecar 的 cookie
    expect(sandbox).not.toContain('allow-same-origin');
  });

  it('会话拿不到 ⇒ 降级到 srcDoc（内容仍可见），并标记兼容模式', async () => {
    mocks.buildHtmlPreviewSrc.mockRejectedValue(new Error('404'));
    mocks.invoke.mockResolvedValue('<h1>fallback</h1>');
    const { container } = renderView();
    await waitFor(() => expect(container.querySelector('iframe')).toBeTruthy());

    const iframe = container.querySelector('iframe')!;
    expect(iframe.getAttribute('data-preview-mode')).toBe('srcdoc');
    expect(iframe.getAttribute('srcdoc')).toContain('fallback');
    expect(iframe.hasAttribute('src')).toBe(false);
    expect(mocks.invoke).toHaveBeenCalledWith('read_text_file', {
      root: '/Users/me/project',
      path: 'index.html',
    });
  });

  it('两条路都失败 ⇒ 显示错误，不白屏', async () => {
    mocks.buildHtmlPreviewSrc.mockRejectedValue(new Error('404'));
    mocks.invoke.mockRejectedValue(new Error('EACCES'));
    const { getByText } = renderView();
    await waitFor(() => expect(getByText(/EACCES/)).toBeTruthy());
  });

  // ── v1.0.33 / fix-47：可视化编辑入口 + 预览刷新 ────────────────────
  it('⭐「可视化」按钮只在宿主给了 onVisualEdit 时出现，点击会回调', async () => {
    mocks.buildHtmlPreviewSrc.mockResolvedValue('http://127.0.0.1:5291/api/preview/tok/index.html');
    const onVisualEdit = vi.fn();
    const { container, queryByTestId } = renderView({ onVisualEdit });
    await waitFor(() => expect(container.querySelector('iframe')).toBeTruthy());

    const btn = queryByTestId('html-visual-edit-button');
    expect(btn).toBeTruthy();
    fireEvent.click(btn!);
    expect(onVisualEdit).toHaveBeenCalled();
  });

  it('⭐ 没有 onVisualEdit ⇒ 不出现「可视化」按钮（不占工具条）', async () => {
    mocks.buildHtmlPreviewSrc.mockResolvedValue('http://127.0.0.1:5291/api/preview/tok/index.html');
    const { container, queryByTestId } = renderView();
    await waitFor(() => expect(container.querySelector('iframe')).toBeTruthy());
    expect(queryByTestId('html-visual-edit-button')).toBeNull();
  });

  it('⭐⭐ refreshToken 变化 ⇒ 预览 URL 带 cache-buster（否则浏览器拿缓存）', async () => {
    mocks.buildHtmlPreviewSrc.mockResolvedValue('http://127.0.0.1:5291/api/preview/tok/index.html');
    const { container, rerender } = renderView({ refreshToken: 0 });
    await waitFor(() => expect(container.querySelector('iframe')).toBeTruthy());
    expect(container.querySelector('iframe')!.getAttribute('src')).not.toContain('v=');

    rerender(
      <HtmlBrowseView
        rootPath="/Users/me/project"
        filePath="index.html"
        fileName="index.html"
        onEdit={() => {}}
        refreshToken={2}
      />,
    );
    await waitFor(() => {
      expect(container.querySelector('iframe')!.getAttribute('src')).toContain('v=2');
    });
  });
});
