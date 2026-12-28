/**
 * AppBrowserTabs — 多标签应用浏览器
 *
 * 支持：
 *   - 多标签页：每个应用独立标签，可并行工作
 *   - 关闭标签不停止应用，仅关闭页面
 *   - 地址栏显示当前 URL
 *   - 刷新操作
 */

import React, { useState, useCallback, useRef } from 'react';
import {
  XMarkIcon,
  ArrowPathIcon,
  GlobeAltIcon,
} from '@heroicons/react/24/solid';

export interface AppTab {
  id: string;
  url: string;
  name: string;
}

interface AppBrowserTabsProps {
  tabs: AppTab[];
  activeTabId: string | null;
  onSwitchTab: (id: string) => void;
  onCloseTab: (id: string) => void;
}

export const AppBrowserTabs: React.FC<AppBrowserTabsProps> = ({
  tabs,
  activeTabId,
  onSwitchTab,
  onCloseTab,
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const iframeRefs = useRef<Record<string, HTMLIFrameElement | null>>({});
  const activeTab = tabs.find((t) => t.id === activeTabId);

  const handleRefresh = useCallback(() => {
    const tab = tabs.find((t) => t.id === activeTabId);
    if (tab && iframeRefs.current[tab.id]) {
      setLoading(true);
      setError(null);
      iframeRefs.current[tab.id]!.src = tab.url;
    }
  }, [tabs, activeTabId]);

  const handleIframeLoad = useCallback(() => {
    setLoading(false);
  }, []);

  const handleIframeError = useCallback(() => {
    setLoading(false);
    setError('页面加载失败，请确认应用是否正在运行');
  }, []);

  return (
    <div className="h-full flex flex-col bg-white dark:bg-claude-surface">
      {/* 标签栏 */}
      <div className="flex items-stretch border-b border-claude-border bg-claude-bg/90 dark:bg-claude-surfaceInset/90 shrink-0 overflow-x-auto">
        <div className="flex items-stretch gap-0 flex-1 min-w-0">
          {tabs.map((tab) => (
            <div
              key={tab.id}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer border-r border-claude-borderLight shrink-0 min-w-0 max-w-[180px] transition-colors whitespace-nowrap ${
                tab.id === activeTabId
                  ? 'bg-white dark:bg-claude-surface text-claude-text shadow-sm'
                  : 'text-claude-textSecondary hover:bg-claude-surfaceInset/50'
              }`}
              onClick={() => onSwitchTab(tab.id)}
            >
              <GlobeAltIcon className="w-3 h-3 shrink-0" />
              <span className="truncate">{tab.name}</span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }}
                className="p-0.5 rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text ml-auto shrink-0"
                title="关闭标签"
              >
                <XMarkIcon className="w-3 h-3" />
              </button>
            </div>
          ))}
          {tabs.length === 0 && (
            <div className="flex items-center px-4 py-1.5 text-xs text-claude-textSecondary">
              <span>暂无打开的应用</span>
            </div>
          )}
        </div>
      </div>

      {/* 地址栏 — 仅当前标签页显示 */}
      {activeTab && (
        <div className="flex items-center gap-2 px-4 py-1.5 border-b border-claude-border bg-claude-bg/50 dark:bg-claude-surfaceInset/30 shrink-0">
          <div className="w-5 h-5 rounded bg-claude-accent/10 flex items-center justify-center text-claude-accent shrink-0">
            <GlobeAltIcon className="w-3 h-3" />
          </div>
          <span className="text-xs font-semibold text-claude-text truncate max-w-[120px]">
            {activeTab.name}
          </span>
          <div className="flex-1 px-3 py-1 rounded-lg bg-white dark:bg-claude-surface border border-claude-border text-xs font-mono text-claude-textSecondary truncate">
            {error ? (
              <span className="text-red-500">{error}</span>
            ) : (
              activeTab.url
            )}
          </div>
          <button
            onClick={handleRefresh}
            disabled={loading}
            className="p-1 rounded-lg text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors disabled:opacity-40"
            title="刷新"
          >
            <ArrowPathIcon className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      )}

      {/* 标签内容区 */}
      <div className="flex-1 relative overflow-hidden">
        {tabs.length === 0 ? (
          <div className="h-full flex items-center justify-center text-claude-textSecondary">
            <div className="text-center">
              <GlobeAltIcon className="w-12 h-12 mx-auto mb-3 opacity-30" />
              <p className="text-sm">暂无打开的应用</p>
              <p className="text-xs mt-1.5">在「我的应用」中点击「主页」打开应用</p>
            </div>
          </div>
        ) : (
          tabs.map((tab) => (
            <iframe
              key={tab.id}
              ref={(el) => { iframeRefs.current[tab.id] = el; }}
              // 仅活跃标签加载 src，其他保持不加载以节省资源
              src={tab.id === activeTabId ? tab.url : undefined}
              className={`absolute inset-0 w-full h-full border-0 transition-opacity ${
                tab.id === activeTabId ? 'z-10 opacity-100' : 'z-0 opacity-0 pointer-events-none'
              }`}
              onLoad={handleIframeLoad}
              onError={handleIframeError}
              title={tab.name}
              // ponytail: plan 055 §5.3 — drop allow-same-origin so the
              // iframe runs cross-origin and cannot read parent storage.
              // Apps that need DOM access do so via the postMessage
              // bridge (see iframe-custom-protocol-blocked memory).
              sandbox="allow-scripts allow-forms allow-popups allow-downloads"
            />
          ))
        )}
      </div>
    </div>
  );
};
