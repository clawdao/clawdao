/**
 * HtmlVisualEditor —— 可视化编辑器的**行为**守卫。
 *
 * 钉住用户诉求逐条落地（2026-10-30）：
 *   ① 打开面板 ⇒ 读文件 ⇒ 列出可编辑元素（文本 / 图片 / 视频）；
 *   ② 改文本 ⇒ **写盘** + 通知外层刷新预览；
 *   ③ 改页面背景色 ⇒ 写盘内容里真的有 background-color；
 *   ④ 图片加链接 ⇒ 写盘内容里真的有 `<a href=…>`（包一层）；
 *   ⑤ 缩放滑杆 ⇒ 按**基准**倍数算宽/高（不是反复相乘）。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
}));

vi.mock('../../../services/tauri', () => ({ invoke: mocks.invoke }));

import { HtmlVisualEditor } from '../HtmlVisualEditor';

const HTML = `<!DOCTYPE html>
<html><head><title>t</title></head>
<body style="background-color: #102030">
  <h1>停留 5 分钟</h1>
  <img src="./assets/hero.png" alt="封面" width="600" height="400">
</body></html>`;

function setup() {
  const onContentChanged = vi.fn();
  render(
    <HtmlVisualEditor
      rootPath="/Users/me/project"
      filePath="index.html"
      onContentChanged={onContentChanged}
      onClose={() => {}}
    />,
  );
  return { onContentChanged };
}

beforeEach(() => {
  cleanup();
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'read_text_file') return HTML;
    if (cmd === 'write_text_file') return undefined;
    return undefined;
  });
});

function lastWrite(): string {
  const call = mocks.invoke.mock.calls
    .filter((c) => c[0] === 'write_text_file')
    .pop();
  return (call?.[1] as { content: string } | undefined)?.content ?? '';
}

describe('HtmlVisualEditor —— 可视化编辑', () => {
  it('① 读文件并列出可编辑元素', async () => {
    setup();
    await waitFor(() => expect(screen.getByTestId('html-visual-editor')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('停留 5 分钟')).toBeInTheDocument());
    expect(screen.getByText('封面')).toBeInTheDocument();
    expect(mocks.invoke.mock.calls.some((c) => c[0] === 'read_text_file')).toBe(true);
  });

  it('② 改文本 ⇒ 写盘 + 通知刷新', async () => {
    const { onContentChanged } = setup();
    await waitFor(() => expect(screen.getByText('停留 5 分钟')).toBeInTheDocument());

    fireEvent.click(screen.getByText('停留 5 分钟'));
    const textarea = await screen.findByLabelText('文本内容');
    fireEvent.change(textarea, { target: { value: '停留 10 分钟' } });

    await waitFor(
      () => {
        expect(lastWrite()).toContain('停留 10 分钟');
      },
      { timeout: 3000 },
    );
    await waitFor(() => expect(onContentChanged).toHaveBeenCalled());
  });

  it('③ 改页面背景色 ⇒ 写盘内容里有 background-color', async () => {
    setup();
    await waitFor(() => expect(screen.getByTestId('html-visual-editor')).toBeInTheDocument());

    const input = await screen.findByLabelText('页面背景色值');
    fireEvent.change(input, { target: { value: '#ff0000' } });

    await waitFor(
      () => {
        expect(lastWrite()).toContain('background-color: rgb(255, 0, 0)');
      },
      { timeout: 3000 },
    );
  });

  it('④ 图片加链接 ⇒ 写盘内容里包了一层 <a>', async () => {
    setup();
    await waitFor(() => expect(screen.getByText('封面')).toBeInTheDocument());

    fireEvent.click(screen.getByText('封面'));
    const href = await screen.findByLabelText('链接地址');
    fireEvent.change(href, { target: { value: 'https://clawdao.com' } });

    await waitFor(
      () => {
        expect(lastWrite()).toContain('<a href="https://clawdao.com">');
      },
      { timeout: 3000 },
    );
  });

  it('⑤ 缩放滑杆按基准倍数算宽度（不反复相乘）', async () => {
    setup();
    await waitFor(() => expect(screen.getByText('封面')).toBeInTheDocument());

    fireEvent.click(screen.getByText('封面'));
    const slider = await screen.findByLabelText('缩放');

    // 基准宽 600 ⇒ 150% ⇒ 900
    fireEvent.change(slider, { target: { value: '150' } });
    await waitFor(
      () => {
        expect(lastWrite()).toContain('width="900"');
      },
      { timeout: 3000 },
    );

    // 再拖到 200% ⇒ 仍然是「基准 600 × 200%」= 1200（不是 900×200%）
    fireEvent.change(slider, { target: { value: '200' } });
    await waitFor(
      () => {
        expect(lastWrite()).toContain('width="1200"');
      },
      { timeout: 3000 },
    );
  });
});
