/**
 * services/llm/contentBlock.ts — v1.0.30 onion model: single source of truth
 * for multi-modal user-message content blocks.
 *
 * 真值源：pi-ai SDK `UserMessage.content` (node_modules/@earendil-works/pi-ai/dist/types.d.ts:274)
 *   type UserMessage = {
 *     role: 'user';
 *     content: string | (TextContent | ImageContent)[];
 *     timestamp: number;
 *   };
 *   TextContent  = { type: 'text';  text: string }
 *   ImageContent = { type: 'image'; data: string (裸 base64,无 data: 前缀); mimeType: string }
 *
 * 洋葱皮契约（§10 单一机制）：
 *   - 同一份 data（一张图的 base64）在 L0~L5 各层只做"翻译"，不允许任何层"重塑"。
 *   - 旧的 3 套 ContentPart 形状（`{ type: 'image', image: data URL }` / pi-ai 原生
 *     `{ type: 'image', data, mimeType }` / dispatch.ts 内部拼装的同形异构）必须全部
 *     收敛到这一个 `ContentBlock` 联合类型。
 *   - 旧名 `ContentPart` / `TextContentPart` / `ImageContentPart` / `PiImageContentBlock`
 *     全部 re-export 自本文件，调用方 import path 维持不变但底层是同一份 schema。
 *
 * 唯一允许的转换：`Attachment` (data URL) → `ImageContentBlock` (裸 base64 + mimeType)，
 * 通过 `attachmentToContentBlock()` 完成。其它任何"翻译"必须显式写在本文件内。
 */
import type { Attachment } from '../../hooks/useAttachmentPicker';

/** 文本 part。 */
export interface TextContentBlock {
  type: 'text';
  text: string;
}

/** 图片 part。`data` 是裸 base64 payload（无 `data:` URI 前缀），`mimeType` e.g. `image/png`。 */
export interface ImageContentBlock {
  type: 'image';
  data: string;
  mimeType: string;
}

export type ContentBlock = TextContentBlock | ImageContentBlock;

const DATA_URL_RE = /^data:([^;]+);base64,(.*)$/i;

/**
 * 一条 `Attachment` → 一个 `ContentBlock`。
 *
 *   - image + data URL  → `{ type: 'image', data: 裸 base64, mimeType }`
 *   - image + 非 data URL 或缺 data → null（让调用方走 fallback：写盘 + read 工具）
 *   - text/* + 非空 data → `{ type: 'text', text: att.data }`
 *   - 其它（PDF / zip / 二进制 / 空 data）→ null（fallback：占位符 / 写盘）
 *
 * 这是全链路**唯一**的"data URL → 裸 base64"翻译点。任何其它位置出现
 * "split data URL" / "slice comma" 的代码都视为 §10 单一机制违规,应当被收敛到此处。
 */
export function attachmentToContentBlock(att: Attachment): ContentBlock | null {
  if (att.isImage) {
    if (!att.data) return null;
    const m = DATA_URL_RE.exec(att.data);
    if (!m) return null;
    return { type: 'image', data: m[2], mimeType: m[1] };
  }
  if (att.mime.startsWith('text/') && att.data) {
    return { type: 'text', text: att.data };
  }
  return null;
}

/**
 * 批量转换。已过滤 null；返回 `[]` 表示"没有任何可用 block"。
 * 与 `attachmentImageBlocks` 旧行为的差异：现在包含 text/* 附件;旧实现
 * 只取 image，二者行为面不同，使用方应迁移到本函数。
 */
export function attachmentsToContentBlocks(attachments?: readonly Attachment[]): ContentBlock[] {
  if (!attachments || attachments.length === 0) return [];
  const blocks: ContentBlock[] = [];
  for (const att of attachments) {
    const block = attachmentToContentBlock(att);
    if (block) blocks.push(block);
  }
  return blocks;
}
