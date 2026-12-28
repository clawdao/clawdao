import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRightIcon } from '@heroicons/react/24/outline';
import { useFileActions, useFileScopeState } from './index';
import { isAbsolutePath } from '../../services/fs/pathUtils';

/**
 * Obsidian-style "Go to path": a quick input for jumping to a folder by
 * relative (`docs/plans`), parent (`..`) or absolute (`/Users/.../foo`)
 * path. Absolute paths outside the workspace root are rejected.
 */
const GoToInput: React.FC = () => {
  const { setCurrentPath, loadDirectory } = useFileActions();
  const { rootPath, currentPath } = useFileScopeState();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setValue('');
      setError(null);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const handleSubmit = useCallback(async () => {
    const raw = value.trim();
    if (!raw) {
      setOpen(false);
      return;
    }

    try {
      let nextPath = raw;
      if (raw === '~') {
        nextPath = '.';
      } else if (raw.startsWith('~/')) {
        const { homeDir } = await import('@tauri-apps/api/path');
        const home = await homeDir();
        nextPath = home + raw.slice(1);
      }
      if (isAbsolutePath(nextPath)) {
        // Absolute path — must stay inside the workspace root.
        // ⭐ v1.0.39：Windows 的 `C:\...` 也算绝对路径；比较前两边都归一成 `/`
        //   （`~/` 展开出来的 home 在 Windows 上是反斜杠形态）。
        const toPosix = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '');
        const rootNorm = toPosix(rootPath);
        const absNorm = toPosix(nextPath);
        if (absNorm === rootNorm) {
          nextPath = '.';
        } else if (absNorm.startsWith(rootNorm + '/')) {
          nextPath = absNorm.slice(rootNorm.length + 1);
        } else {
          setError(`路径必须在工作目录内：${rootPath}`);
          return;
        }
      }

      setCurrentPath(nextPath);
      loadDirectory({ rootPath, path: nextPath });
      setOpen(false);
    } catch (err) {
      setError(String(err));
    }
  }, [setCurrentPath, loadDirectory, rootPath, value]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') void handleSubmit();
    if (e.key === 'Escape') setOpen(false);
  };

  return (
    <div className="relative flex items-center">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1 px-2 py-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text transition-colors text-xs"
        title="前往路径（支持相对 / 绝对路径、.. 和 ~）"
      >
        {/* ⭐ 2026-12-06 批注：icon 改成斜向右上方的箭头。 */}
        <ArrowUpRightIcon className="w-3.5 h-3.5" data-icon="goto-arrow-up-right" />
        前往
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 z-40 w-72 bg-claude-surface border border-claude-border rounded-lg shadow-xl p-2">
          <div className="text-[10px] text-claude-textSecondary mb-1 truncate" title={`当前: ${currentPath}`}>
            当前：{currentPath === '.' ? rootPath : `${rootPath}/${currentPath}`}
          </div>
          <input
            ref={inputRef}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
            onKeyDown={handleKeyDown}
            placeholder="例如 docs/plans、..、/Users/you/ClawDao/foo"
            className="w-full px-2 py-1 text-sm bg-claude-surfaceInset border border-claude-border rounded focus:outline-none focus:border-claude-accent text-claude-text placeholder-claude-textSecondary"
          />
          {error && <div className="mt-1 text-xs text-red-500">{error}</div>}
          <div className="flex items-center justify-between mt-1.5">
            <span className="text-[10px] text-claude-textSecondary">Enter 跳转 · Esc 关闭</span>
            <button
              onClick={() => void handleSubmit()}
              className="px-2 py-0.5 text-xs rounded bg-claude-accent text-white hover:opacity-90 transition-opacity"
            >
              跳转
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export { GoToInput };
