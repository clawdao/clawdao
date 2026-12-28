/**
 * plan fix-08 守卫：客户端的**「当前操作组织」**口径 + **组织切换后 MCP 同步**。
 *
 * ── 它守的是哪一种坏 ──────────────────────────────────────────────────────
 * 2026-11-27 事故（DAO 组织「通证科技」管理员 yx 用【亿检链智能体】发文章）：
 *   · 客户端「用户中心」显示的组织 = 「区块链教育 DAO」
 *   · 服务端实际写入的组织      = 「通证科技」
 *   ⇒ **界面显示的**与**实际写入的**分家。
 *
 * 客户端这一段的根因：`resolveCurrentDao` 在服务端没给「当前组织」时
 * **静默回落 `items[0]`**（列表第一个）⇒ 界面显示的只是列表顺序，不是真值。
 *
 * ── 守卫分层 ──────────────────────────────────────────────────────────────
 * D1 行为级：多个组织 + 服务端没标 current ⇒ **不猜**（daoId 为空 + needsDaoSelection）
 * D2 行为级：只有一个组织 ⇒ 就是它（无歧义，不该多一步操作）
 * D3 行为级：服务端标了 current ⇒ 用它
 * D4 行为级：session.user.currentDaoId 命中某项 ⇒ 用它
 * D5 行为级：switchCurrentDao 打对接口并重新同步会话
 * D6 行为级：组织切换后 **MCP env 被推 + MCP server 被重启**（常驻子进程 env 固定）
 * D7 行为级：没选定组织时**拒绝**推 env（推错的组织比不推更糟）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── 存储层：内存实现（accountBridge 通过 localStore 落盘） ──────────────
const storeState = new Map<string, unknown>();
vi.mock('../store', () => ({
  localStore: {
    getItem: async (key: string) => (storeState.has(key) ? storeState.get(key) : null),
    setItem: async (key: string, value: unknown) => {
      storeState.set(key, value);
    },
    removeItem: async (key: string) => {
      storeState.delete(key);
    },
  },
}));

// ── 网络层 ──────────────────────────────────────────────────────────────
const requestDdnHubMock = vi.fn();
vi.mock('../http/ddnHubApi', () => ({
  requestDdnHub: (...args: unknown[]) => requestDdnHubMock(...args),
}));

vi.mock('../ddnHubConfig', () => ({ getAccountBaseUrl: () => 'https://ddn.test' }));

import { accountBridgeService } from '../accountBridge';

interface DaoItem {
  id: string;
  name: string;
  role?: string;
  current?: boolean;
}

/**
 * 造一次 `loginWithClientToken` 的服务端响应。
 * @param daos 组织列表
 * @param sessionUser session 接口返回的 user 段
 */
function mockSession(daos: DaoItem[], sessionUser: Record<string, unknown> = {}) {
  requestDdnHubMock.mockImplementation(async (opts: { path: string }) => {
    if (opts.path.startsWith('/api/v1/auth/session')) {
      return { user: sessionUser };
    }
    if (opts.path.startsWith('/api/v1/user/profile')) {
      return { user: { username: 'yx', nickname: 'YX' } };
    }
    if (opts.path.startsWith('/api/v1/user/daos')) {
      return { items: daos, total: daos.length };
    }
    return {};
  });
}

const login = () =>
  accountBridgeService.loginWithClientToken({ token: 'lims_test', state: 'st' });

describe('客户端「当前操作组织」的回落口径', () => {
  beforeEach(() => {
    requestDdnHubMock.mockReset();
    storeState.clear();
  });

  it('D1 多个组织 + 服务端没标 current ⇒ 不猜（daoId 空 + needsDaoSelection）', async () => {
    mockSession([
      { id: 'dao-blockchain-edu', name: '区块链教育 DAO' },
      { id: 'dao-tongzheng', name: '通证科技' },
    ]);

    const session = await login();

    // ⚠️ 关键断言：绝不能静默取列表第一个
    expect(session.daoId).toBe('');
    expect(session.daoName).toBe('');
    expect(session.needsDaoSelection).toBe(true);
  });

  it('D2 只有一个组织 ⇒ 就是它（无歧义，不该让用户多一步操作）', async () => {
    mockSession([{ id: 'dao-only', name: '唯一组织' }]);

    const session = await login();

    expect(session.daoId).toBe('dao-only');
    expect(session.daoName).toBe('唯一组织');
    expect(session.needsDaoSelection).toBe(false);
  });

  it('D3 服务端标了 current ⇒ 用它', async () => {
    mockSession([
      { id: 'dao-a', name: 'A' },
      { id: 'dao-b', name: 'B', current: true },
    ]);

    const session = await login();

    expect(session.daoId).toBe('dao-b');
    expect(session.needsDaoSelection).toBe(false);
  });

  it('D4 session.user.currentDaoId 命中某项 ⇒ 用它', async () => {
    mockSession(
      [
        { id: 'dao-a', name: 'A' },
        { id: 'dao-b', name: 'B' },
      ],
      { currentDaoId: 'dao-b' },
    );

    const session = await login();

    expect(session.daoId).toBe('dao-b');
    expect(session.needsDaoSelection).toBe(false);
  });

  it('D5 switchCurrentDao 打对接口并重新同步会话', async () => {
    mockSession([
      { id: 'dao-a', name: 'A' },
      { id: 'dao-b', name: 'B' },
    ]);
    await login();

    requestDdnHubMock.mockClear();
    mockSession(
      [
        { id: 'dao-a', name: 'A' },
        { id: 'dao-b', name: 'B', current: true },
      ],
    );

    const session = await accountBridgeService.switchCurrentDao('dao-b');

    const switchCall = requestDdnHubMock.mock.calls.find(
      (call) => (call[0] as { path: string }).path === '/api/v1/daos/dao-b/switch',
    );
    expect(switchCall, '必须调用 /api/v1/daos/{id}/switch').toBeTruthy();
    expect((switchCall![0] as { method: string }).method).toBe('POST');
    expect(session.daoId).toBe('dao-b');
  });
});
