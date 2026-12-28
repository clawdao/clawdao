import React, { useMemo } from 'react';
import { useLocalFileUrl } from '../../../hooks/useLocalFileUrl';

interface Props {
  rootPath: string;
  filePath: string;
  fileName: string;
}

const AudioPreview: React.FC<Props> = ({ rootPath, filePath, fileName }) => {
  const fullPath = useMemo(() => {
    const normalizedRoot = rootPath.replace(/\/$/, '');
    return `${normalizedRoot}/${filePath}`;
  }, [rootPath, filePath]);

  const { url: audioSrc, loading, error } = useLocalFileUrl(fullPath);

  if (error) {
    return (
      <div className="h-full flex items-center justify-center p-4">
        <div className="text-center text-claude-textSecondary">
          <div className="text-4xl mb-3">🔇</div>
          <p className="text-sm">无法加载音频文件</p>
          <p className="text-xs mt-2 text-red-400">{error}</p>
        </div>
      </div>
    );
  }

  if (loading || !audioSrc) {
    return (
      <div className="h-full flex items-center justify-center p-4">
        <div className="text-center text-claude-textSecondary">
          <div className="text-4xl mb-3">🎵</div>
          <p className="text-sm">音频加载中...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col items-center justify-center p-8">
      <div className="text-5xl mb-6">🎵</div>
      <h3 className="text-base font-medium text-claude-text mb-6 truncate max-w-full">
        {fileName}
      </h3>
      <div className="w-full max-w-md bg-claude-surface rounded-xl border border-claude-border p-4">
        <audio
          controls
          src={audioSrc}
          className="w-full"
          preload="metadata"
          controlsList="nodownload"
        />
      </div>
      <p className="text-xs text-claude-textSecondary mt-4 select-all">
        {fullPath}
      </p>
    </div>
  );
};

export { AudioPreview };
