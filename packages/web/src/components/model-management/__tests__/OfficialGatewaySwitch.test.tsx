/**
 * OfficialGatewaySwitch — 「一次设置全部切换」总开关的 UI 契约。
 *
 * E-1 让首启向导直接内嵌这个组件（plan 065 Δ21），所以这里除了开关本身，
 * 还要钉住「没登录时必须看得见登录入口」—— 官方算力是注册即赠的主路径，
 * 登录按钮藏起来等于把主路径堵死。
 */
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { createElement } from 'react';

vi.mock('../../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../../services/store', () => ({
  localStore: { getItem: vi.fn(async () => ({})), setItem: vi.fn() },
}));
vi.mock('../../../services/ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://ddn.test',
  getDdnHubAuthToken: () => 'tok',
}));

const loginMock = vi.fn();
let mockLoggedIn = false;
vi.mock('../../../hooks/useDdnHubAccountSession', () => ({
  useDdnHubAccountSession: () => ({
    session: mockLoggedIn ? { displayName: 'Tester' } : null,
    loggedIn: mockLoggedIn,
    loading: false,
    login: loginMock,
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

function makeStore(opts: {
  on?: boolean;
  ready?: boolean;
  syncReason?: string | null;
  balance?: any;
  employeeCount?: number;
  /** Δ168：`balance` 为 null 时默认是 'idle'（从没取过）——
   *  **取数失败**是另一个状态（'error'），夹具必须能分别表达这两个，
   *  否则「失败被说成读取中」这件事在测试里根本构造不出来。 */
  status?: 'idle' | 'loading' | 'ready' | 'error';
  error?: string | null;
  /**
   * 2026-10-16：thunk 记下的**具体原因**（网络 / HTTP / 响应不是合法 JSON）。
   * ⚠️ 这个字段必须能被夹具表达，否则「组件到底读的是 `error` 还是
   *   `balanceError`」这件事在测试里**构造不出来** ——
   *   而那正是本次事故的全部（两条路径都存在、都能测，
   *   但只有 `pickBalanceError` 的单测被写了，接线没人管）。
   */
  balanceError?: string | null;
} = {}) {
  const ready = opts.ready ?? true;
  return configureStore({
    reducer: { model: modelReducer, employee: employeeReducer, officialGateway: officialGatewayReducer },
    preloadedState: {
      model: {
        entries: ready ? [{ ...ENTRY, id: OFFICIAL_GATEWAY_ENTRY_ID, enabled: true }] : [],
        activeModelIds: {
          llm: opts.on ? OFFICIAL_GATEWAY_ENTRY_ID : 'api-llm-deepseek-1',
          stt: null, tts: null, vision: null, image: null,
        },
        activeModelByCapability: {},
        validationStatus: {},
      },
      employee: {
        items: Array.from({ length: opts.employeeCount ?? 2 }, (_, i) => ({ id: `e${i}` })),
      },
      officialGateway: {
        balance: opts.balance ?? null,
        status: opts.status ?? (opts.balance ? 'ready' : 'idle'),
        error: opts.error ?? null,
        balanceError: opts.balanceError ?? null,
        syncReason: opts.syncReason ?? null,
      },
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });
}

function render(store: any, props: any = {}) {
  return renderToStaticMarkup(
    createElement(Provider, { store }, createElement(OfficialGatewaySwitch, props)),
  );
}

describe('OfficialGatewaySwitch — login gate', () => {
  it('offers a login action when signed out, and refuses to let the toggle be flipped', () => {
    mockLoggedIn = false;
    const html = render(makeStore());

    expect(html).toContain('登录 / 注册');
    expect(html).toContain('100 万算力');
    expect(html).toContain('disabled');
  });

  it('drops the login action once signed in', () => {
    mockLoggedIn = true;
    const html = render(makeStore());

    expect(html).not.toContain('登录 / 注册');
    expect(html).toContain('当前使用你自己的 API Key');
  });

  it('tells a signed-out user their own API Key still works — no dead end', () => {
    mockLoggedIn = false;
    const html = render(makeStore());
    expect(html).toContain('也可以继续用你自己的 API Key');
  });
});

describe('OfficialGatewaySwitch — platform-side failures', () => {
  it('blames the platform, not the user, when the allowlist is not configured', () => {
    // The most damaging mislabel here would be telling a correctly-configured
    // user to go fix their own setup.
    mockLoggedIn = true;
    const html = render(makeStore({ syncReason: 'gateway-unavailable' }));

    expect(html).toContain('平台侧问题');
    expect(html).toContain('你的设置正常');
  });

  it('does not blame the platform for a plain signed-out state', () => {
    mockLoggedIn = false;
    const html = render(makeStore({ syncReason: 'no-api-key' }));
    expect(html).not.toContain('平台侧问题');
  });
});

describe('OfficialGatewaySwitch — on state', () => {
  it('shows remaining quota from the server ledger, never a client-side guess', () => {
    mockLoggedIn = true;
    const html = render(makeStore({
      on: true,
      balance: { available: 1_000_000, nextExpiry: null, dailyCap: null, dailyUsed: null, items: [] },
    }));

    expect(html).toContain('1,000,000');
    expect(html).toContain('算力');
  });

  it('says "reading" instead of inventing a number when the balance is unknown', () => {
    mockLoggedIn = true;
    const html = render(makeStore({ on: true, balance: null }));

    expect(html).toContain('算力余额读取中');
    expect(html).not.toContain('NaN');
  });

  it('mentions how many employees stay untouched when it is off', () => {
    mockLoggedIn = true;
    const html = render(makeStore({ on: false, employeeCount: 3 }));
    expect(html).toContain('3 个 AI 员工');
  });
});

describe('OfficialGatewaySwitch — variant', () => {
  it('drops the card chrome in embedded mode (the outer container owns it)', () => {
    mockLoggedIn = true;
    const embedded = render(makeStore(), { variant: 'embedded' });
    const card = render(makeStore(), { variant: 'card' });

    expect(embedded).not.toContain('rounded-lg bg-claude-surface border border-claude-border');
    expect(card).toContain('rounded-lg bg-claude-surface border border-claude-border');
  });

  it('does not repeat the section title in embedded mode — the wizard labels it', () => {
    mockLoggedIn = true;
    const embedded = render(makeStore(), { variant: 'embedded' });

    // The <h3> goes away; the checkbox's aria-label must NOT — in embedded
    // mode it is the only accessible name the toggle has.
    expect(embedded).not.toContain('<h3');
    expect(embedded).toContain('aria-label="使用亿检链官方算力"');
    // The explanation itself stays: the user still needs to know what the
    // toggle does before flipping it.
    expect(embedded).toContain('不用再配置自己的 API Key');
  });

});


/* ── plan 065 Δ168：把「取数失败」说成「读取中」+「不影响使用」是两句谎报 ──
 *
 * ── 缺陷（先于守卫存在） ──────────────────────────────────────────
 *   开关是 `state.officialGateway.balance` 的**第三个消费方**，
 *   而它**只读 balance，不读 `status` 也不读 `error`**
 *   （AccountTab 两个都读、药丸读 status）⇒ 于是：
 *
 *     {isOn && !balance && <p>算力余额读取中…（不影响使用）</p>}
 *
 *   这一句在 `status === 'error'` 时也照出，而它有两处不对：
 *     ① 「读取中」—— **没有请求在飞**。请求已经失败了。
 *        用户会一直等一个不会来的数（与 Δ47/Δ70 治的病同一个）。
 *     ② 「不影响使用」—— 这是**保证**，而余额读不到恰恰可能意味着
 *        服务端额度为 0，下一句话就会被 `402` 拒。
 *        读数失败与「能不能用」是同一件事的两面。
 *
 * ── 为什么第一版没抓到 ──────────────────────────────────────────
 *   `balanceUnknownRendering.test.tsx` 钉的是开关的**字段级** null
 *   （`available` / `dailyUsed` 为 null 时不许崩、不许显示 0），
 *   而 `balance: null`（**整个对象**缺失）那一支当时没有任何渲染用例。
 *   ⭐ 这与 Δ167 那两条被打破的守卫同族：**钉了字段，没钉对象**。
 */
describe('Δ168 取数失败不许说成「读取中」', () => {
  it('⚠️ 破坏点：status=error → 必须说「读取失败」，且**不许**说「读取中」', () => {
    mockLoggedIn = true;
    const html = render(makeStore({
      on: true, balance: null, status: 'error', error: 'Gateway 500',
    }));
    expect(
      html,
      '取数失败被说成「读取中」—— 用户会一直等一个不会来的数',
    ).not.toContain('读取中');
    expect(html, '失败要说出来').toContain('余额读取失败');
    // ⭐ 而那句「不影响使用」是本条最有害的半句：它是一个**保证**，
    //   而余额读不到可能正意味着服务端额度为 0、下一句话就会被 402 拒。
    expect(
      html,
      '「不影响使用」是谎报：余额读不到时能不能用恰恰是未知的，'
      + '服务端可能直接 402 拒掉下一句话',
    ).not.toContain('不影响使用');
  });

  it('反向：status=loading 仍然说「读取中」（别把修复做成永不显示进度）', () => {
    mockLoggedIn = true;
    const html = render(makeStore({ on: true, balance: null, status: 'loading' }));
    expect(html).toContain('读取中');
    expect(html).not.toContain('余额读取失败');
  });

  /* ⭐ 这一条是**变异 M19 逼出来的**：我最初只在上面的 error 用例里断言
   *   「不影响使用」不得出现，于是把那句话**加回加载分支**的变异跑 0 绿 ——
   *   守卫太窄，量具被自己的假设骗了。
   *
   *   而那句话在**加载分支**同样有害：读数还没到，此刻「能不能用」是
   *   **未知的**，而「不影响使用」是一个**保证**。用户读到它就会放心继续用，
   *   然后被 402 打脸。
   *   ⇒ 断言必须覆盖**全组件**，而不是「我认为它会出现在哪个分支」。 */
  it('⚠️ 「不影响使用」整个组件都不许出现（它是一个无法验证的保证）', () => {
    for (const st of [ 'idle', 'loading', 'error' ] as const) {
      mockLoggedIn = true;
      const html = render(makeStore({ on: true, balance: null, status: st, error: 'x' }));
      expect(
        html,
        `status=${st} 时出现了「不影响使用」—— 余额读不到/读失败时能不能用`
        + '恰恰是未知的，而服务端可能直接 402 拒掉下一句话',
      ).not.toContain('不影响使用');
    }
  });

  it('反向：status=idle（从没取过）仍然说「读取中」', () => {
    mockLoggedIn = true;
    // 既有那条 `says "reading" instead of inventing a number` 就是这一格
    const html = render(makeStore({ on: true, balance: null, status: 'idle' }));
    expect(html).toContain('读取中');
  });
});

/* ── 2026-10-18：Δ275 那条「官方算力不透传工具」必须**已经不在**了 ──────────
 *
 * ── 这次为什么是**反向**断言 ──────────────────────────────────────
 *   Δ275 立这条守卫时，它是对的：服务端 `openaiCompat.toInternalRequest`
 *   把客户端的 `tools` 整个丢掉，官方算力这条链路上模型一次工具都拿不到。
 *   当时的纪律是「已知的能力缺口必须当场可见」。
 *
 *   现在网关链路**透传工具**了 ⇒ 那句话描述的事实已经不成立。
 *   留着它的危害不是「过时」，是**误导**：一个能力完好的员工会被显示成
 *   「不能读写文件、跑命令或调用 MCP」，用户据此去关开关、换自己的 Key ——
 *   一次纯粹的自伤，而且没有任何报错能告诉他这是句假话。
 *
 *   ⭐ 判据不是「我们当初为什么加上它」，而是「它现在还成立吗」——
 *   同一句话在缺口存在时是义务，在缺口被补上后是谎报。
 */
describe('2026-10-18 过期告警必须撤掉：官方算力已透传工具', () => {
  const STALE = '暂不透传工具';

  it('⚠️ 破坏点：开关开着、员工存在时**不许**再说「不透传工具」', () => {
    mockLoggedIn = true;
    // 刻意用「最该说」的那组夹具：已开启 + 有员工 + 已就绪。
    const html = render(makeStore({ on: true, employeeCount: 3, balance: null, status: 'ready' }));
    expect(
      html,
      '网关链路已经透传工具，而开关仍在说「员工会退回纯对话」⇒ '
      + '用户会把一个完好的员工当成坏掉的，据此关掉官方算力、换自己的 Key。',
    ).not.toContain(STALE);
    expect(html, '整段也要走，包括「请关掉本开关切回你自己的 API Key」那句').not.toContain('切回你自己的 API Key');
  });

  it('反向对照：其余状态行仍照常渲染（别把修复做成「整块状态区没了」）', () => {
    mockLoggedIn = true;
    const html = render(makeStore({ on: true, employeeCount: 3, balance: null, status: 'ready' }));
    expect(html, '「已开启」必须还在').toContain('已开启');
    expect(html, '余额读取中必须还在').toContain('算力余额读取中');
  });

  it('不制造新的谎报：也不许反过来承诺工具能力（那是无法验证的保证）', () => {
    mockLoggedIn = true;
    const html = render(makeStore({ on: true, employeeCount: 3, balance: null, status: 'ready' }));
    for (const forbidden of [ '支持工具', '工具可用', '完整能力', '不影响使用' ]) {
      expect(html, `出现了无法验证的保证「${forbidden}」`).not.toContain(forbidden);
    }
  });
});

/* ── plan 065 Δ167.3 的收尾：开关是第三个出口，必须说同一句话 ──────────
 *
 *   Δ167 把「用完 / 过期 / 从来没有」分开了，但只接了两个出口
 *   （药丸 + 我的权益）。开关这一处仍只显示「剩余 0 算力」——
 *   那不是谎报（0 是真的），但**它与另两个出口不一致**：
 *   药丸说「额度已过期」、权益页说「额度已到期」、开关什么都不说。
 *   ⇒ 用**同一个** `quotaShortfallKind`，不给它单独写一套判断。
 */
describe('Δ168 开关的额度归因必须与另两个出口一致', () => {
  const bal = (items: any[]) => ({
    available: 0, nextExpiry: null, dailyCap: null, dailyUsed: null, items,
  });

  it('⚠️ 有 expired 条目时开关也必须说「过期」', () => {
    mockLoggedIn = true;
    const html = render(makeStore({
      on: true,
      balance: bal([ {
        title: '新用户赠送 100 万算力', status: 'expired', scope: 'global',
        remaining: { tokens: 0 }, expiresAt: '2026-09-20T00:00:00.000Z',
      } ]),
    }));
    expect(
      html,
      '开关什么都不说 ⇒ 用户在这里看到「剩余 0 算力」，去别处看到「额度已过期」，'
      + '只会认为其中一个是 bug',
    ).toContain('过期');
  });

  it('反向：真用完时仍然是「算力已用完」', () => {
    mockLoggedIn = true;
    const html = render(makeStore({
      on: true,
      balance: bal([ {
        title: '充值包', status: 'exhausted', scope: 'global',
        remaining: { tokens: 0 }, expiresAt: null,
      } ]),
    }));
    expect(html).toContain('算力已用完');
  });

  it('反向：没有任何条目时不得说「已用完」', () => {
    mockLoggedIn = true;
    const html = render(makeStore({ on: true, balance: bal([]) }));
    expect(html, '从来没有额度却被说成用完了').not.toContain('算力已用完');
    expect(html).toContain('暂无可用算力');
  });
  // ── Δ175：syncReason 能到达的 reason，必须**都有**一句人话 ──────────────
  //
  // `syncReason` 的类型是 `LlmSetupReason | null`（14 个值），而组件只写了
  // 3 条分支。缺陷 A 修好之后 `account-disabled` 能到达这儿 —— 而这儿没分支。
  it('⚠️ 破坏点：账号被停用时必须说出「被停用」，不得静默', () => {
    // `GATEWAY_BUBBLE_COPY['account-disabled']` 是 Δ143 专门为它写的，
    // 写好了却没有任何界面读它。
    mockLoggedIn = true;
    const html = render(makeStore({ syncReason: 'account-disabled' }));
    expect(html).toContain('已被停用');
  });

  it('⚠️ 破坏点：已登录但凭证失效时必须说「凭证」，而不是什么都不说', () => {
    // 常见触发：`loggedIn === true` 但 token 被吊销/过期
    // （Δ68 查实它们都被收敛成 `invalid_api_key`）。
    // 组件已有的 `!loggedIn` 分支覆盖不了这一格 —— 用户**确实**登录着。
    mockLoggedIn = true;
    const html = render(makeStore({ syncReason: 'no-api-key' }));
    expect(html).toContain('凭证');
  });

  it('⚠️ 反向对照：这三个既有分支不得被上面两条吃掉', () => {
    mockLoggedIn = true;
    const unavail = render(makeStore({ syncReason: 'gateway-unavailable' }));
    expect(unavail).toContain('平台侧问题');
    const rollout = render(makeStore({ syncReason: 'gateway-not-in-rollout' }));
    expect(rollout).toContain('你的组织还没开放官方算力');
    const notAllowed = render(makeStore({ syncReason: 'model-not-allowed' }));
    expect(notAllowed).toContain('不在官方算力支持的范围内');
  });
  // ── Δ176：两处修复的**交互**必须钉住 ──────────────────────────────────
  //
  // Δ175 给 `syncReason === 'no-api-key'` 加了「凭证无效或已过期」那条分支；
  // Δ176 让「无 token」这个失败**真的**产出 `no-api-key`。
  //
  // ⭐ 两者相乘的后果：登出用户会看到「访问凭证无效或已过期，请重新登录」——
  //   而他根本没登录过。**这正是那条分支的 `loggedIn &&` 门在挡着。**
  //   删掉那个门控（改动只有 4 个字符）就会立刻退化成对登出用户的误导。
  it('⚠️ 破坏点：登出状态不得显示「凭证无效」（Δ176 之后这条 reason 会真的出现）', () => {
    mockLoggedIn = false;
    const html = render(makeStore({ syncReason: 'no-api-key' }));
    expect(html).not.toContain('凭证');
    // 登出用户该看到的是登录入口，不是凭证问题。
    expect(html).toContain('登录 / 注册');
  });

  it('⚠️ 破坏点：登出 + 账号被停用也不得说「已被停用」', () => {
    // 停用是**平台做了个决定**，它只有在用户确实登录着的时候才可能成立；
    // 登出时看到「该账号已被停用」是纯误导。
    mockLoggedIn = false;
    const html = render(makeStore({ syncReason: 'account-disabled' }));
    expect(html).not.toContain('已被停用');
  });
});

/* ── 2026-10-16：具体失败原因必须真的显示出来 ──────────────────────────────
 *
 * ── 事故 ────────────────────────────────────────────────────────────────
 *   用户报「算力余额获取失败」，界面只给
 *   「余额读取失败：无法读取算力余额」——一句查不出问题的兜底。
 *
 *   真因不是「原因没取到」，而是「取到了没人显示」：
 *   thunk 的 `recordBalanceError()` 把「网络异常 / HTTP 状态码 /
 *   响应不是合法 JSON」都写进了 `state.balanceError`，
 *   而本组件读的是 `state.officialGateway.error`（那个兜底）。
 *   `balanceError` 在整个客户端**零消费者**。
 *
 * ── 为什么下面这两条不能省 ────────────────────────────────────────────────
 *   `pickBalanceError.test.ts` 把那个 helper 测得很细，但**组件有没有用它**
 *   不在那个文件的射程内。实测：把本文件对应的实现改回 `.error`，
 *   `pickBalanceError` 的 7 条用例**照样全绿**。
 *   ⇒ 纯函数测试证明不了**接线**，而这次事故恰恰就是接线没做。
 *   所以这里钉的是「渲染出来的 HTML 里有没有那句话」。
 */
describe('2026-10-16 余额失败的具体原因要显示出来', () => {
  it('⚠️ 有具体原因时，界面显示的是它而不是兜底文案', () => {
    mockLoggedIn = true;
    const html = render(makeStore({
      on: true,
      balance: null,
      status: 'error',
      error: '无法读取算力余额',
      balanceError: '账号服务响应不是合法 JSON（Unexpected token < in JSON）',
    }));
    expect(
      html,
      '具体原因没显示 —— 这正是 2026-10-16 用户报「不知道到底怎么回事」的直接原因',
    ).toContain('账号服务响应不是合法 JSON');
  });

  // 反向用例：防止「具体原因」被悄悄降级回兜底。
  // 上面那条在实现改回 `.error` 时会红；这条保证**兜底文案本身**
  // 仍然可用（没有具体原因时不许显示成空白）。
  it('没有具体原因时退回兜底文案（不许变成空白）', () => {
    mockLoggedIn = true;
    const html = render(makeStore({
      on: true,
      balance: null,
      status: 'error',
      error: '无法读取算力余额',
      balanceError: null,
    }));
    expect(html).toContain('余额读取失败');
    expect(html).toContain('无法读取算力余额');
  });
});
