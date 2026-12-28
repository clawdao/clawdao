import React from 'react';
import { ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline';
// ⭐ 安全收窄（2026-12-07）：本地文件用 opener 插件（权限 opener:allow-open-path），
//   不再走 plugin-shell 的 open —— 后者的 path scope 已收窄为仅 http(s) URL。
import { openPath } from '@tauri-apps/plugin-opener';
import { resolveEntryPath } from '../../../services/fs/pathUtils';

interface Props {
  rootPath: string;
  filePath: string;
  fileName: string;
}

const FallbackPreview: React.FC<Props> = ({ rootPath, filePath, fileName }) => {
  // ⭐ v1.0.39：不再硬拼 `'/'`（Windows root 上会变成 `C:\a/b` 混用串）。
  const fullPath = resolveEntryPath(rootPath, filePath);
  const ext = fileName.split('.').pop()?.toUpperCase() || '未知';

  const handleOpen = () => {
    openPath(fullPath).catch(console.error);
  };

  return (
    <div className="p-4 text-center">
      <div className="text-5xl mb-4">📄</div>
      <h3 className="text-base font-medium text-claude-text mb-1">{fileName}</h3>
      <p className="text-sm text-claude-textSecondary mb-1">类型: {ext}</p>
      <p className="text-xs text-claude-textSecondary mb-4 break-all">{fullPath}</p>
      <button
        onClick={handleOpen}
        className="inline-flex items-center gap-1.5 px-4 py-2 bg-claude-accent text-white rounded text-sm hover:opacity-90 transition-opacity"
      >
        <ArrowTopRightOnSquareIcon className="w-4 h-4" />
        在默认应用中打开
      </button>
    </div>
  );
};

export { FallbackPreview };
