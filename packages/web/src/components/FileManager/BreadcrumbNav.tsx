import React from 'react';
import { useFileActions, useFileScopeState } from './index';
import { pathBasename } from '../../utils/pathBasename';

const BreadcrumbNav: React.FC = () => {
  const { setCurrentPath, loadDirectory } = useFileActions();
  const { currentPath, rootPath } = useFileScopeState();

  // Show root name, or the last 2 segments of the path
  const segments = currentPath === '.' ? [] : currentPath.split('/');
  // Windows root（`C:\...\proj`）用 split('/') 会整串返回 ⇒ 用跨平台 basename。
  const rootLabel = pathBasename(rootPath) || 'Workspace';

  const handleNavigate = (index: number) => {
    if (index === -1) {
      setCurrentPath('.');
      loadDirectory({ rootPath, path: '.' });
    } else {
      const path = segments.slice(0, index + 1).join('/');
      setCurrentPath(path);
      loadDirectory({ rootPath, path });
    }
  };

  return (
    <div className="flex items-center gap-1 px-4 py-1.5 border-b border-claude-border text-sm shrink-0 overflow-x-auto">
      <button
        onClick={() => handleNavigate(-1)}
        className="text-claude-textSecondary hover:text-claude-text whitespace-nowrap transition-colors"
      >
        {rootLabel}
      </button>
      {segments.map((segment: string, index: number) => (
        <React.Fragment key={index}>
          <span className="text-claude-textSecondary">/</span>
          <button
            onClick={() => handleNavigate(index)}
            className="text-claude-textSecondary hover:text-claude-text whitespace-nowrap transition-colors"
          >
            {segment}
          </button>
        </React.Fragment>
      ))}
    </div>
  );
};

export { BreadcrumbNav };
