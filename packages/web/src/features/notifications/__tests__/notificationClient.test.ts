/**
 * features/notifications/__tests__/notificationClient.test.ts —— 通知数据层单测（plan 127 / plan 130）
 *
 * 钉的是**最容易静默失联**的几处：
 * · 打到**哪条端点**、带什么查询参数（端点写错 ⇒ 服务端 404 ⇒ 界面永远空）；
 * · ⭐ **字段名以服务端为准**：`items`（不是 website 的 `list`）/ `total`（不是 `count`）
 *   —— 照抄 ddn-hub website 的前端会把「列表恒空 + 角标恒 0」两个 bug 一起搬过来；
 * · ⭐ **plan 130：请求必须带 `clientUid`**（端定向作用域）—— 少了它就会把
 *   官网向的通知全拉回来（用户 2026-11-18 批注的那个问题）；
 * · ⭐ **作用域回声 `scope`**：服务端是否真的收窄了（旧服务端没有 ⇒ 客户端要降级）；
 * · 传输**只走 `accountFetch`**（唯一出口）⇒ 断言调用点里没有裸 fetch。
 *
 * @module features/notifications/__tests__/notificationClient
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const accountFetch = vi.fn();

vi.mock('@/services/http/accountFetch', () => ({
  accountFetch: (...args: unknown[]) => accountFetch(...args),
}));

let authHeaders: Record<string, string> = { Authorization: 'Bearer user-jwt' };
// ⭐ plan 141 —— 401 降级入口的 mock（本测试只钉「抛错语义」，故做成空实现）。
const handleAuthFailureMock = vi.fn();
vi.mock('@/services/accountBridge', () => ({
  getDdnHubAuthHeaders: async () => authHeaders,
  accountBridgeService: { handleAuthFailure: () => handleAuthFailureMock() },
}));

vi.mock('@/services/ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://ddn.test',
  getDdnHubAdminBaseUrl: () => 'https://www.ddn.test',
}));

import {
  fetchUnreadCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  NotificationAuthRequiredError,
  resolveNotificationUrl,
} from '../notificationClient';

/** 本机客户端 UID。 */
const CLIENT_UID = '11111111-1111-4111-8111-111111111111';

/** 造一个成功信封。 */
const ok = (data: unknown) => ({
  ok: true,
  status: 200,
  body: JSON.stringify({ status: 0, msg: 'ok', data }),
  json: { status: 0, msg: 'ok', data },
});

describe('notificationClient —— ddn-hub 通知数据层', () => {
  beforeEach(() => {
    accountFetch.mockReset();
    handleAuthFailureMock.mockReset();
    authHeaders = { Authorization: 'Bearer user-jwt' };
  });

  describe('列表', () => {
    it('打到正确的端点，查询参数原样带上', async () => {
      accountFetch.mockResolvedValue(ok({ items: [], total: 0 }));

      await listNotifications({ page: 1, pageSize: 5, isRead: false });

      expect(accountFetch).toHaveBeenCalledTimes(1);
      expect(accountFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://ddn.test/api/v1/notice/notifications?page=1&pageSize=5&isRead=false',
          method: 'GET',
          headers: { Authorization: 'Bearer user-jwt' },
        }),
      );
    });

    it('⭐ 读服务端的 `items`（不是 website 的 `list`）', async () => {
      accountFetch.mockResolvedValue(
        ok({
          items: [{ id: 1, title: '你的 issue 被认领了', isRead: false }],
          total: 7,
        }),
      );

      const result = await listNotifications();

      expect(result.items).toHaveLength(1);
      expect(result.items[0].title).toBe('你的 issue 被认领了');
      expect(result.total).toBe(7);
    });

    it('服务端改用 `list` 时仍能读（回落，不至于整片空白）', async () => {
      accountFetch.mockResolvedValue(ok({ list: [{ id: 2, title: 'x', isRead: true }] }));

      const result = await listNotifications();

      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
    });

    it('服务端报错 ⇒ 抛人话（服务端 msg）', async () => {
      accountFetch.mockResolvedValue({
        ok: false,
        status: 500,
        body: '',
        json: { status: 1, msg: '数据库忙' },
      });

      await expect(listNotifications()).rejects.toThrow('数据库忙');
    });

    it('401 ⇒ 抛「需要登录 ddn-hub 账号」', async () => {
      accountFetch.mockResolvedValue({ ok: false, status: 401, body: '', json: null });

      await expect(listNotifications()).rejects.toBeInstanceOf(NotificationAuthRequiredError);
    });

    it('⭐ plan 141 —— 带凭证的 401 ⇒ 走唯一降级入口 handleAuthFailure', async () => {
      accountFetch.mockResolvedValue({ ok: false, status: 401, body: '', json: null });

      await expect(listNotifications()).rejects.toBeInstanceOf(NotificationAuthRequiredError);
      expect(handleAuthFailureMock).toHaveBeenCalledTimes(1);
    });

    it('没有凭证 ⇒ 直接抛「需要登录」，不发这一枪', async () => {
      authHeaders = {};

      await expect(listNotifications()).rejects.toBeInstanceOf(NotificationAuthRequiredError);
      expect(accountFetch).not.toHaveBeenCalled();
    });

    it('⭐ plan 141 —— 没凭证的 401 不算「失效」，不触发降级提示', async () => {
      authHeaders = {};

      await expect(listNotifications()).rejects.toBeInstanceOf(NotificationAuthRequiredError);
      expect(handleAuthFailureMock).not.toHaveBeenCalled();
    });

    it('⭐ 带 `clientUid` ⇒ URL 带 clientUid（服务端按端定向过滤）', async () => {
      accountFetch.mockResolvedValue(ok({ items: [], total: 0, scope: 'client' }));

      const result = await listNotifications({ clientUid: CLIENT_UID, pageSize: 10 });

      expect(accountFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: expect.stringContaining(`clientUid=${CLIENT_UID}`),
          method: 'GET',
        }),
      );
      expect(result.scoped).toBe(true);
    });

    it('⭐ 服务端回了 `scope: client` ⇒ scoped = true（角标可信任服务端的数）', async () => {
      accountFetch.mockResolvedValue(ok({ items: [], total: 0, scope: 'client' }));

      await expect(listNotifications({ clientUid: CLIENT_UID })).resolves.toMatchObject({
        scoped: true,
      });
    });

    it('⭐ 旧服务端（没有 `scope`）⇒ scoped = false（客户端要本地降级）', async () => {
      accountFetch.mockResolvedValue(ok({ items: [], total: 0 }));

      await expect(listNotifications({ clientUid: CLIENT_UID })).resolves.toMatchObject({
        scoped: false,
      });
    });

    it('⭐ 不带 clientUid ⇒ URL **不带**这个参数（website 行为不变）', async () => {
      accountFetch.mockResolvedValue(ok({ items: [], total: 0 }));

      await listNotifications();

      expect(accountFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: expect.not.stringContaining('clientUid'),
        }),
      );
    });
  });

  describe('未读数', () => {
    it('⭐ 读服务端的 `total`（website 读 `count` ⇒ 角标恒 0）', async () => {
      accountFetch.mockResolvedValue(ok({ total: 5, scope: 'client' }));

      await expect(fetchUnreadCount({ clientUid: CLIENT_UID })).resolves.toEqual({
        total: 5,
        scoped: true,
      });
      expect(accountFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `https://ddn.test/api/v1/notice/notifications/unread/count?clientUid=${CLIENT_UID}`,
          method: 'GET',
        }),
      );
    });

    it('回落 `count`（服务端换字段名时不至于角标归零）', async () => {
      accountFetch.mockResolvedValue(ok({ count: 3 }));

      await expect(fetchUnreadCount()).resolves.toMatchObject({ total: 3 });
    });

    it('未登录 ⇒ 0 且不发请求', async () => {
      authHeaders = {};

      await expect(fetchUnreadCount()).resolves.toMatchObject({ total: 0 });
      expect(accountFetch).not.toHaveBeenCalled();
    });

    it('读不到数字 ⇒ 0（不显示 NaN）', async () => {
      accountFetch.mockResolvedValue(ok({}));

      await expect(fetchUnreadCount()).resolves.toMatchObject({ total: 0 });
    });

    it('⭐ 旧服务端（没有 scope）⇒ scoped = false（客户端改用本地计数）', async () => {
      accountFetch.mockResolvedValue(ok({ total: 9 }));

      await expect(fetchUnreadCount({ clientUid: CLIENT_UID })).resolves.toEqual({
        total: 9,
        scoped: false,
      });
    });
  });

  describe('标记已读', () => {
    it('单条：PUT 到 `/:id/read`', async () => {
      accountFetch.mockResolvedValue(ok({}));

      await markNotificationRead(42);

      expect(accountFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://ddn.test/api/v1/notice/notifications/42/read',
          method: 'PUT',
        }),
      );
    });

    it('⭐ 全部：PUT 到 `/read-all` **且带 clientUid**（不替用户把官网通知标已读）', async () => {
      accountFetch.mockResolvedValue(ok({ affectedCount: 9 }));

      await expect(markAllNotificationsRead({ clientUid: CLIENT_UID })).resolves.toBe(9);
      expect(accountFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `https://ddn.test/api/v1/notice/notifications/read-all?clientUid=${CLIENT_UID}`,
          method: 'PUT',
        }),
      );
    });
  });

  describe('落点 URL', () => {
    it('有 `actionUrl`（相对路径）⇒ 拼 website 基址', () => {
      expect(resolveNotificationUrl({ actionUrl: '/posts/12' })).toBe(
        'https://www.ddn.test/posts/12',
      );
    });

    it('`actionUrl` 是绝对 URL ⇒ 原样用', () => {
      expect(resolveNotificationUrl({ actionUrl: 'https://example.com/x' })).toBe(
        'https://example.com/x',
      );
    });

    it('没有 `actionUrl` ⇒ 落到「我的通知」列表页', () => {
      expect(resolveNotificationUrl({ actionUrl: null })).toBe(
        'https://www.ddn.test/user/notifications',
      );
    });
  });
});
