// @vitest-environment jsdom
/**
 * AttachmentRow.imagePreview.test.tsx — v1.0.39 / plan 182 · 组件级守卫
 *
 * 守的是用户 2026-12-11 批注里的那一条：
 *   「只能点击图片区域才能放大图片，期望点击整个灰色区域都能查看图片」
 *
 * 覆盖：
 *   G1 点**灰色芯片本体**（不是缩略图）⇒ 打开大图
 *   G2 点文件名 / 点大小 ⇒ 同样打开大图（整块都是热区）
 *   G3 点 ✕ ⇒ 只移除附件，**不**弹大图
 *   G4 键盘（Enter）⇒ 也能打开大图（芯片是真 button ⇒ 可聚焦）
 *   G5 非图片附件（文本）⇒ 芯片不可点开（不给假 affordance）
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AttachmentRow } from '../AttachmentRow';
import type { Attachment } from '../../../hooks/useAttachmentPicker';

const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function imageAttachment(over: Partial<Attachment> = {}): Attachment {
  return {
    id: 'att-1',
    name: 'image.png',
    mime: 'image/png',
    size: 589 * 1024,
    data: PNG_1PX,
    isImage: true,
    ...over,
  };
}

/** 大图有没有弹出来（antd Modal 走 portal，落在 document.body 上）。 */
function lightboxOpen(): boolean {
  return document.querySelector('.ant-modal') !== null;
}

beforeEach(() => {
  cleanup();
});
afterEach(() => cleanup());

describe('plan 182 · 批注② 整个灰色区域都能点开大图', () => {
  it('G1 点灰色芯片本体（不是缩略图）也能打开大图', () => {
    render(<AttachmentRow attachments={[imageAttachment()]} onRemove={() => {}} />);

    // 缩略图本身
    const thumb = screen.getByAltText('image.png');
    expect(thumb).toBeTruthy();

    // 点「文件名」那一段（在芯片里，但不在缩略图里）
    fireEvent.click(screen.getByText('image.png'));

    expect(lightboxOpen()).toBe(true);
  });

  it('G2 点「大小」那一段也能打开大图', () => {
    render(<AttachmentRow attachments={[imageAttachment()]} onRemove={() => {}} />);
    fireEvent.click(screen.getByText('589 KB'));
    expect(lightboxOpen()).toBe(true);
  });

  it('G3 点 ✕ 只移除附件，不会顺带弹大图', () => {
    const onRemove = vi.fn();
    render(<AttachmentRow attachments={[imageAttachment()]} onRemove={onRemove} />);

    fireEvent.click(screen.getByTestId('attachment-remove'));

    expect(onRemove).toHaveBeenCalledWith('att-1');
    expect(lightboxOpen()).toBe(false);
  });

  it('G4 键盘 Enter 也能打开大图（芯片是真 button ⇒ 可聚焦）', async () => {
    const user = userEvent.setup();
    render(<AttachmentRow attachments={[imageAttachment()]} onRemove={() => {}} />);
    const trigger = screen.getByTestId('attachment-preview');
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger.hasAttribute('disabled')).toBe(false);

    await user.tab();
    expect(document.activeElement).toBe(trigger);
    await user.keyboard('{Enter}');
    expect(lightboxOpen()).toBe(true);
  });

  it('G5 非图片附件（文本）不弹大图（没有预览物 ⇒ 不给假 affordance）', () => {
    const onRemove = vi.fn();
    render(
      <AttachmentRow
        attachments={[
          {
            id: 'att-txt',
            name: 'notes.txt',
            mime: 'text/plain',
            size: 12,
            data: 'hello',
            isImage: false,
          },
        ]}
        onRemove={onRemove}
      />,
    );

    const trigger = screen.getByTestId('attachment-preview');
    expect(trigger.hasAttribute('disabled')).toBe(true);

    fireEvent.click(trigger);
    expect(lightboxOpen()).toBe(false);
  });
});
