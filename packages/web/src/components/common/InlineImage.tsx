/**
 * InlineImage.tsx
 *
 * 内联图片组件，自动将本地文件路径转换为 blob URL。
 *
 * 解决 Tauri v2 `convertFileSrc` + `assetProtocol` 在 macOS 上返回 403 的问题。
 */
import React from 'react';
import { useLocalFileUrl } from '../../hooks/useLocalFileUrl';

interface InlineImageProps {
  filePath: string;
  alt?: string;
  className?: string;
  onClick?: () => void;
}

const InlineImage: React.FC<InlineImageProps> = ({
  filePath,
  alt = '',
  className = '',
  onClick,
}) => {
  const { url, loading, error } = useLocalFileUrl(filePath);

  if (error) {
    return (
      <div className={`text-xs text-red-400 bg-red-500/10 rounded px-2 py-1 flex items-center justify-center ${className}`}>
        图片加载失败
      </div>
    );
  }

  if (loading || !url) {
    return (
      <div className={`text-xs text-claude-textSecondary bg-claude-surfaceInset rounded px-2 py-1 flex items-center justify-center ${className}`}>
        图片加载中...
      </div>
    );
  }

  return (
    <img
      src={url}
      alt={alt}
      className={className}
      onClick={onClick}
      draggable={false}
    />
  );
};

export { InlineImage };
