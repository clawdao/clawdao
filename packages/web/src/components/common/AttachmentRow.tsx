/**
 * components/common/AttachmentRow.tsx — v1.0.28-pi plan 20 stage 6
 *
 * Pre-send attachment preview strip. Image → inline thumbnail (max
 * 80×80); text → icon + name; other → generic icon. Each chip has a
 * ✕ remove button. Matches the Codex-style "ComposeBox" preview
 * row in stage 6 §12.2.4.
 *
 * ponytail: zero state — return null on empty. The host should not
 * render the row when the picker has nothing; this is a hard
 * invariant of the Codex card layout.
 *
 * ⭐ v1.0.39 / plan 182 —— **整块灰色芯片都能点开大图**。
 *
 * 用户批注（2026-12-11）：
 *   「只能点击图片区域才能放大图片，期望点击整个灰色区域都能查看图片」
 *
 * 原来只有 32×32 的缩略图 `<img>` 挂了 onClick ⇒ 点文件名 / 点大小 /
 * 点灰色留白都没反应。
 * ⇒ 现在：**芯片本体是一个真 `<button>`**（整块灰色区域都是热区），
 *   ✕ 移出按钮（独立成浮层按钮）⇒
 *   ① 不会出现「可交互元素套可交互元素」；
 *   ② 点 ✕ 不会顺带弹大图。
 */
import React, { useState } from 'react';
import { XMarkIcon, PaperClipIcon } from '@heroicons/react/24/solid';
import type { Attachment } from '../../hooks/useAttachmentPicker';
import { ImageLightbox } from './ImageLightbox';

/** Human-readable file size — same helper as the CEO chat had pre-migration. */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export interface AttachmentRowProps {
  attachments: Attachment[];
  onRemove: (id: string) => void;
}

export const AttachmentRow: React.FC<AttachmentRowProps> = ({ attachments, onRemove }) => {
  // v1.0.29 fix: 图片缩略图点击 → 全屏预览。lightbox 一次只展一张,
  // 用 { src, alt } 记录当前打开的附件,关闭时清空。
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  if (attachments.length === 0 && !lightbox) return null;
  return (
    <>
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pb-2 border-b border-claude-border/40">
          {attachments.map((att) => {
            // 只有**图片**有预览物 ⇒ 只有图片的芯片可点开大图
            // （文本 / 二进制没有可看的东西，不给假 affordance）。
            const previewable = att.isImage && !!att.data;
            const openPreview = () => {
              if (!previewable) return;
              setLightbox({ src: att.data as string, alt: att.name });
            };
            return (
              <div
                key={att.id}
                data-testid="attachment-chip"
                className="relative group flex items-center rounded bg-claude-surfaceInset border border-claude-border text-claude-textSecondary"
                title={previewable ? `${att.mime} · 点击查看大图` : att.mime}
              >
                {/* 整块芯片 = 预览按钮（真 button ⇒ 键盘可达、语义正确）。 */}
                <button
                  type="button"
                  data-testid="attachment-preview"
                  onClick={openPreview}
                  disabled={!previewable}
                  aria-label={previewable ? `查看大图：${att.name}` : undefined}
                  className={
                    'flex items-center gap-1 text-[11px] px-1.5 py-1 pr-5 rounded ' +
                    (previewable
                      ? 'cursor-zoom-in hover:ring-1 hover:ring-claude-accent transition-shadow'
                      : 'cursor-default')
                  }
                >
                  {att.isImage && att.data ? (
                    // eslint-disable-next-line jsx-a11y/img-alt
                    <img
                      src={att.data}
                      alt={att.name}
                      className="w-8 h-8 object-cover rounded"
                    />
                  ) : (
                    <PaperClipIcon className="w-3 h-3 shrink-0" />
                  )}
                  <span className="truncate max-w-[120px]">{att.name}</span>
                  {att.size > 0 && (
                    <span className="text-[10px] opacity-70 shrink-0">{formatBytes(att.size)}</span>
                  )}
                </button>
                {/* 移除按钮独立成浮层 ⇒ 点它不会顺带弹大图。 */}
                <button
                  type="button"
                  data-testid="attachment-remove"
                  onClick={() => onRemove(att.id)}
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-4 h-4 rounded-full flex items-center justify-center text-claude-textSecondary hover:text-red-500 hover:bg-red-50 transition-colors"
                  title="移除附件"
                  aria-label={`移除附件：${att.name}`}
                >
                  <XMarkIcon className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {lightbox && (
        <ImageLightbox
          src={lightbox.src}
          alt={lightbox.alt}
          onClose={() => setLightbox(null)}
        />
      )}
    </>
  );
};

export default AttachmentRow;
