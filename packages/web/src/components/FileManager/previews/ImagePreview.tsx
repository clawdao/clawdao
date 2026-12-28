import React, { useState } from 'react';
import { ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline';
// ⭐ 安全收窄（2026-12-07）：本地文件用 opener 插件（权限 opener:allow-open-path），
//   不再走 plugin-shell 的 open —— 后者的 path scope 已收窄为仅 http(s) URL。
import { openPath } from '@tauri-apps/plugin-opener';
import { InlineImage } from '../../common/InlineImage';
import { ImageLightbox } from '../../common/ImageLightbox';
import { previewZoomCssValue } from '../../../services/preview/previewZoom';
import { resolveEntryPath } from '../../../services/fs/pathUtils';

interface Props {
  rootPath: string;
  filePath: string;
  fileName: string;
  /**
   * ⭐ v1.0.34 / plan 121 —— 预览缩放倍率（1 = 100%）。
   *
   * 作用在**外层容器**上（CSS `zoom`）⇒ 连同 `max-h-96` 的上限一起放大
   * （上限本身是长度 ⇒ 在缩放坐标系里也按倍率放大 ⇒ 放大后图片不被裁掉）。
   */
  zoom?: number;
}

const ImagePreview: React.FC<Props> = ({ rootPath, filePath, fileName, zoom = 1 }) => {
  const [lightboxOpen, setLightboxOpen] = useState(false);

  // ⭐ v1.0.39：不再硬拼 `'/'`（Windows root 上会变成 `C:\a/b` 混用串）。
  const fullPath = resolveEntryPath(rootPath, filePath);

  const handleOpenExternal = () => {
    openPath(fullPath).catch(console.error);
  };



  return (
    <div className="p-4">
      {/* ⭐ 缩放挂在**图片盒**上（不是外层 p-4）⇒ 只有图片变大，
          下面的「在默认应用中打开」按钮保持正常字号。
          盒子自己的 `overflow-hidden` 在缩放坐标系里裁切 ⇒ 不会把放大的图裁掉。 */}
      <div
        className="cursor-pointer rounded-lg overflow-hidden border border-claude-border hover:border-claude-accent transition-colors"
        data-preview-zoom={zoom}
        style={{ zoom: previewZoomCssValue(zoom) }}
        onClick={() => setLightboxOpen(true)}
      >
        <InlineImage
          filePath={fullPath}
          alt={fileName}
          className="max-w-full max-h-96 mx-auto object-contain"
        />
      </div>
      <div className="mt-2 text-center">
        <button
          onClick={handleOpenExternal}
          className="inline-flex items-center gap-1 text-xs text-claude-textSecondary hover:text-claude-text transition-colors"
        >
          <ArrowTopRightOnSquareIcon className="w-3 h-3" />
          在默认应用中打开
        </button>
      </div>

      {/* 点开图片 ⇒ 共享大图查看器（缩放 + 拖动平移，与其它入口同一机制） */}
      {lightboxOpen && (
        <ImageLightbox
          filePath={fullPath}
          alt={fileName}
          onClose={() => setLightboxOpen(false)}
        />
      )}
    </div>
  );
};

export { ImagePreview };
