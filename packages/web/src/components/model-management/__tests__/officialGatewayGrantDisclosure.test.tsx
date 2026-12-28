/**
 * plan 065 Δ169 —— 赠送的**起点**必须被告知，而两个承诺文案把平台口径写死了。
 *
 * ── 缺陷（先于守卫存在） ──────────────────────────────────────────────
 *   两处向用户**承诺**赠送的地方都只说「赠送 100 万算力」：
 *     · `OnboardingWizard.tsx:486`「注册即赠 100 万算力，不用准备 API Key…」
 *     · `OfficialGatewaySwitch.tsx` 登录 CTA「登录 DDN 账号即可使用官方算力，
 *       新账号还赠送 100 万算力。」
 *   而服务端那两个数字**都是环境变量**（`config/config.default.js` 的 freeGift）：
 *     · `ENTITLEMENT_FREE_GIFT_TOKENS`        默认 1000000（**额度数量**）
 *     · `ENTITLEMENT_FREE_GIFT_VALIDITY_DAYS` 默认 7      （**有效期**）
 *   ⇒ 两个独立的谎报：
 *     ① **数量写死**：运营把额度改成 50 万，客户端仍然说「100 万」。
 *     ② **有效期只字未提**：而 Δ167 刚让界面在到期时明确说「额度已过期」——
 *        **到期被告知了，起点没被告知**。用户被承诺 100 万，却从不知道有个期限，
 *        到期那一刻像平台把东西收走了。
 *
 * ── 为什么不能简单硬编码「7 天」 ──────────────────────────────────────
 *   Δ167 刚立过一条判据：**判据只读服务端给的字段，不在客户端重算/写死口径**
 *   （否则两仓独立发版 + 运营改 env 之后必然漂）。把 7 写进文案正是同一种漂移。
 *
 * ── 修法：登录之后把「承诺」换成「事实」 ──────────────────────────────
 *   用户刚注册完，登录 CTA 就消失了 —— 于是**没有任何界面**在登录后告诉他
 *   「你有多少、什么时候到期」。⇒ 开关在 `loggedIn && !isOn` 时**取一次**余额
 *   （**不是轮询**：那 60 秒轮询的理由是「只有开启才用得到算力」，
 *   而这里要回答的是「我刚拿到的东西什么时候没了」，是另一件事），
 *   然后显示**真实**的「还剩 X · 有效期至 Y / 已到期」。
 *
 *   ⚠️ 能显示「还剩多少」而**显示不出「原本给了多少」** ——
 *   `/v1/balance` 只给 `available`（可用）与 `items[].remaining`（该项剩余），
 *   **没有「发放量」这个字段**。所以「还剩」是能说的，「赠送 100 万」不能从数据推。
 *   ⇒ 前者本文件钉住；后者（暴露活动口径给未登录客户端）**登记**为待决策，
 *     因为那是一个**协议与产品面**的决定（要不要在登录前暴露活动配置）。
 *
 * ── ⚠️ 本文件一半是**静态渲染**、一半要验 **effect** ────────────────────
 *   同一个文件的 `OfficialGatewaySwitch.test.tsx` 用 `renderToStaticMarkup`
 *   做 SSR ⇒ **useEffect 根本不跑**。所以：
 *     · 「登录后显示真实额度」钉在那个文件里（预置 store 的 balance）
 *     · 「什么时候去取」钉在这里（必须用 DOM 渲染）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import React, { createElement } from 'react';

const fetchBalance = vi.fn();
const syncCatalog = vi.fn();
const ensureEntry = vi.fn();

vi.mock('../../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../../services/store', () => ({
  localStore: { getItem: vi.fn(async () => ({})), setItem: vi.fn() },
}));
vi.mock('../../../services/ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://ddn.test',
  getDdnHubAuthToken: () => 'tok',
}));
/**
 * ⭐ RTK 的 `addCase` 要求传入的 thunk **带 `.pending/.fulfilled/.rejected`** ——
 *   第一版 mock 只给了函数，于是 `officialGatewaySlice` 的 extraReducers 在
 *   `configureStore` 时就抛 `Cannot read properties of undefined (reading 'type')`，
 *   6 条用例全部变成**套件级**失败（读起来像「全红」，实际是夹具崩了）。
 */
function fakeThunk(spy: (arg?: any) => void, type: string, payload: any) {
  const fn: any = (arg?: any) => {
    spy(arg);
    return { type: `${type}/fulfilled`, payload, __thunk: type };
  };
  fn.pending = `${type}/pending`;
  fn.fulfilled = `${type}/fulfilled`;
  fn.rejected = `${type}/rejected`;
  fn.type = type;
  return fn;
}

vi.mock('../../../store/officialGatewayThunks', () => ({
  fetchOfficialGatewayBalance: fakeThunk(
    arg => fetchBalance(arg), 'officialGateway/fetchBalance', null,
  ),
  syncOfficialGatewayCatalog: fakeThunk(
    () => syncCatalog(), 'officialGateway/syncCatalog', { ok: true, models: 0 },
  ),
  ensureOfficialGatewayEntry: fakeThunk(
    () => ensureEntry(), 'officialGateway/ensureEntry', { entryId: 'x', created: false },
  ),
  setOfficialGatewayEnabled: fakeThunk(
    () => undefined, 'officialGateway/setEnabled', { enabled: true, changed: 0 },
  ),
}));

let mockLoggedIn = false;
vi.mock('../../../hooks/useDdnHubAccountSession', () => ({
  useDdnHubAccountSession: () => ({
    session: mockLoggedIn ? { displayName: 'Tester' } : null,
    loggedIn: mockLoggedIn,
    loading: false,
    login: vi.fn(),
    refresh: vi.fn(),
    loginError: null,
  }),
}));

import { OfficialGatewaySwitch } from '../OfficialGatewaySwitch';
import modelReducer from '../../../store/modelSlice';
import employeeReducer from '../../../store/slices/employee.slice';
import officialGatewayReducer from '../../../store/officialGatewaySlice';
import { OFFICIAL_GATEWAY_ENTRY_ID, buildOfficialGatewayEntry } from '../../../services/llm';

const ENTRY = buildOfficialGatewayEntry([]);

function makeStore(opts: { on?: boolean; balance?: any } = {}) {
  return configureStore({
    reducer: { model: modelReducer, employee: employeeReducer, officialGateway: officialGatewayReducer },
    preloadedState: {
      model: {
        entries: [{ ...ENTRY, id: OFFICIAL_GATEWAY_ENTRY_ID, enabled: true }],
        activeModelIds: {
          llm: opts.on ? OFFICIAL_GATEWAY_ENTRY_ID : 'api-llm-deepseek-1',
          stt: null, tts: null, vision: null, image: null,
        },
        activeModelByCapability: {},
        validationStatus: {},
      },
      employee: { items: [ { id: 'e0' }, { id: 'e1' } ] },
      officialGateway: {
        balance: opts.balance ?? null,
        status: opts.balance ? 'ready' : 'idle',
        error: null,
        syncReason: null,
      },
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });
}

const GIFT = {
  available: 1000000,
  nextExpiry: '2026-10-08T00:00:00.000Z',
  dailyCap: null,
  dailyUsed: null,
  items: [ {
    title: '注册赠送算力', status: 'active', scope: 'global',
    remaining: { tokens: 1000000 }, expiresAt: '2026-10-08T00:00:00.000Z',
  } ],
};

describe('Δ169 登录后必须告诉用户他刚拿到的东西什么时候没了', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoggedIn = true;
  });

  it('⚠️ 破坏点：登录且开关关闭时，必须显示真实额度与到期日', async () => {
    const store = makeStore({ on: false, balance: GIFT });
    const { container } = render(
      createElement(Provider, { store }, createElement(OfficialGatewaySwitch, {} as any)),
    );
    await waitFor(() => expect(container.textContent).toContain('100万'));
    expect(
      container.textContent,
      '登录后开关是关的，而界面只说「当前使用你自己的 API Key」—— '
      + '用户刚注册、刚拿到赠送，却没有任何地方告诉他它什么时候到期。'
      + '承诺在登录 CTA 上说过一次，登录完那句话就消失了。',
    ).toContain('有效期至');
  });

  it('⚠️ 已到期时不得说「有效期至」（那是把过期说成还有效）', async () => {
    const store = makeStore({
      on: false,
      balance: {
        ...GIFT,
        available: 0,
        nextExpiry: null,
        items: [ { ...GIFT.items[0], status: 'expired', remaining: { tokens: 0 } } ],
      },
    });
    const { container } = render(
      createElement(Provider, { store }, createElement(OfficialGatewaySwitch, {} as any)),
    );
    await waitFor(() => expect(container.textContent).toContain('已到期'));
    expect(container.textContent, '过期的额度不许出现「有效期至」').not.toContain('有效期至');
  });

  it('反向：读不到时不得编一个到期日出来', async () => {
    const store = makeStore({ on: false, balance: { ...GIFT, available: null, nextExpiry: null } });
    const { container } = render(
      createElement(Provider, { store }, createElement(OfficialGatewaySwitch, {} as any)),
    );
    await waitFor(() => expect(container.textContent).toContain('剩余算力'));
    expect(container.textContent).toContain('—');
    // 到期日读不到就是读不到 —— 不许用「7 天」之类的常量顶上。
    expect(container.textContent, '读不到到期日时编了一个').not.toMatch(/有效期至/);
  });

  /* ── 取数时机 ────────────────────────────────────────────────────────────
   *
   * 为什么要单独钉：那个 SSR 文件**验不到 effect**。
   * 而这里的判据是「**登录后**取一次」，不是「开启后轮询」——
   * 两者理由不同：轮询是为了扣减可见，而这一取是为了回答
   * 「我刚拿到的东西什么时候没了」，那时开关还没开。
   */
  it('登录且开关关闭时必须去取一次余额', async () => {
    const store = makeStore({ on: false });
    render(createElement(Provider, { store }, createElement(OfficialGatewaySwitch, {} as any)));
    await waitFor(() => expect(fetchBalance).toHaveBeenCalled());
  });

  it('反向：没登录时不得去取（没有凭证，取了也拿不到）', async () => {
    mockLoggedIn = false;
    const store = makeStore({ on: false });
    render(createElement(Provider, { store }, createElement(OfficialGatewaySwitch, {} as any)));
    await new Promise(r => setTimeout(r, 20));
    expect(fetchBalance).not.toHaveBeenCalled();
  });

  it('反向：已开启时不得因为本条再取一次（开启路径有自己的轮询）', async () => {
    const store = makeStore({ on: true, balance: GIFT });
    render(createElement(Provider, { store }, createElement(OfficialGatewaySwitch, {} as any)));
    await new Promise(r => setTimeout(r, 20));
    // 开启时的取数由**另一个** effect 负责；本条只钉「关闭时也别重复取」
    expect(fetchBalance.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
