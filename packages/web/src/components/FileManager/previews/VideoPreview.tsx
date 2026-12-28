import React from 'react';
import { InlineVideo } from '../../common/InlineVideo';

interface Props {
  rootPath: string;
  filePath: string;
  fileName: string;
}

const VideoPreview: React.FC<Props> = ({ rootPath, filePath, fileName }) => {
  const fullPath = React.useMemo(() => {
    const normalizedRoot = rootPath.replace(/\/$/, '');
    return `${normalizedRoot}/${filePath}`;
  }, [rootPath, filePath]);

  return (
    <div className="h-full flex flex-col p-4">
      <h3 className="text-base font-medium text-claude-text mb-3 truncate">
        {fileName}
      </h3>
      <div className="flex-1 flex items-center justify-center bg-black/30 rounded-xl overflow-hidden">
        <InlineVideo
          filePath={fullPath}
          className="w-full h-full max-h-full object-contain"
          controls
        />
      </div>
      <p className="text-xs text-claude-textSecondary mt-2 select-all truncate">
        {fullPath}
      </p>
    </div>
  );
};

export { VideoPreview };
