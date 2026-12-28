/**
 * MarkdownLocalImage.tsx — v1.0.33 / plan 078
 *
 * 聊天正文里的**本地图片**内联渲染。
 *
 * ⭐ 为什么要专门覆盖 react-markdown 的 `img`：
 *   react-markdown 默认渲染 `<img src="/Users/…/x.png">` ⇒ 这个 src 会被
 *   webview 当成**应用 origin 下的相对路径**去请求 ⇒ 命中 SPA fallback ⇒
 *   **404 破图**（用户看到的就是「无法内联预览图片」）。
 *   ⇒ 本地路径必须先读成 blob URL（`useLocalMedia`）才能显示。
 *
 * ⭐ 远程图片（`https://…`）**不碰**：那是浏览器自己能取的资源，
 *   本地化只会白白多一次读盘。
 */

import React, { useMemo, useState } from 'react';
import { ImageLightbox } from '../common/ImageLightbox';
import { useLocalMedia } from '../../hooks/useLocalMedia';
import { useMediaContext } from '../../hooks/useMediaContext';
import { isLocalMediaSrc, resolveMediaPathCandidates } from '../../services/chat/mediaArtifacts';

export interface MarkdownLocalImageProps {
  src?: string;
  alt?: string;
  title?: string;
}

export const MarkdownLocalImage: React.FC<MarkdownLocalImageProps> = ({ src, alt, title }) => {
  const ctx = useMediaContext();
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  const isLocal = !!src && isLocalMediaSrc(src);
  const candidates = useMemo(
    () => (isLocal && src ? resolveMediaPathCandidates(src, ctx.baseDirs) : []),
    [isLocal, src, ctx.baseDirs],
  );
  const { url, loading, error } = useLocalMedia(candidates, 'image');

  if (!src) return null;

  // 远程 / 内联 URL ⇒ 原样渲染（浏览器自己能取）
  if (!isLocal) {
    return <img src={src} alt={alt ?? ''} title={title} className="max-w-full rounded" />;
  }

  if (error) {
    return (
      <span
        data-testid="markdown-image-unreadable"
        className="text-[11px] text-claude-textSecondary bg-claude-surfaceInset rounded px-1.5 py-0.5"
      >
        图片不可读
      </span>
    );
  }

  if (loading || !url) {
    return (
      <span
        data-testid="markdown-image-loading"
        className="text-[11px] text-claude-textSecondary bg-claude-surfaceInset rounded px-1.5 py-0.5"
      >
        图片加载中…
      </span>
    );
  }

  return (
    <>
      <img
        data-testid="markdown-image"
        src={url}
        alt={alt ?? ''}
        title={title}
        className="max-w-full rounded cursor-zoom-in hover:opacity-95 transition-opacity"
        onClick={() => setLightboxSrc(url)}
      />
      {lightboxSrc && (
        <ImageLightbox src={lightboxSrc} alt={alt} onClose={() => setLightboxSrc(null)} />
      )}
    </>
  );
};

export default MarkdownLocalImage;
