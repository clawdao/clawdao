/**
 * InlineAudio.tsx
 *
 * 内联音频播放器，自动将本地文件路径转换为 blob URL。
 *
 * 解决 Tauri v2 `convertFileSrc` + `assetProtocol` 在 macOS 上返回 403 的问题，
 * 使用 `@tauri-apps/plugin-fs` 读取文件后创建 blob URL 播放。
 */
import React from 'react';
import { useLocalFileUrl } from '../../hooks/useLocalFileUrl';

interface InlineAudioProps {
  filePath: string;
  className?: string;
  preload?: 'none' | 'metadata' | 'auto';
}

const InlineAudio: React.FC<InlineAudioProps> = ({
  filePath,
  className = 'w-full',
  preload = 'none',
}) => {
  const { url, loading, error } = useLocalFileUrl(filePath);

  if (error) {
    return (
      <div className={`text-xs text-red-400 bg-red-500/10 rounded px-2 py-1 ${className}`}>
        音频加载失败: {error}
      </div>
    );
  }

  if (loading || !url) {
    return (
      <div className={`text-xs text-claude-textSecondary bg-claude-surfaceInset rounded px-2 py-1 ${className}`}>
        音频加载中...
      </div>
    );
  }

  return (
    <audio
      controls
      src={url}
      className={className}
      preload={preload}
    />
  );
};

export { InlineAudio };
