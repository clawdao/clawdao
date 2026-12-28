/**
 * features/notifications/NotificationPanel.tsx —— 通知面板（plan 127）
 *
 * 结构对齐 ddn-hub website 的「通知中心」卡片
 * （`website/src/components/Header/NotificationPopover/index.tsx`）：
 * 头部（标题 + 未读数 + 全部已读）→ 列表 → 底部「查看全部通知」。
 * 空态文案沿用「暂无通知」。
 *
 * ⚠️ **只渲染，不判据**：未读数 / 已读态全部来自服务端（plan 127 §1.1 C3）。
 *
 * @module features/notifications/NotificationPanel
 */

import React from 'react';
import { BellIcon, InboxIcon } from '@heroicons/react/24/outline';
import { formatRelativeTime } from '../../utils/relativeTime';
import type { DdnHubNotification } from './notificationClient';

export interface NotificationPanelProps {
  /** 最近的通知（已读 + 未读）。 */
  notifications: DdnHubNotification[];
  /** 未读数（服务端给的结论）。 */
  unreadCount: number;
  /** 列表正在拉取。 */
  isLoading: boolean;
  /** 人话错误。 */
  error: string | null;
  /** 点某条通知（标记已读 + 跳转由调用方编排）。 */
  onMarkRead: (notification: DdnHubNotification) => void;
  /** 全部标记已读。 */
  onMarkAllRead: () => void;
  /** 「查看全部通知」。 */
  onViewAll: () => void;
}

/** 单条通知。 */
const NotificationRow: React.FC<{
  notification: DdnHubNotification;
  onClick: (notification: DdnHubNotification) => void;
}> = ({ notification, onClick }) => {
  const isUnread = !notification.isRead;

  return (
    <button
      type="button"
      onClick={() => onClick(notification)}
      data-testid="notification-row"
      className={
        'w-full text-left px-3 py-2.5 border-b border-claude-border/60 last:border-b-0 ' +
        'hover:bg-claude-surfaceInset transition-colors'
      }
    >
      <div className="flex items-start gap-2">
        {isUnread && (
          <span
            data-testid="notification-unread-dot"
            aria-label="未读"
            className="mt-1.5 w-1.5 h-1.5 rounded-full bg-claude-accent shrink-0"
          />
        )}
        <div className="min-w-0 flex-1">
          <div
            className={
              'text-xs truncate ' +
              (isUnread
                ? 'font-semibold text-claude-text'
                : 'font-normal text-claude-textSecondary')
            }
          >
            {notification.title}
          </div>
          {notification.content && (
            <div className="text-[11px] text-claude-textSecondary mt-0.5 line-clamp-2">
              {notification.content}
            </div>
          )}
          {/* ⚠️ 没有时间戳就**不显示**这一行 —— `formatRelativeTime` 的兜底文案
              是「未响应」（反馈语境），用在通知上是错的。 */}
          {notification.createdAt && (
            <div className="text-[10px] text-claude-textTertiary mt-1">
              {formatRelativeTime(notification.createdAt)}
            </div>
          )}
        </div>
      </div>
    </button>
  );
};

/** 通知面板。 */
export const NotificationPanel: React.FC<NotificationPanelProps> = ({
  notifications,
  unreadCount,
  isLoading,
  error,
  onMarkRead,
  onMarkAllRead,
  onViewAll,
}) => {
  const isEmpty = !isLoading && !error && notifications.length === 0;

  return (
    <div
      role="dialog"
      aria-label="通知中心"
      data-testid="notification-panel"
      className="absolute bottom-0 left-full ml-2 z-50 w-[340px] rounded-xl border border-claude-border bg-claude-surface shadow-xl overflow-hidden"
      // 面板内部的点击不该被「点空白关闭」的遮罩当成外部点击
      onClick={(e) => e.stopPropagation()}
    >
      {/* 头部 */}
      <div className="flex items-center gap-2 px-3 py-2.5 border-b border-claude-border">
        <BellIcon className="w-4 h-4 text-claude-textSecondary shrink-0" />
        <span className="text-xs font-semibold text-claude-text">通知中心</span>
        {unreadCount > 0 && (
          <span className="text-[11px] text-claude-textSecondary">{unreadCount} 条未读</span>
        )}
        {unreadCount > 0 && (
          <button
            type="button"
            onClick={onMarkAllRead}
            data-testid="notification-mark-all"
            className="ml-auto text-[11px] text-claude-accent hover:underline"
          >
            全部已读
          </button>
        )}
      </div>

      {/* 列表 */}
      <div className="max-h-[360px] overflow-auto">
        {error && (
          <div className="px-3 py-4 text-[11px] text-red-500" data-testid="notification-error">
            {error}
          </div>
        )}

        {!error && isLoading && notifications.length === 0 && (
          <div className="px-3 py-4 text-[11px] text-claude-textSecondary">加载中…</div>
        )}

        {isEmpty && (
          <div className="px-3 py-8 flex flex-col items-center gap-2">
            <InboxIcon className="w-8 h-8 text-claude-textTertiary" />
            <span className="text-[11px] text-claude-textSecondary">暂无通知</span>
          </div>
        )}

        {notifications.map((notification) => (
          <NotificationRow
            key={notification.id}
            notification={notification}
            onClick={onMarkRead}
          />
        ))}
      </div>

      {/* 底部 */}
      <div className="border-t border-claude-border">
        <button
          type="button"
          onClick={onViewAll}
          data-testid="notification-view-all"
          className="w-full py-2 text-[11.5px] text-claude-accent hover:bg-claude-surfaceInset transition-colors"
        >
          查看全部通知
        </button>
      </div>
    </div>
  );
};

export default NotificationPanel;
