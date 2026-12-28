/**
 * services/llm/__tests__/contentBlock.test.ts — v1.0.30 onion
 *
 * 单一真值 `attachmentToContentBlock` / `attachmentsToContentBlocks` 的
 * 单元测试。这是 ClawDao 全链路唯一允许的"data URL → 裸 base64 + mimeType"
 * 翻译点；测试目标是锁住"不再丢 image data / 不再拍扁"。
 */
import { describe, it, expect } from 'vitest';
import {
  attachmentToContentBlock,
  attachmentsToContentBlocks,
  type ContentBlock,
} from '../contentBlock';
import type { Attachment } from '../../../hooks/useAttachmentPicker';

const pngAttachment: Attachment = {
  id: 'att-png-1',
  name: 'shot.png',
  mime: 'image/png',
  size: 1024,
  data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  isImage: true,
};

const jpegAttachment: Attachment = {
  id: 'att-jpg-1',
  name: 'photo.jpg',
  mime: 'image/jpeg',
  size: 4096,
  data: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD//gA7Q1JFQVR',
  isImage: true,
};

const textAttachment: Attachment = {
  id: 'att-md-1',
  name: 'plan.md',
  mime: 'text/markdown',
  size: 256,
  data: '# Plan\n\nDo the thing.',
  isImage: false,
};

const binaryAttachment: Attachment = {
  id: 'att-pdf-1',
  name: 'doc.pdf',
  mime: 'application/pdf',
  size: 8192,
  data: '',
  isImage: false,
};

const imageNoDataAttachment: Attachment = {
  id: 'att-x-1',
  name: 'corrupt.png',
  mime: 'image/png',
  size: 0,
  data: '',
  isImage: true,
};

const malformedImageAttachment: Attachment = {
  id: 'att-y-1',
  name: 'bad.png',
  mime: 'image/png',
  size: 8,
  data: 'data:image/png,no-base64-marker',
  isImage: true,
};

describe('attachmentToContentBlock', () => {
  it('converts a PNG data URL into a pi-ai ImageContentBlock (裸 base64)', () => {
    const block = attachmentToContentBlock(pngAttachment);
    expect(block).not.toBeNull();
    expect(block?.type).toBe('image');
    if (block?.type === 'image') {
      expect(block.mimeType).toBe('image/png');
      // No 'data:' prefix
      expect(block.data.startsWith('data:')).toBe(false);
      // Original base64 payload is preserved verbatim
      expect(block.data).toBe(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      );
    }
  });

  it('handles jpeg data URLs (mime inferred from data URL prefix)', () => {
    const block = attachmentToContentBlock(jpegAttachment);
    expect(block?.type).toBe('image');
    if (block?.type === 'image') {
      expect(block.mimeType).toBe('image/jpeg');
      expect(block.data).toBe('/9j/4AAQSkZJRgABAQEAYABgAAD//gA7Q1JFQVR');
    }
  });

  it('converts a text/* attachment into a TextContentBlock with raw text', () => {
    const block = attachmentToContentBlock(textAttachment);
    expect(block).toEqual({ type: 'text', text: '# Plan\n\nDo the thing.' });
  });

  it('returns null for binary attachments (PDF / zip / etc.)', () => {
    expect(attachmentToContentBlock(binaryAttachment)).toBeNull();
  });

  it('returns null when isImage is true but data is empty', () => {
    expect(attachmentToContentBlock(imageNoDataAttachment)).toBeNull();
  });

  it('returns null for malformed data URLs (no base64 marker)', () => {
    expect(attachmentToContentBlock(malformedImageAttachment)).toBeNull();
  });
});

describe('attachmentsToContentBlocks', () => {
  it('returns [] for undefined / empty input', () => {
    expect(attachmentsToContentBlocks(undefined)).toEqual([]);
    expect(attachmentsToContentBlocks([])).toEqual([]);
  });

  it('preserves the order: text attachments before image attachments when iterated', () => {
    const blocks: ContentBlock[] = attachmentsToContentBlocks([
      pngAttachment,
      textAttachment,
      jpegAttachment,
    ]);
    expect(blocks).toHaveLength(3);
    expect(blocks[0]?.type).toBe('image');
    expect(blocks[1]?.type).toBe('text');
    expect(blocks[2]?.type).toBe('image');
  });

  it('skips null results (binary / malformed) without breaking the array', () => {
    const blocks: ContentBlock[] = attachmentsToContentBlocks([
      pngAttachment,
      binaryAttachment,
      textAttachment,
      malformedImageAttachment,
    ]);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.type).toBe('image');
    expect(blocks[1]?.type).toBe('text');
  });

  it('output type-narrows correctly to allow `.type === "image"` discrimination', () => {
    const blocks: ContentBlock[] = attachmentsToContentBlocks([pngAttachment, textAttachment]);
    const imageOnly: Array<Extract<ContentBlock, { type: 'image' }>> = blocks
      .filter((b): b is Extract<ContentBlock, { type: 'image' }> => b.type === 'image');
    const textOnly: Array<Extract<ContentBlock, { type: 'text' }>> = blocks
      .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text');
    expect(imageOnly).toHaveLength(1);
    expect(imageOnly[0]?.data.length).toBeGreaterThan(0);
    expect(textOnly[0]?.text).toContain('Plan');
  });
});
