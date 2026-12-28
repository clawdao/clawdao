/**
 * InlineVideo.tsx
 *
 * 内联视频播放器，自动将本地文件路径转换为 blob URL。
 *
 * 解决 Tauri v2 `convertFileSrc` + `assetProtocol` 在 macOS 上返回 403 的问题。
 */
import React from 'react';
import { useLocalFileUrl } from '../../hooks/useLocalFileUrl';

interface InlineVideoProps {
  filePath: string;
  className?: string;
  controls?: boolean;
  preload?: 'none' | 'metadata' | 'auto';
  /** 自动播放（用于循环预览） */
  autoPlay?: boolean;
  /** 静音（自动播放时需要） */
  muted?: boolean;
  /** 循环播放 */
  loop?: boolean;
}

const InlineVideo: React.FC<InlineVideoProps> = ({
  filePath,
  className = 'w-full',
  controls = true,
  preload = 'metadata',
  autoPlay = false,
  muted = false,
  loop = false,
}) => {
  const { url, loading, error } = useLocalFileUrl(filePath);

  if (error) {
    return (
      <div className={`text-xs text-red-400 bg-red-500/10 rounded px-2 py-1 ${className}`}>
        视频加载失败: {error}
      </div>
    );
  }

  if (loading || !url) {
    return (
      <div className={`text-xs text-claude-textSecondary bg-claude-surfaceInset rounded px-2 py-1 ${className}`}>
        视频加载中...
      </div>
    );
  }

  return (
    <video
      controls={controls}
      src={url}
      className={className}
      preload={preload}
      autoPlay={autoPlay}
      muted={muted}
      loop={loop}
    />
  );
};

export { InlineVideo };
