/**
 * services/chat/attachmentPrompt.test.ts — ponytail self-check
 *
 * Lazy code without its check is unfinished. The fold-into-prompt
 * logic is the only path by which uploaded files reach the LLM, so
 * any drift here directly becomes the "上传了 plan.md 但 LLM 说没
 * 看到文档" bug — the symptom that motivated this module.
 *
 * Run with `yarn test` (vitest) from apps/desktop.
 */
import { describe, expect, it } from 'vitest';
import {
  ATTACHMENT_TEXT_MAX_CHARS,
  buildAttachmentPromptSuffix,
  withAttachmentPromptSuffix,
  attachmentImageBlocks,
} from './attachmentPrompt';
import type { Attachment } from '../../hooks/useAttachmentPicker';

const baseAttachment = (overrides: Partial<Attachment>): Attachment => ({
  id: 'att-1',
  name: 'plan.md',
  mime: 'text/markdown',
  size: 0,
  data: '',
  isImage: false,
  ...overrides,
});

describe('buildAttachmentPromptSuffix', () => {
  it('returns "" for undefined / empty attachments', () => {
    expect(buildAttachmentPromptSuffix()).toBe('');
    expect(buildAttachmentPromptSuffix([])).toBe('');
  });

  it('inlines text files as fenced code blocks', () => {
    const out = buildAttachmentPromptSuffix([
      baseAttachment({ name: 'plan.md', mime: 'text/markdown', data: '# hello\nbody' }),
    ]);
    expect(out).toBe('[文件: plan.md]\n```\n# hello\nbody\n```');
  });

  it('truncates text content past the 4000-char cap', () => {
    const big = 'x'.repeat(ATTACHMENT_TEXT_MAX_CHARS + 100);
    const out = buildAttachmentPromptSuffix([
      baseAttachment({ name: 'big.txt', mime: 'text/plain', data: big }),
    ]);
    expect(out).toContain('...（内容已截断）');
    // ponytail: the meaningful invariant is "the data slice handed
    // to the LLM is exactly the cap" — the wrapper (fence + "...（截断）"
    // marker) lives outside the content budget.
    const head = 'x'.repeat(ATTACHMENT_TEXT_MAX_CHARS);
    expect(out).toContain(head);
    expect(out).not.toContain('x'.repeat(ATTACHMENT_TEXT_MAX_CHARS + 1));
  });

  it('inlines images as markdown data URL when no saved path is provided', () => {
    // v1.0.29 fix #1: Tauri 模式默认先写文件 + 路径 + read 工具提示(更可靠,
    // 见下个 test)。但 web 模式 / Tauri 保存失败时,仍 fallback 到 markdown
    // data URL —— 多模态 LLM (Claude 3 / GPT-4V) 能解,文本 LLM 当噪音忽略。
    const out = buildAttachmentPromptSuffix([
      baseAttachment({
        name: 'shot.png',
        mime: 'image/png',
        isImage: true,
        data: 'data:image/png;base64,AAAA',
      }),
    ]);
    expect(out).toBe('![shot.png](data:image/png;base64,AAAA)');
    expect(out).toContain('data:image/png');
  });

  it('emits file path + read-tool hint when caller pre-saved the image (v1.0.29 fix #1)', () => {
    // 调用者 (`saveImageAttachmentsToProject` in Tauri 模式) 先把 data URL
    // 解码写到 project cwd 的 `.clawdao-uploads/<id>.<ext>`,这里拿到相对路径
    // → 告诉 LLM 用 read 工具读图。Pi SDK read 工具原生多模态,可靠解析 PNG/JPG。
    const saved = new Map([['att-1', '.clawdao-uploads/att-1.png']]);
    const out = buildAttachmentPromptSuffix(
      [
        baseAttachment({
          name: 'shot.png',
          mime: 'image/png',
          isImage: true,
          data: 'data:image/png;base64,AAAA',
        }),
      ],
      saved,
    );
    // v1.0.39 / plan 189：不再引导模型去用 read 工具（图片已随消息发送）。
    expect(out).toBe('[图片附件: shot.png，已保存到: .clawdao-uploads/att-1.png，图片已随本消息发送，直接查看即可，无需用 read 工具读取]');
    expect(out).not.toContain('data:image/png');
  });

  it('falls back to placeholder when image has no data URL (e.g. Tauri edge case)', () => {
    const out = buildAttachmentPromptSuffix([
      baseAttachment({
        name: 'shot.png',
        mime: 'image/png',
        isImage: true,
        data: '',
      }),
    ]);
    expect(out).toBe('[图片附件: shot.png（未内联；如需分析可用 Pi 原生工具读图）]');
  });

  it('falls back to metadata-only for binary / unknown mime', () => {
    const out = buildAttachmentPromptSuffix([
      baseAttachment({ name: 'a.zip', mime: 'application/zip', data: '' }),
    ]);
    expect(out).toBe('[附件: a.zip (application/zip)]');
  });

  it('joins multiple attachments with a blank line', () => {
    const out = buildAttachmentPromptSuffix([
      baseAttachment({ name: 'a.md', mime: 'text/markdown', data: 'A' }),
      baseAttachment({ id: 'att-2', name: 'b.md', mime: 'text/markdown', data: 'B' }),
    ]);
    expect(out).toBe('[文件: a.md]\n```\nA\n```\n\n[文件: b.md]\n```\nB\n```');
  });
});

describe('withAttachmentPromptSuffix', () => {
  it('passes the original text through when there are no attachments', () => {
    expect(withAttachmentPromptSuffix('hi')).toBe('hi');
    expect(withAttachmentPromptSuffix('hi', [])).toBe('hi');
  });

  it('appends the suffix with a blank-line separator', () => {
    const out = withAttachmentPromptSuffix('这个文件主要内容是什么？', [
      baseAttachment({ name: 'turbo.json', mime: 'text/plain', data: '{}' }),
    ]);
    expect(out).toBe('这个文件主要内容是什么？\n\n[文件: turbo.json]\n```\n{}\n```');
  });
});

describe('attachmentImageBlocks', () => {
  it('returns [] for undefined / empty / non-image attachments', () => {
    expect(attachmentImageBlocks()).toEqual([]);
    expect(attachmentImageBlocks([])).toEqual([]);
    expect(
      attachmentImageBlocks([
        baseAttachment({ name: 'a.txt', mime: 'text/plain', data: 'x' }),
      ]),
    ).toEqual([]);
  });

  it('converts a data-URL image into a pi-ai image content block', () => {
    const blocks = attachmentImageBlocks([
      baseAttachment({
        name: 'shot.png',
        mime: 'image/png',
        isImage: true,
        data: 'data:image/png;base64,AAAABBBB',
      }),
    ]);
    expect(blocks).toEqual([
      { type: 'image', data: 'AAAABBBB', mimeType: 'image/png' },
    ]);
  });

  it('extracts the mime type from the data URL prefix', () => {
    const blocks = attachmentImageBlocks([
      baseAttachment({
        name: 'shot.jpg',
        mime: 'image/jpeg',
        isImage: true,
        data: 'data:image/jpeg;base64,/9j/4AAQ',
      }),
    ]);
    expect(blocks[0]?.mimeType).toBe('image/jpeg');
    expect(blocks[0]?.data).toBe('/9j/4AAQ');
  });

  it('skips malformed / non-base64 image data', () => {
    const blocks = attachmentImageBlocks([
      baseAttachment({ id: 'att-bad', name: 'bad.png', mime: 'image/png', isImage: true, data: 'data:image/png,no-base64' }),
      baseAttachment({ id: 'att-empty', name: 'e.png', mime: 'image/png', isImage: true, data: '' }),
    ]);
    expect(blocks).toEqual([]);
  });
});
