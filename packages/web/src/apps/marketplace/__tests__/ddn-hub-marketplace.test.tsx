/**
 * DdnHubMarketplaceView —— 加载遮罩 + **客户端身份 ⇄ webview 授权握手**
 *
 * ① 加载遮罩（用户报告：「发现」页打开后整片空白，要等好几秒才出内容）
 *    原因是遮罩撤得太早：原来探活一成功就把「加载中」换成 iframe，可那一刻
 *    iframe 才刚挂上去 —— ddn-hub 那边还要下 JS、拉市场数据，中间容器是纯白。
 *    现在遮罩一直盖到 iframe 自己 onLoad（跨域也会触发）。
 *
 * ② plan 142 —— **webview 的登录必须把客户端也登上**。
 *    用户 2026-11-22 截图批注：「操作会触发登录，但是并没有触发客户端登录」
 *    ⇒ 这里钉住三件事：
 *      · 客户端身份**不进 URL**（凭证泄漏面 + 会冲掉 webview 里的路由）；
 *      · 客户端已登录 ⇒ 身份经 postMessage 递进 iframe；
 *      · iframe 说「我要登录」⇒ 客户端生成一次性授权材料递回去。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: class {
    once() {}
  },
}));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn() }));

/**
 * ⭐ plan 142 —— 组件**不再读 redux**。
 *
 * 原来它读 `useSelector((s: any) => s.account)`，而 **store 里根本没有
 * `account` 这个 slice** ⇒ 恒为 `undefined` ⇒ token/daoId 永远传不进 iframe。
 * 这里 mock 掉 react-redux：**组件若再引它，import 期就会炸**（而不是
 * 悄悄读到一个空对象）。
 */
vi.mock('react-redux', () => {
  throw new Error('DdnHubMarketplaceView 不该再依赖 redux（plan 142）');
});

vi.mock('../../../services/ddnHubConfig', () => ({
  getDdnHubAdminBaseUrl: () => 'https://hub.test',
  getDdnHubBaseUrl: () => 'https://hub.test',
  getDdnHubAuthToken: () => null,
  // accountBridge 也要这个导出（它用它算 DEFAULT_DDN_HUB_BASE_URL）。
  // 手写 mock 缺一个导出就会在 import 期炸，而不是在断言里失败。
  getAccountBaseUrl: () => 'https://hub.test',
}));

const { mockGetSession, mockInvoke, mockEmit } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockInvoke: vi.fn(),
  mockEmit: vi.fn(),
}));

// 凭证读取走 accountBridge（ADR-045）。这里挡掉真实 store 读取，
// 让「有没有带 token」这件事由断言决定，而不是由环境决定。
vi.mock('../../../services/accountBridge', () => ({
  getDdnHubSessionToken: async () => 'marketplace-token',
  accountBridgeService: { getSession: () => mockGetSession() },
  ACCOUNT_SESSION_CHANGED_EVENT: 'clawdao:account-session-changed',
}));

// 组件的 emit/invoke 都走这一个出口（plan 090 W1：禁直连 @tauri-apps/api/*）。
vi.mock('../../../services/tauri', () => ({
  emit: mockEmit,
  invoke: (cmd: string, args?: Record<string, unknown>) => mockInvoke(cmd, args),
}));

import { DdnHubMarketplaceView } from '../ddn-hub-marketplace';
import { MARKETPLACE_MSG_AUTH_GRANT, MARKETPLACE_MSG_CLIENT_SESSION } from '../../../services/marketplaceAuthBridge';

/** 一个「客户端已登录」的会话（plan 141 的 `lims_` 客户端专用凭证）。 */
function clientSession(overrides: Record<string, unknown> = {}) {
  return {
    status: 'connected',
    displayName: '测试用户',
    email: 'a@b.c',
    daoName: '某组织',
    daoId: 'dao-1',
    roleLabel: 'owner',
    connectedAt: '2026-11-22T00:00:00.000Z',
    source: 'credentials',
    authToken: 'lims_client_token',
    credentialKind: 'api-token',
    ...overrides,
  };
}

function setReachability(ok: boolean) {
  (globalThis as { fetch?: unknown }).fetch = vi.fn(() =>
    ok ? Promise.resolve({}) : Promise.reject(new Error('ECONNREFUSED')),
  );
}

/** 渲染并拿到 iframe；顺带装一个 postMessage 探针。 */
async function renderAndGetFrame() {
  render(<DdnHubMarketplaceView className="w-full h-full" />);
  const iframe = await waitFor(() => {
    const el = document.querySelector('iframe');
    expect(el).not.toBeNull();
    return el as HTMLIFrameElement;
  });
  const posted: Array<Record<string, unknown>> = [];
  vi.spyOn(iframe.contentWindow as Window, 'postMessage').mockImplementation(
    ((message: Record<string, unknown>) => {
      posted.push(message);
    }) as unknown as Window['postMessage'],
  );
  return { iframe, posted };
}

/** 模拟 iframe 发来一条 postMessage。 */
function postFromIframe(data: unknown, origin = 'https://hub.test') {
  window.dispatchEvent(new MessageEvent('message', { data, origin }));
}

beforeEach(() => {
  setReachability(true);
  mockGetSession.mockReset();
  mockGetSession.mockResolvedValue(null);
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string) =>
    cmd === 'get_desktop_auth_port' ? 45678 : undefined,
  );
});

describe('DdnHubMarketplaceView 加载遮罩', () => {
  it('探活成功但 iframe 还没 onLoad → 遮罩仍在（用户看到的白屏窗口）', async () => {
    render(<DdnHubMarketplaceView className="w-full h-full" />);

    // iframe 已经挂上了，说明探活过了、不再处于 probing 阶段。
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    expect(screen.queryByTestId('ddn-hub-loading')).not.toBeNull();
  });

  it('iframe onLoad 之后遮罩消失', async () => {
    render(<DdnHubMarketplaceView className="w-full h-full" />);

    const iframe = await waitFor(() => {
      const el = document.querySelector('iframe');
      expect(el).not.toBeNull();
      return el as HTMLIFrameElement;
    });

    fireEvent.load(iframe);
    await waitFor(() => expect(screen.queryByTestId('ddn-hub-loading')).toBeNull());
  });

  it('起始阶段（探活未返回）也有遮罩，不会先白一下', () => {
    render(<DdnHubMarketplaceView className="w-full h-full" />);
    expect(screen.queryByTestId('ddn-hub-loading')).not.toBeNull();
  });

  it('host 不可达 → 空状态 + 重试，不再是空白', async () => {
    setReachability(false);
    render(<DdnHubMarketplaceView className="w-full h-full" />);

    expect(await screen.findByText('亿检链服务暂时不可达')).toBeTruthy();
    expect(screen.queryByTestId('ddn-hub-loading')).toBeNull();
  });
});

describe('DdnHubMarketplaceView —— 客户端身份 ⇄ webview（plan 142）', () => {
  it('⭐⭐⭐ 客户端凭证**不进 URL**（不进历史 / 不进 Referer / 不冲掉 webview 路由）', async () => {
    mockGetSession.mockResolvedValue(clientSession());
    const { iframe } = await renderAndGetFrame();

    const src = iframe.getAttribute('src') || '';
    expect(src).toContain('embed=true');
    expect(src).not.toContain('token');
    expect(src).not.toContain('lims_client_token');
    expect(src).not.toContain('daoId');
  });

  it('⭐⭐⭐ 客户端已登录 ⇒ 身份经 postMessage 递进 iframe（带 DAO 上下文）', async () => {
    mockGetSession.mockResolvedValue(clientSession());
    const { iframe, posted } = await renderAndGetFrame();

    // ⭐ 必须等 iframe onLoad 之后才递 —— 之前发会落到 about:blank 上、丢失。
    fireEvent.load(iframe);

    await waitFor(() => {
      const hit = posted.find((m) => m.type === MARKETPLACE_MSG_CLIENT_SESSION);
      expect(hit).toBeTruthy();
      expect(hit).toMatchObject({
        type: MARKETPLACE_MSG_CLIENT_SESSION,
        token: 'lims_client_token',
        daoId: 'dao-1',
      });
    });
  });

  it('⭐⭐ 客户端**未登录** ⇒ 不递身份（webview 保持匿名访客）', async () => {
    mockGetSession.mockResolvedValue(null);
    const { iframe, posted } = await renderAndGetFrame();

    fireEvent.load(iframe);
    await waitFor(() => expect(screen.queryByTestId('ddn-hub-loading')).toBeNull());

    expect(posted.filter((m) => m.type === MARKETPLACE_MSG_CLIENT_SESSION)).toHaveLength(0);
  });

  it('⭐⭐⭐ iframe 说「我要登录」⇒ 客户端递一份**一次性授权材料**回去', async () => {
    const { iframe, posted } = await renderAndGetFrame();
    fireEvent.load(iframe);

    postFromIframe({ type: 'clawdao-client-auth-required' });

    await waitFor(() => {
      const hit = posted.find((m) => m.type === MARKETPLACE_MSG_AUTH_GRANT);
      expect(hit).toBeTruthy();
      expect(hit).toMatchObject({
        type: MARKETPLACE_MSG_AUTH_GRANT,
        port: 45678,
      });
      // state / device_code 必须是随机串（一次性材料）
      expect(typeof hit!.state).toBe('string');
      expect((hit!.state as string).length).toBeGreaterThan(10);
      expect(typeof hit!.deviceCode).toBe('string');
      expect((hit!.deviceCode as string).length).toBeGreaterThan(10);
    });
  });

  it('⭐⭐ 重复的「我要登录」**不得**换新的 state（旧的那份会被作废）', async () => {
    const { iframe, posted } = await renderAndGetFrame();
    fireEvent.load(iframe);

    postFromIframe({ type: 'clawdao-client-auth-required' });
    await waitFor(() => {
      expect(posted.filter((m) => m.type === MARKETPLACE_MSG_AUTH_GRANT).length).toBeGreaterThan(0);
    });
    postFromIframe({ type: 'clawdao-client-auth-required' });
    await waitFor(() => {
      expect(posted.filter((m) => m.type === MARKETPLACE_MSG_AUTH_GRANT).length).toBeGreaterThan(1);
    });

    const grants = posted.filter((m) => m.type === MARKETPLACE_MSG_AUTH_GRANT);
    expect(grants[0].state).toBe(grants[1].state);
    expect(grants[0].deviceCode).toBe(grants[1].deviceCode);
  });

  it('⭐⭐ 授权材料投递结果回报 ⇒ 清掉 pending（下一轮可以重新授权）', async () => {
    const { iframe, posted } = await renderAndGetFrame();
    fireEvent.load(iframe);

    postFromIframe({ type: 'clawdao-client-auth-required' });
    await waitFor(() => {
      expect(posted.filter((m) => m.type === MARKETPLACE_MSG_AUTH_GRANT).length).toBeGreaterThan(0);
    });
    postFromIframe({ type: 'clawdao-client-auth-delivered', ok: true });
    postFromIframe({ type: 'clawdao-client-auth-required' });
    await waitFor(() => {
      expect(posted.filter((m) => m.type === MARKETPLACE_MSG_AUTH_GRANT).length).toBeGreaterThan(1);
    });

    const grants = posted.filter((m) => m.type === MARKETPLACE_MSG_AUTH_GRANT);
    // 新的一份 ⇒ state 必须是新的（旧的已被消费）
    expect(grants[1].state).not.toBe(grants[0].state);
  });

  it('⭐⭐ 授权材料过了 state 的 TTL ⇒ 换一份新的（不复用会过期的 state）', async () => {
    const { iframe, posted } = await renderAndGetFrame();
    fireEvent.load(iframe);

    postFromIframe({ type: 'clawdao-client-auth-required' });
    await waitFor(() => {
      expect(posted.filter((m) => m.type === MARKETPLACE_MSG_AUTH_GRANT).length).toBeGreaterThan(0);
    });

    // 把时钟往前推：state 的 TTL 是 5 分钟，复用窗口 4 分钟。
    const realNow = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(realNow + 5 * 60 * 1000);
    try {
      postFromIframe({ type: 'clawdao-client-auth-required' });
      await waitFor(() => {
        expect(posted.filter((m) => m.type === MARKETPLACE_MSG_AUTH_GRANT).length).toBeGreaterThan(1);
      });
      const grants = posted.filter((m) => m.type === MARKETPLACE_MSG_AUTH_GRANT);
      expect(grants[1].state).not.toBe(grants[0].state);
      expect(grants[1].deviceCode).not.toBe(grants[0].deviceCode);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('⭐ 未知 origin 的消息一律丢弃（plan 056 §6.3 风险 21）', async () => {
    const { iframe, posted } = await renderAndGetFrame();
    fireEvent.load(iframe);

    postFromIframe({ type: 'clawdao-client-auth-required' }, 'https://evil.example.com');

    await waitFor(() => expect(screen.queryByTestId('ddn-hub-loading')).toBeNull());
    expect(posted.filter((m) => m.type === MARKETPLACE_MSG_AUTH_GRANT)).toHaveLength(0);
  });
});

describe('DdnHubMarketplaceView —— clawdeeplink 分流（plan 052 demo §7）', () => {
  /** 模拟 ddn-hub iframe 发来一条 postMessage。
   *  ⚠️ origin 必须在组件的白名单内（plan 056 §6.3 风险 21），
   *     否则会被当 hostile page 直接丢弃 —— 测不出东西。 */
  function postFromIframe(url: string, origin = 'https://www.limschain.com') {
    window.dispatchEvent(
      new MessageEvent('message', { data: { type: 'clawdeeplink', url }, origin }),
    );
  }

  it('⭐⭐⭐ employee-templates 是**导航**语义：派发 navigate-to-employees', async () => {
    const spy = vi.fn();
    window.addEventListener('navigate-to-employees', spy);
    try {
      render(<DdnHubMarketplaceView className="w-full h-full" />);
      postFromIframe('clawdao://employee-templates');

      await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      // ⭐ 目标子视图必须是「模板」—— 空态按钮的文案就是「去导出我的员工模板」
      const detail = (spy.mock.calls[0][0] as CustomEvent).detail;
      expect(detail).toEqual({ subView: 'templates' });
    } finally {
      window.removeEventListener('navigate-to-employees', spy);
    }
  });

  it('⭐⭐⭐ 导航语义**不得**触发 marketplace-install（否则语义错位）', async () => {
    // 反向判据：不分流的话，MarketplaceInstallHandler 会拿
    // 「clawdao://employee-templates」去当**要安装的应用 URL** 解析。
    const spy = vi.fn();
    window.addEventListener('navigate-to-employees', spy);
    try {
      render(<DdnHubMarketplaceView className="w-full h-full" />);
      postFromIframe('clawdao://employee-templates');

      await waitFor(() => expect(spy).toHaveBeenCalled());
      const calls = mockEmit.mock.calls;
      const installed = calls.filter((c: unknown[]) => c[0] === 'marketplace-install');
      expect(
        installed.length,
        '导航类 deeplink 不该发 marketplace-install',
      ).toBe(0);
    } finally {
      window.removeEventListener('navigate-to-employees', spy);
    }
  });

  it('⭐⭐ 其它 clawdeeplink 仍然走安装路径（分流不能误伤）', async () => {
    const spy = vi.fn();
    window.addEventListener('navigate-to-employees', spy);
    try {
      render(<DdnHubMarketplaceView className="w-full h-full" />);
      postFromIframe('clawdao://install/marketplace/some-app');

      await waitFor(() => {
        const calls = mockEmit.mock.calls;
        expect(calls.some((c: unknown[]) => c[0] === 'marketplace-install')).toBe(true);
      });
      expect(spy, '非 employee-templates 的链接不该触发导航').not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('navigate-to-employees', spy);
    }
  });
});
