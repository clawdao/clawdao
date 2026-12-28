/**
 * components/common/DirectoryPickerHost.tsx — 浏览器形态的**目录浏览器**。
 *
 * ⭐ 为什么需要它（v1.0.33 fix-15）：
 *
 *   浏览器形态没有 Tauri 的原生文件夹选择器（`@tauri-apps/plugin-dialog`
 *   是原生插件，浏览器里调用会抛 `TypeError`）。但**这不等于**浏览器
 *   形态就选不了文件夹 —— gateway / sidecar 就跑在**同一台机器**上，
 *   而 `list_directory` 是 gateway 托管命令、无 root 时**接受绝对路径**
 *   ⇒ 浏览器形态可以像资源管理器那样逐级浏览本机目录，并拿到**绝对路径**。
 *
 *   实测（2026-10-22）：`POST /api/tauri/list_directory {path:'C:\\Users\\devuser'}`
 *   → 200，返回 48 个子目录（绝对路径）。
 *
 *   所以本组件是 web 形态的「选文件夹」实现：路径框（可手输绝对路径）
 *   + 上级导航 + 子目录列表 + 「选择此文件夹」。
 *
 * ## 与服务层的关系
 *
 *   `services/fs/directoryPicker.ts` 的 `pickDirectory()` 是**单一出口**；
 *   它通过 `app:pickDirectory` 事件把请求交给本组件，本组件用
 *   `resolveDirectoryPicker(requestId, path)` 回话（null = 取消）。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpIcon,
  FolderIcon,
  FolderOpenIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';

import {
  DIRECTORY_PICKER_REQUEST_EVENT,
  getUserHomeDirectory,
  isAbsolutePath,
  listSubDirectories,
  parentDirectoryPath,
  registerDirectoryPickerHost,
  resolveDirectoryPicker,
  type DirectoryPickerRequestDetail,
  type FsDirectoryEntry,
} from '../../services/fs/directoryPicker';
import { showAppToast } from '../../services/toast';

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return String(err);
}

export default function DirectoryPickerHost(): React.ReactElement | null {
  const [request, setRequest] = useState<DirectoryPickerRequestDetail | null>(null);
  const [currentPath, setCurrentPath] = useState('');
  const [pathInput, setPathInput] = useState('');
  const [entries, setEntries] = useState<FsDirectoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 宿主在挂载期间登记 ⇒ 服务层才知道「有人能回话」。
  useEffect(() => registerDirectoryPickerHost(), []);

  // 卸载时把还在等待的请求回成「取消」⇒ 绝不留下永不 resolve 的 promise。
  const pendingIdRef = useRef<string | null>(null);
  useEffect(() => {
    return () => {
      if (pendingIdRef.current) {
        resolveDirectoryPicker(pendingIdRef.current, null);
        pendingIdRef.current = null;
      }
    };
  }, []);

  const load = useCallback((path: string) => {
    setLoading(true);
    setError(null);
    listSubDirectories(path)
      .then((list) => {
        setEntries(list);
      })
      .catch((err) => {
        console.warn('[DirectoryPickerHost] list failed:', err);
        setEntries([]);
        setError(`无法读取该目录：${errorText(err)}`);
      })
      .finally(() => setLoading(false));
  }, []);

  const resolveInitialPath = useCallback(async (startPath?: string): Promise<string> => {
    if (startPath && isAbsolutePath(startPath)) return startPath;
    try {
      return await getUserHomeDirectory();
    } catch (err) {
      console.warn('[DirectoryPickerHost] home directory failed:', err);
      showAppToast(`无法确定起始目录：${errorText(err)}`, 'error');
      // 回退到文件系统根（Windows 上是当前盘根，POSIX 上是 `/`）。
      return '/';
    }
  }, []);

  useEffect(() => {
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<DirectoryPickerRequestDetail>).detail;
      if (!detail || typeof detail.requestId !== 'string') {
        console.warn('[DirectoryPickerHost] ignored malformed pick request');
        return;
      }
      pendingIdRef.current = detail.requestId;
      setRequest(detail);
      setEntries([]);
      setError(null);
      void resolveInitialPath(detail.startPath).then((initial) => {
        setCurrentPath(initial);
        setPathInput(initial);
      });
    };
    window.addEventListener(DIRECTORY_PICKER_REQUEST_EVENT, onRequest);
    return () => window.removeEventListener(DIRECTORY_PICKER_REQUEST_EVENT, onRequest);
  }, [resolveInitialPath]);

  // 目录变化 ⇒ 重新列目录。
  useEffect(() => {
    if (!request || !currentPath) return;
    load(currentPath);
  }, [request, currentPath, load]);

  const finish = useCallback((selected: string | null) => {
    if (pendingIdRef.current) {
      resolveDirectoryPicker(pendingIdRef.current, selected);
      pendingIdRef.current = null;
    }
    setRequest(null);
    setEntries([]);
    setError(null);
    setCurrentPath('');
    setPathInput('');
  }, []);

  const enter = useCallback((path: string) => {
    setCurrentPath(path);
    setPathInput(path);
  }, []);

  const handleSubmitPath = useCallback(() => {
    const value = pathInput.trim();
    if (!value) return;
    if (!isAbsolutePath(value)) {
      setError('请输入绝对路径（例如 C:\\Users\\你 或 /home/你）');
      return;
    }
    enter(value);
  }, [enter, pathInput]);

  if (!request) return null;

  const parent = parentDirectoryPath(currentPath);

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/40"
      onMouseDown={() => finish(null)}
      data-testid="directory-picker-overlay"
    >
      <div
        className="w-[640px] max-w-[92vw] bg-claude-surface border border-claude-border rounded-lg shadow-xl p-4 flex flex-col max-h-[80vh]"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        data-testid="directory-picker-dialog"
      >
        <div className="flex items-center justify-between mb-3">
          <div className="text-sm font-medium flex items-center gap-2">
            <FolderOpenIcon className="w-4 h-4" />
            {request.title}
          </div>
          <button
            onClick={() => finish(null)}
            className="w-7 h-7 rounded-lg hover:bg-claude-surfaceInset flex items-center justify-center text-claude-textSecondary"
            aria-label="关闭"
            data-testid="directory-picker-close"
          >
            <XMarkIcon className="w-4 h-4" />
          </button>
        </div>

        {/* 路径栏：可手输绝对路径 + 上级导航 */}
        <div className="flex items-center gap-2 mb-3">
          <button
            onClick={() => parent && enter(parent)}
            disabled={!parent}
            className="px-2 py-1.5 text-xs rounded border border-claude-border hover:bg-claude-surfaceInset disabled:opacity-40 flex items-center gap-1"
            title="上一级"
            data-testid="directory-picker-up"
          >
            <ArrowUpIcon className="w-3.5 h-3.5" />
            上级
          </button>
          <input
            type="text"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSubmitPath();
            }}
            placeholder="输入绝对路径后回车"
            className="flex-1 bg-claude-surfaceInset border border-claude-border rounded-lg px-2.5 py-1.5 text-xs font-mono text-claude-text focus:outline-none focus:ring-1 focus:ring-claude-accent"
            data-testid="directory-picker-path-input"
          />
        </div>

        {error && (
          <div className="text-xs text-red-500 mb-2" data-testid="directory-picker-error">
            {error}
          </div>
        )}

        <div className="flex-1 overflow-y-auto border border-claude-border rounded-lg min-h-[220px]">
          {loading ? (
            <div className="p-4 text-xs text-claude-textTertiary">正在读取目录…</div>
          ) : entries.length === 0 ? (
            <div className="p-4 text-xs text-claude-textTertiary">该目录下没有子目录</div>
          ) : (
            entries.map((entry) => (
              <button
                key={entry.name}
                onClick={() => enter(`${currentPath.replace(/[\\/]+$/, '')}${currentPath.includes('\\') ? '\\' : '/'}${entry.name}`)}
                className="w-full text-left px-3 py-2 text-xs hover:bg-claude-surfaceInset flex items-center gap-2 border-b border-claude-borderLight last:border-b-0"
                data-testid="directory-picker-entry"
              >
                <FolderIcon className="w-4 h-4 text-claude-textTertiary shrink-0" />
                <span className="truncate text-claude-text">{entry.name}</span>
              </button>
            ))
          )}
        </div>

        <div className="flex justify-end gap-2 mt-3">
          <button
            onClick={() => finish(null)}
            className="px-3 py-1.5 text-xs rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
            data-testid="directory-picker-cancel"
          >
            取消
          </button>
          <button
            onClick={() => finish(currentPath)}
            disabled={!currentPath}
            className="px-3 py-1.5 text-xs rounded bg-claude-accent text-white disabled:opacity-40"
            data-testid="directory-picker-confirm"
          >
            选择此文件夹
          </button>
        </div>
      </div>
    </div>
  );
}
