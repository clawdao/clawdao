/**
 * features/notifications/__tests__/notificationBell.test.tsx —— 铃铛交互测试（plan 127 / plan 130）
 *
 * 钉的是**用户能看见的行为**：
 * · 未登录不显示铃铛（不给一个点了没反应的按钮）；
 * · 未读角标来自服务端给的数；
 * · 打开面板能看到通知；空时如实显示「暂无通知」；
 * · 点通知 ⇒ 标记已读 + 用系统浏览器打开 website 落点；
 * · 「查看全部通知」⇒ 打开「我的通知」页；
 * · ⭐ **plan 130**：请求带 `clientUid`；**网站向通知一律不显示**
 *   （用户 2026-11-18 批注：「这里显示的都是官网才应该处理的通知，不对」）。
 *
 * @module features/notifications/__tests__/notificationBell
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

const accountFetch = vi.fn();

vi.mock('@/services/http/accountFetch', () => ({
  accountFetch: (...args: unknown[]) => accountFetch(...args),
}));

let session: Record<string, unknown> | null = null;
vi.mock('@/services/accountBridge', () => ({
  getDdnHubAuthHeaders: async () => ({ Authorization: 'Bearer user-jwt' }),
  accountBridgeService: { getSession: async () => session },
  ACCOUNT_SESSION_CHANGED_EVENT: 'clawdao:account-session-changed',
}));

vi.mock('@/services/accountWebLogin', () => ({
  beginWebLogin: async () => undefined,
}));

vi.mock('@/services/ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://ddn.test',
  getDdnHubAdminBaseUrl: () => 'https://www.ddn.test',
}));

/** 本机客户端标识 CID（拿不到 ⇒ hook 不发任何请求）。 */
let clientId: string | null = '11111111-1111-4111-8111-111111111111';
vi.mock('@/services/clientIdentity', () => ({
  getClientId: async () => clientId,
}));

import { NotificationBell } from '../NotificationBell';

const CLIENT_UID = '11111111-1111-4111-8111-111111111111';

/** 面向本客户端的定向（服务端契约：channels 含 client + 名单含本机 UID）。 */
const CLIENT_TARGET = { channels: ['client'], clientUids: [CLIENT_UID] };

const NOTIFICATIONS = [
  {
    id: 1,
    title: '你的 issue 被认领了',
    content: 'CL-1234 已被 clawdao-livewall-agent 认领',
    isRead: false,
    actionUrl: '/posts/12',
    target: CLIENT_TARGET,
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  },
  {
    id: 2,
    title: '额度提醒',
    content: '剩余算力不足',
    isRead: true,
    actionUrl: null,
    target: CLIENT_TARGET,
    createdAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
  },
];

/** 按 URL 路由的假服务端。 */
function routeFetch(
  options: { unread?: number; items?: unknown[]; scoped?: boolean } = {},
) {
  const unread = options.unread ?? 3;
  const items = options.items ?? NOTIFICATIONS;
  // ⚠️ 默认 `scoped: true`（新版服务端已按 clientUid 收窄）；旧服务端没有 `scope` 字段。
  const scoped = options.scoped ?? true;
  const scope = scoped ? { scope: 'client' } : {};

  return async ({ url, method }: { url: string; method: string }) => {
    const data = url.includes('/unread/count')
      ? { total: unread, ...scope }
      : url.includes('/read-all')
        ? { affectedCount: items.length }
        : url.endsWith('/read')
          ? {}
          : { items, total: items.length, ...scope };

    return {
      ok: true,
      status: 200,
      body: JSON.stringify({ status: 0, msg: 'ok', data }),
      json: { status: 0, msg: 'ok', data },
      method,
    };
  };
}

const LOGGED_IN_SESSION = {
  status: 'connected',
  displayName: 'Tester',
  email: 't@example.com',
  daoName: 'Default',
  daoId: 'dao-1',
  roleLabel: 'DAO 创建者',
  connectedAt: '2026-11-17T00:00:00.000Z',
  source: 'credentials',
  baseUrl: 'https://ddn.test',
  // ⭐ plan 141 —— 通知走账号接口，桌面端现持 lims_ 客户端凭证；
  //   显式标 credentialKind，避免被本地 exp 判定误当成「未登录」。
  //   （旧夹具 'user-jwt' 不是三段 JWT，plan 141 后本地判「不可用」。）
  credentialKind: 'api-token',
  authToken: 'lims_user-token',
};

describe('NotificationBell —— ddn-hub 通知铃铛', () => {
  const onOpenLink = vi.fn();

  beforeEach(() => {
    accountFetch.mockReset();
    onOpenLink.mockReset();
    session = { ...LOGGED_IN_SESSION };
    clientId = CLIENT_UID;
    accountFetch.mockImplementation(routeFetch());
  });

  it('未登录 ⇒ 不渲染铃铛（不给点了没反应的按钮）', async () => {
    session = null;

    render(<NotificationBell onOpenLink={onOpenLink} />);

    await waitFor(() => expect(accountFetch).not.toHaveBeenCalled());
    expect(screen.queryByTestId('notification-bell')).toBeNull();
  });

  it('已登录 ⇒ 渲染铃铛 + 服务端给的未读角标', async () => {
    render(<NotificationBell onOpenLink={onOpenLink} />);

    const bell = await screen.findByTestId('notification-bell');
    expect(bell).toBeInTheDocument();

    await waitFor(() => expect(screen.getByTestId('notification-badge')).toHaveTextContent('3'));
  });

  it('⭐ 范围：请求带 `clientUid`（服务端按端定向过滤 ⇒ 官网通知不会回来）', async () => {
    render(<NotificationBell onOpenLink={onOpenLink} />);

    await waitFor(() =>
      expect(accountFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: expect.stringContaining(`clientUid=${CLIENT_UID}`),
        }),
      ),
    );
  });

  it('⭐ 拿不到本机 UID ⇒ 不发任何请求（fail-closed，绝不显示官网通知）', async () => {
    clientId = null;

    render(<NotificationBell onOpenLink={onOpenLink} />);

    await waitFor(() => expect(screen.getByTestId('notification-bell')).toBeInTheDocument());
    expect(accountFetch).not.toHaveBeenCalled();
    expect(screen.queryByTestId('notification-badge')).toBeNull();
  });

  it('⭐ 网站向通知不显示（没有 target / target 不含 client）', async () => {
    accountFetch.mockImplementation(
      routeFetch({
        items: [
          {
            id: 9,
            title: '收到新的投稿',
            content: '文章《不是再做一个 AI 助手》提交投稿',
            category: 'system',
            isRead: false,
            actionUrl: '/posts/9',
            // ⚠️ **没有 target** ⇒ 网站向（历史默认）
          },
          {
            id: 8,
            title: '客户端有新版本',
            content: '1.0.36 已发布',
            category: 'system',
            isRead: false,
            actionUrl: '/releases',
            target: { channels: ['client'], clientUids: [] },
          },
        ],
      }),
    );

    render(<NotificationBell onOpenLink={onOpenLink} />);
    fireEvent.click(await screen.findByTestId('notification-bell'));

    const rows = await screen.findAllByTestId('notification-row');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('客户端有新版本');
    expect(screen.queryByText('收到新的投稿')).toBeNull();
  });

  it('⭐ 定向给别人的通知不显示（UID 不在名单里）', async () => {
    accountFetch.mockImplementation(
      routeFetch({
        items: [
          {
            id: 7,
            title: '只给另一台机器的通知',
            isRead: false,
            actionUrl: '/x',
            target: {
              channels: ['client'],
              clientUids: ['22222222-2222-4222-8222-222222222222'],
            },
          },
        ],
      }),
    );

    render(<NotificationBell onOpenLink={onOpenLink} />);
    fireEvent.click(await screen.findByTestId('notification-bell'));

    expect(await screen.findByText('暂无通知')).toBeInTheDocument();
  });

  it('点开 ⇒ 面板列出通知，未读那条带红点', async () => {
    render(<NotificationBell onOpenLink={onOpenLink} />);

    fireEvent.click(await screen.findByTestId('notification-bell'));

    expect(await screen.findByTestId('notification-panel')).toBeInTheDocument();
    const rows = await screen.findAllByTestId('notification-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('你的 issue 被认领了');
    expect(screen.getAllByTestId('notification-unread-dot')).toHaveLength(1);
    // 相对时间复用的是仓内那一份实现（不是另抄一份）
    expect(rows[0]).toHaveTextContent('5 分钟前');
  });

  it('列表为空 ⇒ 如实显示「暂无通知」（不假装有内容）', async () => {
    accountFetch.mockImplementation(routeFetch({ items: [] }));

    render(<NotificationBell onOpenLink={onOpenLink} />);
    fireEvent.click(await screen.findByTestId('notification-bell'));

    expect(await screen.findByText('暂无通知')).toBeInTheDocument();
  });

  it('点通知 ⇒ 标记已读 + 打开 website 落点', async () => {
    render(<NotificationBell onOpenLink={onOpenLink} />);
    fireEvent.click(await screen.findByTestId('notification-bell'));

    const rows = await screen.findAllByTestId('notification-row');
    fireEvent.click(rows[0]);

    await waitFor(() =>
      expect(accountFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://ddn.test/api/v1/notice/notifications/1/read',
          method: 'PUT',
        }),
      ),
    );
    expect(onOpenLink).toHaveBeenCalledWith('https://www.ddn.test/posts/12');
    // 点完即关面板
    expect(screen.queryByTestId('notification-panel')).toBeNull();
  });

  it('「查看全部通知」⇒ 打开「我的通知」页', async () => {
    render(<NotificationBell onOpenLink={onOpenLink} />);
    fireEvent.click(await screen.findByTestId('notification-bell'));

    fireEvent.click(await screen.findByTestId('notification-view-all'));

    expect(onOpenLink).toHaveBeenCalledWith('https://www.ddn.test/user/notifications');
  });

  it('⭐ 「全部已读」⇒ 打服务端 read-all **且带 clientUid**', async () => {
    render(<NotificationBell onOpenLink={onOpenLink} />);
    fireEvent.click(await screen.findByTestId('notification-bell'));

    fireEvent.click(await screen.findByTestId('notification-mark-all'));

    await waitFor(() =>
      expect(accountFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `https://ddn.test/api/v1/notice/notifications/read-all?clientUid=${CLIENT_UID}`,
          method: 'PUT',
        }),
      ),
    );
  });

  it('⭐ 旧服务端（没有 scope 回声）⇒ 角标按「已取到且已过滤」的列表本地计数', async () => {
    accountFetch.mockImplementation(
      routeFetch({
        scoped: false,
        unread: 99, // 旧服务端给的是**用户级**未读数（含官网通知）
        items: [ { ...NOTIFICATIONS[0] } ],
      }),
    );

    render(<NotificationBell onOpenLink={onOpenLink} />);

    const bell = await screen.findByTestId('notification-bell');
    await waitFor(() => expect(bell).toBeInTheDocument());

    // 列表里只有 1 条未读 ⇒ 角标必须是 1（**不是**旧服务端的 99）
    await waitFor(() => expect(screen.getByTestId('notification-badge')).toHaveTextContent('1'));
  });
});
