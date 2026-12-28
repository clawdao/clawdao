/**
 * features/notifications/useNotificationCenter.ts —— 通知中心的取数与状态（plan 127 / plan 130）
 *
 * ── 为什么单独一个 hook ────────────────────────────────────────────────
 * 「铃铛按钮」只该负责渲染 + 事件委托（coding-standards §1.1）；
 * 取数 / 轮询 / 标记已读是**状态逻辑** ⇒ 住在这里 ⇒ 可单独测。
 *
 * ── ⭐ plan 130：桌面端只显示「定向到本客户端」的通知 ────────────────────
 * 用户 2026-11-18 截图批注：「这里显示的都是当前登录用户**官网**才应该处理的通知，不对」。
 *
 * ⇒ 本 hook 做三件事：
 *   1. **取本机客户端标识（CID）**（`services/clientIdentity.ts` ⇒ sidecar 的 `clientId`）
 *      —— 拿不到 CID ⇒ **不发任何请求**（fail-closed：宁可空着，也不显示官网通知）；
 *   2. 请求一律带 `clientUid` ⇒ **服务端按端定向过滤**（服务端契约 = ddn-hub plan 025 §1.2）
 *      ⚠️ **`clientUid` 是服务端的契约名**（query 参数名，ddn-hub 那边读的就是它）
 *      ⇒ **不改**；客户端内部一律叫 `clientId`（v1.0.37 / plan 161 §7.5）。
 *      ⇒ 角标与列表**天然同一口径**（客户端自己数就会出现「角标说 3、列表空」）；
 *   3. 本地**再兜底过滤一次**（`notificationTarget.isTargetedToClient`）
 *      —— 客户端与服务端**独立发版** ⇒ 旧服务端会忽略 `clientUid`；
 *      没有这层兜底，面板里又会变回「一堆官网通知」。
 *
 * ── 轮询节奏与 ddn-hub website 一致 ─────────────────────────────────────
 * website：`pollingInterval: 300000`（5 分钟）+ 页面聚焦 / 可见时补一次。
 * ⇒ 桌面端沿用同一节奏：**不轮询更快**（服务端压力）+ **不轮询更慢**
 * （通知的时效性本来就靠「打开面板时再拉一次」兜底）。
 *
 * ── 「已读」用乐观更新 ─────────────────────────────────────────────────
 * 点一下就等一个网络往返会让人以为没点上 ⇒ 先改本地态，失败再回滚。
 *
 * @module features/notifications/useNotificationCenter
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { getClientId } from '../../services/clientIdentity';
import {
  fetchUnreadCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type DdnHubNotification,
} from './notificationClient';
import { isTargetedToClient } from './notificationTarget';

/** 未读数轮询间隔（与 ddn-hub website 同节奏：5 分钟）。 */
export const NOTIFICATION_POLL_INTERVAL_MS = 5 * 60 * 1000;

/** 面板一次拉多少条。 */
export const NOTIFICATION_PAGE_SIZE = 10;

export interface UseNotificationCenterOptions {
  /** 未登录 ⇒ 整个 hook 静默（**不发任何请求**）。 */
  enabled: boolean;
}

export interface UseNotificationCenterResult {
  /** 未读数（服务端已收窄作用域时用服务端给的数；否则用已取到列表的本地计数）。 */
  unreadCount: number;
  /** 最近的通知列表（**已按端定向过滤**）。 */
  notifications: DdnHubNotification[];
  /** 列表正在拉取。 */
  isLoading: boolean;
  /** 人话错误（列表拉取失败时）。 */
  error: string | null;
  /** 只刷未读数（轮询 / 聚焦时用）。 */
  refreshCount: () => Promise<void>;
  /** 拉列表（打开面板时用）。 */
  refreshList: () => Promise<void>;
  /** 标记单条已读。 */
  markRead: (id: number) => Promise<void>;
  /** 全部标记已读。 */
  markAllRead: () => Promise<void>;
}

/**
 * 通知中心 hook。
 *
 * @param options `enabled` = 是否已登录 ddn-hub
 */
export function useNotificationCenter(
  options: UseNotificationCenterOptions,
): UseNotificationCenterResult {
  const { enabled } = options;
  /** 本机客户端标识 CID（拿不到 ⇒ 整个 hook 不发请求）。 */
  const [clientId, setClientId] = useState<string | null>(null);
  /** 服务端给的未读数（`null` = 还没拿到 / 不知道）。 */
  const [serverUnreadCount, setServerUnreadCount] = useState<number | null>(null);
  /** 服务端是否真的按客户端收窄了（`scope === 'client'`）。 */
  const [scoped, setScoped] = useState(false);
  const [notifications, setNotifications] = useState<DdnHubNotification[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 防止组件卸载后 setState（React 18 已不报警，但避免竞态写回）。 */
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // ── 取本机客户端标识（CID）────────────────────────────────────────────
  useEffect(() => {
    if (!enabled) {
      setClientId(null);
      return;
    }

    let cancelled = false;
    void (async () => {
      const clientIdValue = await getClientId();
      if (cancelled || !mountedRef.current) {
        return;
      }
      setClientId(clientIdValue);
      if (!clientIdValue) {
        // ⚠️ **如实说**：拿不到身份 ≠ 没有通知。
        //   这里宁可显示一句实话，也不要让面板空着却让用户以为「没有新通知」。
        setError('无法确认本机身份，未加载通知');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const refreshList = useCallback(async () => {
    if (!enabled || !clientId) {
      setNotifications([]);
      return;
    }
    setIsLoading(true);
    try {
      // ⭐ 请求带 `clientUid` ⇒ 服务端按端定向过滤（角标与列表同口径）；
      //   再本地兜底过滤一次（旧服务端会忽略 `clientUid`）。
      const result = await listNotifications({
        // ⚠️ `clientUid` 是**服务端的 query 参数名**（ddn-hub 契约）⇒ 不改；
        //   客户端这一侧的值是本机 CID。
        clientUid: clientId,
        pageSize: NOTIFICATION_PAGE_SIZE,
      });
      if (mountedRef.current) {
        setNotifications(result.items.filter((item) => isTargetedToClient(item, clientId)));
        setError(null);
      }
    } catch (e) {
      if (mountedRef.current) {
        setError(e instanceof Error ? e.message : '读取通知失败');
      }
    } finally {
      if (mountedRef.current) {
        setIsLoading(false);
      }
    }
  }, [enabled, clientId]);

  const refreshCount = useCallback(async () => {
    if (!enabled || !clientId) {
      setServerUnreadCount(null);
      setScoped(false);
      return;
    }
    try {
      const result = await fetchUnreadCount({ clientUid: clientId });
      if (mountedRef.current) {
        setServerUnreadCount(result.total);
        setScoped(result.scoped);
        if (!result.scoped) {
          // ⚠️ 旧服务端（忽略 `clientUid`）⇒ 它给的未读数是**用户级**的
          //   （会把官网通知算进来）⇒ 只能改用「已取到的列表」本地计数。
          //   （宁可少算，也绝不让角标显示官网通知的数量。）
          await refreshList();
        }
      }
    } catch (e) {
      // ⚠️ 未读数拉失败**不弹错误**：角标只是「锦上添花」，弹窗会打断用户。
      //    真正的凭证问题由账号菜单显示（那里才有「登录」入口）。
      console.warn('[notificationCenter] 刷新未读数失败:', e);
    }
  }, [enabled, clientId, refreshList]);

  const markRead = useCallback(async (id: number) => {
    // 乐观更新：先把这条标成已读，未读数减 1。
    setNotifications((list) =>
      list.map((item) => (item.id === id ? { ...item, isRead: true } : item)),
    );
    setServerUnreadCount((count) =>
      count === null ? null : Math.max(0, count - 1),
    );

    try {
      await markNotificationRead(id);
    } catch (e) {
      // 回滚：**服务端才是真相** ⇒ 重新拉一次未读数与列表，不自己猜原值
      // （猜原值需要把旧值从 state updater 里抠出来 ⇒ 那是**不纯的** updater）。
      setError(e instanceof Error ? e.message : '标记已读失败');
      void refreshCount();
      void refreshList();
    }
  }, [refreshCount, refreshList]);

  const markAllRead = useCallback(async () => {
    setNotifications((list) => list.map((item) => ({ ...item, isRead: true })));
    setServerUnreadCount(0);

    try {
      // ⭐ 必须带 `clientUid` ⇒ 只把**定向到本客户端**的通知标已读，
      //   绝不替用户把官网那边的事也标掉。
      await markAllNotificationsRead({ clientUid: clientId });
    } catch (e) {
      setError(e instanceof Error ? e.message : '全部标记已读失败');
      void refreshCount();
      void refreshList();
    }
  }, [clientId, refreshCount, refreshList]);

  // ── 轮询 + 聚焦补刷（仅在已登录 **且** 拿到客户端 UID 时）────────────────
  useEffect(() => {
    if (!enabled || !clientId) {
      setServerUnreadCount(null);
      setScoped(false);
      setNotifications([]);
      return;
    }

    void refreshCount();
    // ⚠️ **必须也刷一次列表**：面板可能在客户端 UID 解析完成**之前**就被打开
    //   （用户手快 / sidecar 启动慢）⇒ 那时的 `refreshList()` 会因「还没有 UID」而**不发请求**
    //   ⇒ 面板会一直空着，直到用户重新打开。
    //   ⇒ UID 一到位就补刷一次列表（顺带让「旧服务端」下的本地角标计数也是准的）。
    void refreshList();

    const timer = window.setInterval(() => {
      void refreshCount();
    }, NOTIFICATION_POLL_INTERVAL_MS);

    const onFocus = () => {
      void refreshCount();
    };
    const onVisibilityChange = () => {
      if (!document.hidden) {
        void refreshCount();
      }
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [enabled, clientId, refreshCount, refreshList]);

  // ── 角标口径 ───────────────────────────────────────────────────────────
  // 服务端已收窄作用域 ⇒ 用服务端的数（精确）；
  // 否则（旧服务端）⇒ 用**已取到的、已过滤过的**列表本地计数（宁可少算，
  // 也不能显示官网通知的数量）。
  const unreadCount = scoped
    ? (serverUnreadCount ?? 0)
    : notifications.filter((item) => !item.isRead).length;

  return {
    unreadCount,
    notifications,
    isLoading,
    error,
    refreshCount,
    refreshList,
    markRead,
    markAllRead,
  };
}
