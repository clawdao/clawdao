/**
 * PreviewTabs —— 右侧文件预览区的**多文件标签栏**（v1.0.33 / fix-51）。
 *
 * ## 用户反馈（2026-10-31 截图）
 *
 * 「在右侧栏的文件预览管理器里，一次性只能查看一个文件，期望添加 Tab 页功能，
 *   每点击一个文件都能新建 Tab 页面，方便用户在多个文件之间切换。」
 *
 * 之前 `FileScopeState` 只有单个 `previewFile`：点第二个文件就把第一个顶掉，
 * 没有地方能「切回去」。现在文件列表只负责 `setPreviewFile`，标签由
 * PreviewPanel 顶部的本组件渲染。
 *
 * ## 交互契约
 *
 *   - 单击标签 ⇒ 切到该文件（**标签顺序不变**，不会在眼皮底下重排）；
 *   - 点 × / 中键 ⇒ 关掉该标签（关的是当前标签时由 reducer 激活相邻标签）；
 *   - 右键 ⇒ 关闭 / 关闭其他 / 关闭全部；
 *   - 标签多到溢出 ⇒ 横向滚动（滚轮直接换算成横向滚动，不必按 Shift）；
 *   - 当前标签变化 ⇒ `scrollIntoView` 保证它在可视区内。
 *
 * ## 为什么是「受控组件」
 *
 * 状态全在 `file.slice`（按 scope 隔离：空间 / 当前应用各有一套标签）。
 * 这里只接 props 回调 ⇒ 单测可以直接渲染它，不用挂 Provider；也避免
 * 组件内部再存一份「当前标签」和 redux 打架。
 */
import React, { useEffect, useRef, useState } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import type { PreviewTab } from '../../store/slices/file.slice';

/** 标签页左侧的类型图标。取值与文件列表的图标语义一致（纯展示，不参与逻辑）。 */
function tabIcon(extension: string | null): string {
  const ext = extension?.toLowerCase() || '';
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'bmp'].includes(ext)) return '🖼️';
  if (['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes(ext)) return '🎵';
  if (['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'].includes(ext)) return '🎬';
  if (['html', 'htm'].includes(ext)) return '🌐';
  if (['json', 'yaml', 'yml', 'xml', 'csv'].includes(ext)) return '📊';
  if (['md', 'markdown', 'mdx'].includes(ext)) return '📄';
  if (
    ['ts', 'tsx', 'js', 'jsx', 'py', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'rb', 'php', 'sh', 'css', 'scss', 'less', 'sql'].includes(ext)
  ) {
    return '📝';
  }
  return '📄';
}

export interface PreviewTabsProps {
  tabs: PreviewTab[];
  activePath: string;
  onActivate: (path: string) => void;
  onClose: (path: string) => void;
  onCloseOthers: (path: string) => void;
  onCloseAll: () => void;
}

interface TabMenuState {
  x: number;
  y: number;
  path: string;
}

export const PreviewTabs: React.FC<PreviewTabsProps> = ({
  tabs,
  activePath,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseAll,
}) => {
  const [menu, setMenu] = useState<TabMenuState | null>(null);
  const activeRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // 当前标签可能在溢出区外 ⇒ 切过去时把它滚进可视区。
  // ⚠️ jsdom（单测）没有实现 scrollIntoView ⇒ 必须可选调用，否则一渲染就炸。
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activePath]);

  useEffect(() => {
    if (!menu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  // 右键菜单定位：别让它超出窗口右边（窄 dock 里右键最后一个标签很常见）。
  const menuStyle: React.CSSProperties = menu
    ? {
        left: Math.max(4, Math.min(menu.x, (typeof window !== 'undefined' ? window.innerWidth : 1024) - 168)),
        top: menu.y,
      }
    : {};

  const runMenu = (fn: () => void) => {
    setMenu(null);
    fn();
  };

  return (
    <>
      <div
        role="tablist"
        aria-label="已打开的文件"
        data-testid="preview-tabs"
        className="flex items-stretch shrink-0 border-b border-claude-border bg-claude-surfaceInset/30 overflow-x-auto overflow-y-hidden"
        // 横向滚动条在 macOS 上默认隐藏；滚轮直接横滚，比 Shift+滚轮顺手。
        onWheel={(e) => {
          if (e.deltaY === 0) return;
          e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {tabs.map((tab) => {
          const active = tab.path === activePath;
          return (
            <div
              key={tab.path}
              ref={active ? activeRef : undefined}
              data-testid="preview-tab"
              data-active={active ? 'true' : 'false'}
              data-path={tab.path}
              className={`group relative flex items-center shrink-0 max-w-[220px] border-r border-claude-border ${
                active ? 'bg-claude-bg' : 'hover:bg-claude-surfaceInset'
              }`}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY, path: tab.path });
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                data-testid="preview-tab-activate"
                title={tab.path}
                onClick={() => onActivate(tab.path)}
                // 中键 = 关闭（浏览器/编辑器的通用手势）
                onAuxClick={(e) => {
                  if (e.button !== 1) return;
                  e.preventDefault();
                  onClose(tab.path);
                }}
                className={`flex items-center gap-1.5 min-w-0 pl-2.5 pr-1 py-1.5 text-xs transition-colors ${
                  active ? 'text-claude-text' : 'text-claude-textSecondary hover:text-claude-text'
                }`}
              >
                <span aria-hidden className="text-[11px] leading-none">
                  {tabIcon(tab.extension)}
                </span>
                <span className="truncate">{tab.name}</span>
              </button>
              <button
                type="button"
                aria-label={`关闭 ${tab.name}`}
                title="关闭标签页"
                data-testid="preview-tab-close"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(tab.path);
                }}
                className={`mr-1 p-0.5 rounded transition-opacity hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text ${
                  active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                }`}
              >
                <XMarkIcon className="w-3 h-3" />
              </button>
              {active && (
                <span
                  aria-hidden
                  className="absolute left-0 right-0 -bottom-px h-0.5 bg-claude-accent"
                />
              )}
            </div>
          );
        })}
      </div>

      {menu && (
        <div
          ref={menuRef}
          role="menu"
          data-testid="preview-tab-menu"
          className="fixed z-50 w-40 bg-claude-surface border border-claude-border rounded-lg shadow-xl py-1 text-sm"
          style={menuStyle}
        >
          <button
            type="button"
            role="menuitem"
            className="w-full px-3 py-1.5 text-left text-sm text-claude-text hover:bg-claude-surfaceInset transition-colors"
            onClick={() => runMenu(() => onClose(menu.path))}
          >
            关闭
          </button>
          <button
            type="button"
            role="menuitem"
            className="w-full px-3 py-1.5 text-left text-sm text-claude-text hover:bg-claude-surfaceInset transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            disabled={tabs.length <= 1}
            onClick={() => runMenu(() => onCloseOthers(menu.path))}
          >
            关闭其他
          </button>
          <button
            type="button"
            role="menuitem"
            className="w-full px-3 py-1.5 text-left text-sm text-claude-text hover:bg-claude-surfaceInset transition-colors"
            onClick={() => runMenu(onCloseAll)}
          >
            关闭全部
          </button>
        </div>
      )}
    </>
  );
};

export default PreviewTabs;
