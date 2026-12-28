/**
 * features/notifications/NotificationBell.tsx —— 左下角通知铃铛（plan 127）
 *
 * ── 落点 ────────────────────────────────────────────────────────────────
 * 左侧轨道**底部**、账号按钮之上（用户 2026-11-17 图2 手绘标注的位置）。
 * 面板向**右**展开（轨道贴屏幕左边，往左开会被裁掉）。
 *
 * ── 三条行为口径 ────────────────────────────────────────────────────────
 * 1. **未登录不显示**（与 ddn-hub website 一致：`if (!isLoggedIn) return null`）
 *    ⇒ 不给用户一个「点了没反应」的按钮；登录入口在轨道底部的账号按钮。
 * 2. **外链由上层注入**（`onOpenLink`）⇒ 组件不碰 tauri plugin
 *    ⇒ 既复用 App.tsx 已有的 `openExternal`，也便于测试。
 * 3. **只渲染 + 事件委托**（coding-standards §1.1）：取数与状态在
 *    `useNotificationCenter`，落点解析在 `notificationClient`。
 *
 * @module features/notifications/NotificationBell
 */

import React, { useCallback, useEffect, useState } from 'react';
import { BellIcon } from '@heroicons/react/24/outline';
import { useDdnHubAccountSession } from '../../hooks/useDdnHubAccountSession';
import { resolveNotificationUrl, type DdnHubNotification } from './notificationClient';
import { NotificationPanel } from './NotificationPanel';
import { useNotificationCenter } from './useNotificationCenter';

export interface NotificationBellProps {
  /** 打开外部链接（由 App 注入 = 已有的 `openExternal`）。 */
  onOpenLink: (url: string) => void | Promise<void>;
}

export const NotificationBell: React.FC<NotificationBellProps> = ({ onOpenLink }) => {
  const { loggedIn, loading } = useDdnHubAccountSession();
  const center = useNotificationCenter({ enabled: loggedIn });
  const [isOpen, setIsOpen] = useState(false);

  // Esc 关闭
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  const handleToggle = useCallback(() => {
    setIsOpen((open) => {
      const next = !open;
      if (next) {
        // 打开即拉列表（面板里的内容不能是上一次的旧数据）。
        void center.refreshList();
      }
      return next;
    });
  }, [center]);

  const handleNotificationClick = useCallback(
    (notification: DdnHubNotification) => {
      void center.markRead(notification.id);
      void onOpenLink(resolveNotificationUrl(notification));
      setIsOpen(false);
    },
    [center, onOpenLink],
  );

  const handleViewAll = useCallback(() => {
    void onOpenLink(resolveNotificationUrl({ actionUrl: null }));
    setIsOpen(false);
  }, [onOpenLink]);

  // 未登录 / 还没读到登录态 ⇒ 不渲染（口径 1）。
  if (loading || !loggedIn) {
    return null;
  }

  const unreadCount = center.unreadCount;

  return (
    <div className="relative w-10 h-10">
      <button
        type="button"
        onClick={handleToggle}
        data-testid="notification-bell"
        aria-label="通知"
        title="通知"
        className={
          'w-10 h-10 rounded-lg flex items-center justify-center transition-colors ' +
          (isOpen
            ? 'bg-claude-accent/10 text-claude-accent'
            : 'hover:bg-claude-surfaceInset text-claude-textSecondary')
        }
      >
        <BellIcon className="w-5 h-5" />
        {unreadCount > 0 && (
          <span
            data-testid="notification-badge"
            className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center shadow-lg ring-2 ring-claude-surface"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <>
          {/* 点空白关闭 */}
          <div
            className="fixed inset-0 z-40"
            onClick={() => setIsOpen(false)}
            data-testid="notification-overlay"
          />
          <NotificationPanel
            notifications={center.notifications}
            unreadCount={unreadCount}
            isLoading={center.isLoading}
            error={center.error}
            onMarkRead={handleNotificationClick}
            onMarkAllRead={() => void center.markAllRead()}
            onViewAll={handleViewAll}
          />
        </>
      )}
    </div>
  );
};

export default NotificationBell;
