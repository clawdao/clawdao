/**
 * components/account/MemberBenefitsModal — 用户中心弹窗（plan 065 Δ280）。
 *
 * ── 缺陷（先于本守卫存在） ────────────────────────────────────────────────
 *   这个弹窗挂在 `App.tsx:1883`，是**离用户最近**的一处「我的权益」入口
 *   （点自己头像一步可达），而它的数字**全部是写死的**：
 *     `membershipService.ts` 返回
 *       pointsLabel: '0' / energyLabel: '0.00K' /
 *       plan: { tierLabel: '终身版', expiresAt: '2036/5/6',
 *               daysRemaining: 3516, devicesUsed: 3 }
 *   同时设置页「账号与算力」（`AccountTab`）已经把**同一件事**接到了真账本
 *   （`/v1/balance`）—— 于是全 App 出现「一真一假」两份「我的权益」，
 *   而**假的那份更显眼**（一步 vs 两步）。
 *   `membershipService` 自己的注释自承 "returns a **mocked** snapshot"，
 *   所以这不是「忘了接」，是**接了另一条不存在的数据源**。
 *
 * ── 修法 ────────────────────────────────────────────────────────────────
 *   ① 数字**只**来自 `state.officialGateway`（与药丸 / 设置页同一个 slice），
 *      格式化走 `utils/quotaFormat` 的同一组纯函数；
 *   ② 没有任何数据源的概念（点数 / 终身版 / 设备数）**从界面上删掉** ——
 *      服务端 `/v1/balance` 不返回它们，留着只能显示一个永久的 `—`，
 *      那是在制造「坏了」的观感（Δ70「读不到不许显示成 0」的布局版本）；
 *   ③ 会员版 4 张能力卡是**营销素材**，逐张标注「未接入」（Δ275
 *      「已知的能力缺口必须当场可见」），并删掉点不动的「续费」按钮。
 *
 * ── 为什么这份是**渲染**测试而不是静态扫描 ────────────────────────────────
 *   要拦的是「界面显示了一个不是从状态里来的数字」。静态扫描只能证明
 *   「源码里没有某个字面量」，而写死值换个数字就绕过去了（也会误伤
 *   i18n key、文案里的数字）。把 redux 状态**喂进去**再断言屏幕上是什么，
 *   才真的覆盖了「显示的东西来自状态」这件事。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mockDispatch = vi.fn();
const mockUseSelector = vi.fn();
const mockSession = vi.fn();

vi.mock('react-redux', () => ({
  useDispatch: () => mockDispatch,
  useSelector: (selector: (s: any) => unknown) => selector(mockUseSelector()),
}));

vi.mock('../../../hooks/useDdnHubAccountSession', () => ({
  useDdnHubAccountSession: () => mockSession(),
}));

// i18n 走真 i18next 会把整个语言包拖进来；这里只关心「没配 key 时回落文案」。
vi.mock('../../../services/i18n', () => ({
  i18nService: { t: (key: string) => key },
}));

vi.mock('../../../services/imChannel/port', () => ({
  openExternal: vi.fn().mockResolvedValue(undefined),
}));

// ⚠️ 整个 mock 掉 thunk 模块（同 AccountTab.test.tsx 的理由）：
//   createAsyncThunk 返回的是**函数**，在 useDispatch 的 mock 里直接调它
//   会真的发请求。
//
// ⚠️ 弹窗搬来「用量明细」后**必须**同时 mock `fetchOfficialGatewayUsage`：
//   组件在挂载 effect 里 `void dispatch(fetchUsage(...)).then(...)`，
//   而 `mockDispatch` 对未知 action 返回 `undefined`
//   ⇒ `undefined.then` 直接 TypeError ⇒ 本文件**每一条**既有用例都会红。
//   那是 mock 缺口，不是回归 —— 但现象长得很像回归，所以钉在这里。
vi.mock('../../../store/officialGatewayThunks', () => {
  // `rejected.match(action)` 是组件判失败的依据，这里必须保留这个形状。
  const withMatchers = (t: { typePrefix: string }) => ({
    typePrefix: t.typePrefix,
    rejected: { match: (a: any) => String(a?.type || '').endsWith('/rejected') },
  });
  return {
    fetchOfficialGatewayUsage: Object.assign(
      (args: any) => ({ __thunk: 'usage', args }),
      withMatchers({ typePrefix: 'officialGateway/fetchUsage' }),
    ),
    fetchOfficialGatewayBalance: Object.assign(
      (args: any) => ({ __thunk: 'balance', args }),
      withMatchers({ typePrefix: 'officialGateway/fetchBalance' }),
    ),
  };
});

import { openExternal } from '../../../services/imChannel/port';
import { getDdnHubPurchaseUrl } from '../../../services/ddnHubConfig';
import MemberBenefitsModal from '../MemberBenefitsModal';

/**
 * 造一个「dispatch 返回的 promise」。
 *
 * ⚠️ `type` 字符串必须以 `/rejected` 或 `/fulfilled` 结尾 ——
 *   组件用 `fetchOfficialGatewayUsage.rejected.match(action)` 判失败，
 *   桩里 type 不对，测试会**假绿**（全都走 fulfilled 分支）。
 */
function actionOf(kind: 'fulfilled' | 'rejected', payload?: unknown) {
  return Promise.resolve({
    type: `officialGateway/fetchUsage/${kind}`,
    payload,
    meta: { requestStatus: kind },
  });
}

const USAGE_OK = {
  tokens: 12345,
  byModel: [ { modelKey: 'gpt-4o', tokens: 12345 } ],
  // plan 065 G-11：按会话明细。缺它就是「旧版服务端」的形状（见下面那条用例）。
  bySession: [ { sessionId: 'clawdao:ceo:20260901-abc-1', tokens: 12345 } ],
  from: '2026-09-30T00:00:00.000Z',
  to: '2026-09-30T23:59:59.000Z',
};

/**
 * ⚠️ 模拟**旧版 ddn-hub** 的响应：客户端与平台端是两个独立发版的仓
 * （plan 065 Δ66），新客户端打到还没上 bySession 的服务端就是这个形状。
 * 组件必须只「少一栏」，不能整块崩掉。
 */
const USAGE_OLD_SERVER = {
  tokens: 12345,
  byModel: [ { modelKey: 'gpt-4o', tokens: 12345 } ],
  from: '2026-09-30T00:00:00.000Z',
  to: '2026-09-30T23:59:59.000Z',
};

const SESSION = {
  session: { displayName: '张三', email: 'a@b.com', daoName: '官方组织', avatarUrl: null },
  loggedIn: true,
  loading: false,
  login: vi.fn().mockResolvedValue(undefined),
  refresh: vi.fn().mockResolvedValue(undefined),
  loginError: null,
};

/** 与 `AccountTab.test.tsx` 同一份账本形状（`/v1/balance` 映射后的结果）。 */
const BALANCE = {
  available: 876555,
  nextExpiry: '2026-10-07T00:00:00.000Z',
  dailyCap: 200000,
  dailyUsed: 12345,
  dailyResetsAt: '2026-09-01T16:00:00.000Z',
  dailyDayBoundary: '2026-09-01',
  dailyTimezone: 'Asia/Shanghai',
  items: [
    { title: '注册赠送', status: 'active', scope: 'global', remaining: { tokens: 876555 }, expiresAt: '2026-10-07T00:00:00.000Z' },
  ],
};

const onClose = vi.fn();
const onLogout = vi.fn();

function setup(opts: {
  balance?: any;
  status?: string;
  error?: string | null;
  /**
   * 2026-10-16：thunk 记下的**具体原因**。
   * ⚠️ 本文件的 `useSelector` 桩是 `selector(mockUseSelector())`
   *   —— 即组件传的 selector **真的会跑**。所以这个字段进不进夹具，
   *   直接决定「组件读到的是 `error` 还是 `balanceError`」这件事
   *   在测试里能不能被构造出来（事故当天它没进，于是没人能构造）。
   */
  balanceError?: string | null;
  loggedIn?: boolean;
  /** 覆盖共享 hook 返回的某个字段（断言「点了真的调它」时要指向具体那个桩）。 */
  sessionOverrides?: Record<string, unknown>;
  /** dispatch 对 usage thunk 要返回哪个 promise（默认见 beforeEach）。 */
  usagePromise?: Promise<unknown>;
} = {}) {
  const loggedIn = opts.loggedIn ?? SESSION.loggedIn;
  mockSession.mockReturnValue({
    ...SESSION,
    loggedIn,
    session: loggedIn ? SESSION.session : null,
    ...(opts.sessionOverrides ?? {}),
  });
  mockUseSelector.mockReturnValue({
    officialGateway: {
      balance: 'balance' in opts ? opts.balance : BALANCE,
      status: opts.status ?? 'ready',
      error: opts.error ?? null,
      balanceError: opts.balanceError ?? null,
    },
  });
  if (opts.usagePromise) wireDispatch(opts.usagePromise);
  return render(<MemberBenefitsModal onClose={onClose} onLogout={onLogout} />);
}

/** 让 dispatch 对 usage / balance 两个 thunk 分别返回可控的 promise。 */
function wireDispatch(usagePromise: Promise<unknown>) {
  mockDispatch.mockImplementation((action: any) => {
    if (action?.__thunk === 'usage') return usagePromise;
    if (action?.__thunk === 'balance') {
      return Promise.resolve({ type: 'officialGateway/fetchBalance/fulfilled', payload: null });
    }
    return Promise.resolve({ type: 'other/fulfilled', payload: null });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSession.mockReturnValue(SESSION);
  mockUseSelector.mockReturnValue({
    officialGateway: { balance: BALANCE, status: 'ready', error: null, balanceError: null },
  });
  // 默认：usage 正常返回。否则「dispatch 返回 undefined ⇒ .then 抛」会打挂每一条用例。
  wireDispatch(actionOf('fulfilled', USAGE_OK));
});

describe('Δ280 数字只有一个来源：officialGatewaySlice', () => {
  it('① 挂载时就去取一次余额（否则「真数据源」只是一句空话）', () => {
    setup();
    expect(
      mockDispatch,
      '弹窗挂载后没有派发 fetchOfficialGatewayBalance ⇒ 关闭官方算力开关时'
      + '（药丸不渲染、也就不会取数）这个弹窗永远显示「—」，'
      + '「接真数据源」就只接了一半',
    ).toHaveBeenCalledWith(expect.objectContaining({ __thunk: 'balance' }));
  });

  it('② 有账本时显示的是账本上的数，且经过共享的 formatQuota', () => {
    setup();
    // 876555 → 87.6555 万 → '87.7万'（utils/quotaFormat.formatQuota）
    expect(screen.getByTestId('memberbenefits-available')).toHaveTextContent('87.7万');
    // 12345 / 200000
    expect(screen.getByTestId('memberbenefits-daily')).toHaveTextContent('1.2万');
    expect(screen.getByTestId('memberbenefits-daily')).toHaveTextContent('20.0万');
  });

  it('③ ⭐ 读不到必须显示「—」，绝不能显示成 0', () => {
    // Δ70 / Δ78 同一条铁律的第三个落点（available / dailyUsed 已被钉过）。
    // 破坏点：把 `balance.available == null ? '—' : ...` 改回 `?? 0`。
    setup({ balance: { ...BALANCE, available: null } });
    expect(screen.getByTestId('memberbenefits-available')).toHaveTextContent('—');
    expect(
      screen.getByTestId('memberbenefits-available').textContent,
      '读不到被显示成 0 —— 那是用一个确定的错误结论回答「不知道」',
    ).not.toMatch(/0/);
  });

  it('④ 今日已用读不到时同样是「—」，不是「今天用了 0」', () => {
    setup({ balance: { ...BALANCE, dailyUsed: null } });
    expect(screen.getByTestId('memberbenefits-daily')).toHaveTextContent('—');
  });

  it('⑤ 没配日上限就不出「今日已用」这一格（null ≠ 0，Δ96/Δ172）', () => {
    setup({ balance: { ...BALANCE, dailyCap: null, dailyUsed: null } });
    expect(screen.queryByTestId('memberbenefits-daily')).toBeNull();
  });
});

describe('Δ280 不许再出现写死的数字', () => {
  it('⑥ 旧的那批 mock 值一个都不许留在界面上', () => {
    setup();
    for (const ghost of ['0.00K', '终身版', '2036', '3516', '我的点数', '大模型能量', '设备']) {
      expect(
        screen.queryByText(new RegExp(ghost)),
        `界面上又出现了「${ghost}」—— 这是被删掉的那批硬编码 mock 数据`,
      ).toBeNull();
    }
  });

  it('⑦ ⭐ 真值为 0 时必须显示 0（不许因为「怕显示 0」而反着来）', () => {
    // 与 ③ 是**两个不同命题**：③ 钉「读不到 ≠ 0」，这条钉「读到 0 就得是 0」。
    // 只钉前者的话，最省事的「修法」就是把整个数字藏起来。
    setup({ balance: { ...BALANCE, available: 0, dailyUsed: 0 } });
    expect(screen.getByTestId('memberbenefits-available')).toHaveTextContent('0');
    expect(screen.getByTestId('memberbenefits-daily')).toHaveTextContent('0');
  });
});

describe('Δ280 三种「没有额度」必须说不同的话（单一机制：quotaShortfallKind）', () => {
  it('⑧ 用完', () => {
    setup({
      balance: { ...BALANCE, available: 0, items: [{ title: '注册赠送', status: 'exhausted', scope: 'global', remaining: { tokens: 0 }, expiresAt: null }] },
    });
    expect(screen.getByTestId('memberbenefits-shortfall')).toHaveTextContent('算力已用完');
  });

  it('⑨ 过期（不能说「已用完」—— 用户一次都没用过）', () => {
    setup({
      balance: { ...BALANCE, available: 0, items: [{ title: '注册赠送', status: 'expired', scope: 'global', remaining: { tokens: 0 }, expiresAt: '2026-09-20T00:00:00.000Z' }] },
    });
    const el = screen.getByTestId('memberbenefits-shortfall');
    expect(el).toHaveTextContent('额度已过期');
    expect(el.textContent).not.toContain('已用完');
  });

  it('⑩ 从来没有', () => {
    setup({ balance: { ...BALANCE, available: 0, items: [] } });
    expect(screen.getByTestId('memberbenefits-shortfall')).toHaveTextContent('暂无可用算力');
  });
});

describe('Δ280 状态分支不许互相伪装', () => {
  it('⑪ 未登录：说「未登录」，不显示任何算力数字', async () => {
    setup({ balance: null, status: 'error', error: '无法读取算力余额', loggedIn: false });
    expect(screen.getByTestId('memberbenefits-gateway-note')).toHaveTextContent('未登录');
    expect(screen.queryByTestId('memberbenefits-available')).toBeNull();
  });

  it('⑫ 读失败：说「读取失败」并带出原因，不装成「没有额度」', () => {
    setup({ balance: null, status: 'error', error: '网关不可达' });
    const note = screen.getByTestId('memberbenefits-gateway-note');
    expect(note).toHaveTextContent('余额读取失败');
    expect(note).toHaveTextContent('网关不可达');
    expect(note.textContent).not.toContain('已用完');
  });

  it('⑬ 会员版 4 张能力卡逐张标注「未接入」（Δ275 缺口必须可见）', async () => {
    setup();
    const cards = await waitFor(() => {
      const found = screen.getAllByTestId('memberbenefits-feature');
      expect(found).toHaveLength(4);
      return found;
    });
    for (const card of cards) {
      expect(card, '有一张能力卡没标「未接入」—— 用户会以为点得动/用得上').toHaveTextContent('未接入');
    }
  });
});

describe('Δ280 不许有点了没反应的控件', () => {
  it('⑭ 未登录时「登录」真的发起登录', () => {
    const login = vi.fn().mockResolvedValue(undefined);
    // ⚠️ 桩必须经 setup 传进去：在 setup 外面 mockReturnValue 会被它自己的
    //   mockReturnValue 覆盖，于是断言的是一个**已经被换掉**的桩 ——
    //   症状是「明明调了却报没调」，真因在量具（Δ278 同族）。
    setup({ balance: null, status: 'idle', loggedIn: false, sessionOverrides: { login } });
    fireEvent.click(screen.getByRole('button', { name: '登录' }));
    expect(login).toHaveBeenCalled();
  });

  it('⑮ 已登录时「退出」走 App 的唯一登出入口（onLogout）', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: '退出' }));
    expect(onLogout).toHaveBeenCalled();
  });

  it('⑯ 「续期」打开**购买页**（不是官网首页 —— 首页上没有任何可买的东西）', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: '续期' }));
    expect(openExternal).toHaveBeenCalledWith(getDdnHubPurchaseUrl());
    // 口径钉死：路径必须是 `/pricing`（ddn-hub website 的购买页，默认页签=充值算力）。
    expect(getDdnHubPurchaseUrl().endsWith('/pricing')).toBe(true);
  });

  it('⑰ ⭐ plan 196 P1-5：额度**已过期**时不显示「今日 X / Y」（日上限不再有意义）', () => {
    setup({
      balance: {
        ...BALANCE,
        available: 0,
        items: [
          { title: '注册赠送', status: 'expired', scope: 'global', remaining: { tokens: 0 }, expiresAt: '2026-10-07T00:00:00.000Z' },
        ],
      },
    });

    // 「剩余 0 · 额度已过期」与「今日 0 / 200,000」并排 ⇒ 被读成「今天还能用 20 万」。
    expect(screen.queryByTestId('memberbenefits-daily')).toBeNull();
    expect(screen.getByTestId('memberbenefits-shortfall')).toHaveTextContent('额度已过期');
  });

  it('⑱ ⭐ plan 196 P1-5：余额变了 ⇒ 用量明细跟着重拉（不再需要手点刷新）', () => {
    const { rerender } = setup();
    const usageCalls = () =>
      mockDispatch.mock.calls.filter(([a]: any[]) => a?.__thunk === 'usage').length;
    const before = usageCalls();

    // 模拟「药丸轮询 / 买完包到账」把新余额写回 store。
    mockUseSelector.mockReturnValue({
      officialGateway: {
        balance: { ...BALANCE, available: 1 },
        status: 'ready',
        error: null,
        balanceError: null,
      },
    });
    rerender(<MemberBenefitsModal onClose={onClose} onLogout={onLogout} />);

    expect(usageCalls(), '余额变化后没有重拉用量 ⇒ 两块数字会长期对不上').toBe(before + 1);
  });
});

// ══════════════════════════════════════════════════════════════════════════
// 搬来：设置页「账号与算力」（AccountTab）已删除，它守的这些不变量
// 原样搬到这里 —— 判据不重新发明，只换宿主（plan 065）。
// 不搬的只有「DDN 账号段」「官方算力开关段」那几条，它们守的是**被删掉的页面**。
// ══════════════════════════════════════════════════════════════════════════
describe('搬来自 AccountTab：额度明细', () => {
  const withItems = (items: any[]) => ({ ...BALANCE, items });

  it('⚠️ 破坏点：已用尽的额度（remaining 为空对象）显示 0，不是「—」', async () => {
    // 破坏点：把 `item.remaining?.tokens ?? 0` 改成 `?? '—'` → 本条红。
    const { container } = setup({
      balance: withItems([
        { title: '注册赠送', status: 'exhausted', scope: 'global', remaining: {}, expiresAt: null },
      ]),
    });
    await waitFor(() => expect(container.textContent).toContain('已用完'));
    expect(container.textContent, '把「用光了」说成「读不到」').not.toMatch(/注册赠送[^—]*—/);
  });

  it('⚠️ 破坏点：只剩积分的额度在算力口径显示 0（D2：credits 不与算力互兑）', async () => {
    // 破坏点同上。这条是 D2 口径的界面体现 —— 换成「—」等于说
    // 「系统算不出这条额度有多少算力」，而事实是「它就是没有算力」。
    const { container } = setup({
      balance: withItems([
        { title: '营销积分包', status: 'active', scope: 'global', remaining: { credits: 500 }, expiresAt: null },
      ]),
    });
    await waitFor(() => expect(container.textContent).toContain('营销积分包'));
    expect(container.textContent).toContain('0');
    expect(container.textContent, '把「没有算力」说成「读不到」').not.toMatch(/营销积分包[^—]*—/);
  });

  it('反向：有算力余额时照常显示真实数字', async () => {
    const { container } = setup();
    await waitFor(() => expect(container.textContent).toContain('注册赠送'));
    // `formatQuota(876555)` 渲染成「87.7万」，不是「876,555」——
    // 断言必须按真实渲染值写，否则一条永远红的假判据比没有判据更糟。
    expect(container.textContent).toMatch(/注册赠送生效中全局87\.7万/);
  });

  it('没有额度条目时不留一个空的「额度明细」标题', async () => {
    const { container } = setup({ balance: { ...BALANCE, items: [] } });
    await waitFor(() => expect(container.textContent).toContain('用量明细'));
    expect(container.textContent, '空列表会被读成「你一笔额度都没有」').not.toContain('额度明细');
  });
});

describe('搬来自 AccountTab：用量明细 G-11', () => {
  it('按会话维度列出消耗，且会话 id 显示成人话而不是内部 key', async () => {
    const { container } = setup();
    await waitFor(() => expect(container.textContent).toContain('按模型'));
    fireEvent.click(screen.getByRole('tab', { name: '按会话' }));
    await waitFor(() => expect(container.textContent).toContain('会话 20260901-abc-1'));
    // ⚠️ 绝不能原样透出 `clawdao:ceo:...`：那是内部实现细节（G-11）。
    expect(container.textContent).not.toContain('clawdao:ceo:20260901-abc-1');
  });

  it('⚠️ 旧版服务端没有 bySession 时：只少一栏，**不能崩**', async () => {
    setup({ usagePromise: actionOf('fulfilled', USAGE_OLD_SERVER) });
    // 渲染完成本身就是断言：崩了会直接抛。
    await waitFor(() => expect(screen.getByTestId('memberbenefits-usage')).toBeInTheDocument());
    // 只有按模型一档（没有「按会话」tab）
    expect(screen.queryByRole('tab', { name: '按会话' })).toBeNull();
  });

  it('停在「按会话」时那个维度突然没数据了：落回按模型，**不给空列表**', async () => {
    // ⚠️ payload 必须由 dispatch **在调用那一刻**去读。
    //   先 `wireDispatch(actionOf('fulfilled', payload))` 再改 `payload` 是没用的 ——
    //   `actionOf` 在 wire 时就把值捕获进那个 promise 了，变量再变也没人看。
    //   第一版就是这么写的，症状是「切了周期还是按会话有数」。
    let currentUsage: any = USAGE_OK;
    mockDispatch.mockImplementation((action: any) => {
      if (action?.__thunk === 'usage') return actionOf('fulfilled', currentUsage);
      return Promise.resolve({ type: 'other/fulfilled', payload: null });
    });
    const { rerender } = setup();

    await waitFor(() => expect(screen.getByRole('tab', { name: '按会话' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('tab', { name: '按会话' }));

    // 切周期拿到一个只有 byModel 的响应
    currentUsage = USAGE_OLD_SERVER;
    fireEvent.click(screen.getByRole('button', { name: '本月' }));
    rerender(<MemberBenefitsModal onClose={onClose} onLogout={onLogout} />);

    await waitFor(() => {
      expect(screen.queryByRole('tab', { name: '按会话' }), '该维度没数据了却还留着 tab').toBeNull();
    });
    expect(screen.getByText('gpt-4o')).toBeInTheDocument();
  });
});

describe('搬来自 AccountTab：Δ71 读不到不许说成「共消耗 0 算力」', () => {
  it('⚠️ 破坏点：tokens=null → 显示「—」而不是 0', async () => {
    setup({ usagePromise: actionOf('fulfilled', { ...USAGE_OK, tokens: null }) });
    await waitFor(() => expect(screen.getByTestId('memberbenefits-usage')).toBeInTheDocument());
    const usage = screen.getByTestId('memberbenefits-usage').textContent!;
    expect(usage).toContain('共消耗');
    expect(usage, '把「读不到」说成「共消耗 0 算力」').toMatch(/共消耗\s*—\s*算力/);
  });

  it('反向：真的是 0 时必须仍显示「共消耗 0 算力」', async () => {
    setup({ usagePromise: actionOf('fulfilled', { ...USAGE_OK, tokens: 0, byModel: [] }) });
    await waitFor(() => expect(screen.getByTestId('memberbenefits-usage')).toBeInTheDocument());
    expect(screen.getByTestId('memberbenefits-usage').textContent).toMatch(/共消耗\s*0\s*算力/);
  });
});

describe('搬来自 AccountTab：Δ47 不许谎报：三态必须长得不一样', () => {
  it('取数失败 → 显示「加载失败」，**不是**「暂无用量数据」', async () => {
    setup({ usagePromise: actionOf('rejected') });
    await waitFor(() => expect(screen.getByTestId('memberbenefits-usage-error')).toBeInTheDocument());
    expect(screen.queryByTestId('memberbenefits-usage-empty')).toBeNull();
  });

  it('加载中 → 显示「正在读取用量…」，不抢跑成「暂无」', async () => {
    setup({ usagePromise: new Promise(() => {}) }); // 永不 settle = 加载中
    await waitFor(() => expect(screen.getByTestId('memberbenefits-usage-loading')).toBeInTheDocument());
    expect(screen.queryByTestId('memberbenefits-usage-empty')).toBeNull();
  });

  it('真的为零 → 显示**明确的 0**，不是「暂无用量数据」', async () => {
    setup({ usagePromise: actionOf('fulfilled', { tokens: 0, byModel: [] }) });
    await waitFor(() => expect(screen.queryByTestId('memberbenefits-usage-empty')).toBeNull());
    expect(screen.getByTestId('memberbenefits-usage').textContent).toMatch(/共消耗\s*0\s*算力/);
  });

  it('没登录到 ddn-hub（thunk 返回 null）→ 合法空值，不是失败', async () => {
    setup({ usagePromise: actionOf('fulfilled', null) });
    await waitFor(() => expect(screen.getByTestId('memberbenefits-usage-empty')).toBeInTheDocument());
    expect(screen.queryByTestId('memberbenefits-usage-error')).toBeNull();
  });

  it('未登录时**不**渲染用量区（没有账号就没有账本）', async () => {
    setup({ loggedIn: false, balance: null, status: 'idle' });
    await waitFor(() => expect(screen.getByTestId('memberbenefits-gateway-note')).toBeInTheDocument());
    expect(screen.queryByTestId('memberbenefits-usage')).toBeNull();
  });
});

describe('搬来自 AccountTab：Δ165 取数时机', () => {
  const usageCalls = () => mockDispatch.mock.calls.filter((c: any[]) => c[0]?.__thunk === 'usage').length;

  /**
   * ⚠️ 不能用 `setup()`：它内部是 `mockSession.mockReturnValue(...)`，
   *   会把这里设的 `mockImplementation` **整个冲掉** ——
   *   于是 daoId 永远是 SESSION 里那个（undefined），「切 DAO」这条根本没有门可过。
   *   症状是「waitFor 超时」，真因在量具（Δ278 同族：断言的是一个已经被换掉的桩）。
   */
  const renderWithDao = (getDaoId: () => string) => {
    mockUseSelector.mockReturnValue({
      officialGateway: { balance: BALANCE, status: 'ready', error: null, balanceError: null },
    });
    // 每次调用都返回**新对象**（与真 hook 一致）—— 用 mockReturnValue 的话
    // 「把 session 对象放进依赖」这个真实缺陷又会被藏起来。
    mockSession.mockImplementation(() => ({
      ...SESSION,
      session: { ...SESSION.session, daoId: getDaoId() },
    }));
    return render(<MemberBenefitsModal onClose={onClose} onLogout={onLogout} />);
  };

  it('⚠️ 切 DAO（session.daoId 变了）→ 必须重新取用量，不能继续显示上一个 DAO 的数', async () => {
    let currentDao = 'dao-a';
    const { rerender } = renderWithDao(() => currentDao);
    await waitFor(() => expect(usageCalls()).toBeGreaterThan(0));
    const before = usageCalls();

    currentDao = 'dao-b';
    rerender(<MemberBenefitsModal onClose={onClose} onLogout={onLogout} />);

    await waitFor(() => {
      expect(usageCalls(), '切了 DAO 却没有重新取用量 —— 界面继续显示的是**上一个 DAO** 的消耗，'
        + '而界面上没有任何东西提示这一点。依赖里只有 `loggedIn`，切 DAO 不翻转它。').toBeGreaterThan(before);
    });
  });

  it('反向：session 不变时**不得**重复取（别把修复做成每次渲染都打一次）', async () => {
    // 同一个 daoId 一直是 'dao-a'，但**每次调用都返回新对象**（与真 hook 一致）
    const { rerender } = renderWithDao(() => 'dao-a');
    await waitFor(() => expect(usageCalls()).toBeGreaterThan(0));
    const before = usageCalls();

    rerender(<MemberBenefitsModal onClose={onClose} onLogout={onLogout} />);
    rerender(<MemberBenefitsModal onClose={onClose} onLogout={onLogout} />);

    expect(usageCalls(), 'daoId 没变却重复取数 —— 依赖数组放进去的值必须是稳定的原始值，'
      + '放 `session` 对象会让 effect 每次渲染都打一次。').toBe(before);
  });

  it('切换周期会重新取用量', async () => {
    setup();
    await waitFor(() => expect(usageCalls()).toBeGreaterThan(0));
    const before = usageCalls();
    fireEvent.click(screen.getByRole('button', { name: '本月' }));
    await waitFor(() => expect(usageCalls()).toBeGreaterThan(before));
  });
});

describe('搬来自 AccountTab：刷新与告警', () => {
  it('「刷新」真的重取余额与用量（否则「加载失败，点刷新重试」是一句空话）', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    setup({ sessionOverrides: { refresh } });
    await waitFor(() => expect(usageCalls0()).toBeGreaterThan(0));
    const before = usageCalls0();
    fireEvent.click(screen.getByTestId('memberbenefits-refresh'));
    await waitFor(() => expect(usageCalls0(), '点了「刷新」却没重新取数').toBeGreaterThan(before));
    expect(refresh).toHaveBeenCalled();
  });

  it('⚠️ available=null（读不到）→ 不得弹任何「用完了」告警', async () => {
    const { container } = setup({ balance: { ...BALANCE, available: null } });
    await waitFor(() => expect(container.textContent).toContain('剩余算力'));
    expect(container.textContent, '把「读不到」说成「用完了」，用户会去续期/换 Key，而问题在读数')
      .not.toContain('算力已用完');
  });

  it('反向：available 真的是 0 时那条告警**必须**照常出现（别把修复做成永不报警）', async () => {
    const { container } = setup({
      balance: { ...BALANCE, available: 0, items: [ { title: '注册赠送', status: 'exhausted', scope: 'global', remaining: {}, expiresAt: null } ] },
    });
    await waitFor(() => expect(container.textContent).toContain('算力已用完'));
  });
});

/** 取 usage thunk 的调用次数（放在 describe 外也能用）。 */
function usageCalls0(): number {
  return mockDispatch.mock.calls.filter((c: any[]) => c[0]?.__thunk === 'usage').length;
}

/* ── 2026-10-16：失败的具体原因要真的显示在用户中心里 ──────────────────────
 *
 * 这正是用户在图 1 里看到的那块 UI。事故当天它显示的是
 *   「余额获取失败：无法读取算力余额」
 * —— 一句兜底。真因（响应不是合法 JSON ⇒ 服务端返回了 HTML 兜底页）
 * 由 thunk 如实记进了 `balanceError`，而**没有任何组件读它**。
 *
 * ⚠️ 本组之所以能钉住接线：`useSelector` 桩写作
 *   `selector(mockUseSelector())` —— 组件传的 selector **真的会执行**。
 *   如果哪天有人把它改成 `mockReturnValue({officialGateway: …})`
 *   直接返回对象，selector 就被绕过去了，本组会跟着一起失效。
 *   ⇒ 那属于「量具被换成替身」，改的时候必须连本注释一起看。
 */
describe('2026-10-16 余额失败的具体原因要显示在用户中心', () => {
  it('⚠️ 显示具体原因，而不是「无法读取算力余额」那句兜底', () => {
    setup({
      balance: null,
      status: 'error',
      error: '无法读取算力余额',
      balanceError: '账号服务响应不是合法 JSON（Unexpected token < in JSON）',
    });
    const note = screen.getByTestId('memberbenefits-gateway-note');
    expect(note).toHaveTextContent('余额读取失败');
    expect(note).toHaveTextContent('账号服务响应不是合法 JSON');
  });

  it('没有具体原因时退回兜底文案（不许显示成空白）', () => {
    setup({ balance: null, status: 'error', error: '无法读取算力余额' });
    const note = screen.getByTestId('memberbenefits-gateway-note');
    expect(note).toHaveTextContent('无法读取算力余额');
  });
});
