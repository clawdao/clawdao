/**
 * services/chat/__tests__/attachmentPrompt.no-inline-image.test.ts
 * — v1.0.34 / plan 105 G5
 *
 * 守卫的命题：**大图不许再被内联进 prompt 正文**。
 *
 * 真机 2026-11-10 10:22：一张 578KB 的图 ⇒ base64 ≈ 771KB 进了正文
 * ⇒ 侧写 `promptChars=788833` ⇒ sidecar 把它写进会话 JSONL ⇒ 卡死。
 */

import { describe, it, expect } from 'vitest';
import {
  buildAttachmentPromptSuffix,
  withAttachmentPromptSuffix,
  ATTACHMENT_IMAGE_INLINE_MAX_CHARS,
  ATTACHMENT_IMAGE_NOT_INLINED_NOTE,
} from '../attachmentPrompt';
import type { Attachment } from '../../../hooks/useAttachmentPicker';

function bigImage(): Attachment {
  return {
    id: 'att-1',
    name: 'image.png',
    mime: 'image/png',
    size: 578 * 1024,
    // 578KB 的图 ⇒ base64 ≈ 771KB
    data: `data:image/png;base64,${'A'.repeat(771_000)}`,
    isImage: true,
  };
}

describe('plan 105 G5 —— 大图不再内联进 prompt 正文', () => {
  it('⭐⭐⭐ 落盘失败 + 大图 ⇒ 正文里**没有** base64', () => {
    const suffix = buildAttachmentPromptSuffix([bigImage()], new Map());
    expect(suffix).not.toContain('base64,');
    expect(suffix).toContain('未内联');
    expect(suffix.length).toBeLessThan(500);
  });

  it('⭐⭐⭐ 落盘失败 + 大图 ⇒ 提示语占位符在位', () => {
    const suffix = buildAttachmentPromptSuffix([bigImage()], new Map());
    expect(suffix).toContain(ATTACHMENT_IMAGE_NOT_INLINED_NOTE.replace('{name}', 'image.png').replace('{path}', '（落盘失败）'));
  });

  it('⭐⭐ 落盘成功 ⇒ 走「已保存到 …」的指路文案（老行为不变）', () => {
    const paths = new Map([['att-1', '.clawdao-uploads/att-1.png']]);
    const suffix = buildAttachmentPromptSuffix([bigImage()], paths);
    expect(suffix).toContain('已保存到: .clawdao-uploads/att-1.png');
    expect(suffix).not.toContain('base64,');
  });

  it('⭐⭐ 极小的图 ⇒ 仍然内联（不吃 content block 的模型也能看到）', () => {
    const tiny: Attachment = {
      id: 'att-tiny',
      name: 'tiny.png',
      mime: 'image/png',
      size: 100,
      data: `data:image/png;base64,${'A'.repeat(1_000)}`,
      isImage: true,
    };
    const suffix = buildAttachmentPromptSuffix([tiny], new Map());
    expect(suffix).toContain('base64,');
    expect(tiny.data.length).toBeLessThan(ATTACHMENT_IMAGE_INLINE_MAX_CHARS);
  });

  it('⭐⭐⭐ withAttachmentPromptSuffix：整条消息也不许带 base64', () => {
    const text = withAttachmentPromptSuffix('看看这张图', [bigImage()], new Map());
    expect(text).not.toContain('base64,');
    expect(text.length).toBeLessThan(1_000);
    expect(text.startsWith('看看这张图')).toBe(true);
  });

  it('⭐⭐ 文本附件的老行为不变（≤4000 字符内联）', () => {
    const txt: Attachment = {
      id: 'att-txt',
      name: 'a.md',
      mime: 'text/markdown',
      size: 10,
      data: '# hello',
      isImage: false,
    };
    const suffix = buildAttachmentPromptSuffix([txt], new Map());
    expect(suffix).toContain('[文件: a.md]');
    expect(suffix).toContain('# hello');
  });
});
