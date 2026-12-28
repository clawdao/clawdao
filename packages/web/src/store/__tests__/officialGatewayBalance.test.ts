/**
 * `GET /v1/balance` response-mapping contract.
 *
 * Why this test exists. The pill's whole job is to show an accurate number.
 * When the client's parse drifts from the server's response shape, nothing
 * throws — you just get `NaN 算力` on screen, or a pill that claims
 * "unlimited" while the gateway is already refusing requests. That is the
 * R-2 trust failure plan 065 is explicitly trying to prevent.
 *
 * The fixture below is copied field-for-field from ddn-hub
 * `server/app/controller/ai/openaiCompat.js → balance()`. If the server
 * changes its response, THIS test is what should fail.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

vi.mock('../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../services/store', () => ({
  localStore: { get: vi.fn(() => null), set: vi.fn() },
}));

import { fetchOfficialGatewayBalance } from '../officialGatewayThunks';
import modelReducer from '../modelSlice';
import { invoke } from '../../services/tauri';
import { stubAccountServiceViaFetch } from '../../test-utils/accountProxy';

const makeStore = () =>
  configureStore({
    reducer: { model: modelReducer },
    preloadedState: {
      model: {
        entries: [],
        activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
        activeModelByCapability: {},
        validationStatus: {},
      },
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });

/**
 * Verbatim shape from ddn-hub `balance()`.
 *
 * ⚠️⚠️ Δ158 修过一处：**`total` 原来是 `1000000`，而 `available.tokens` 是
 * `1005000`** —— 那是一个**服务端永远产不出的值**。
 * 服务端 `consumption._sumQuota` 就是 `Object.values(available).reduce((s,n)=>s+n,0)`，
 * 本夹具的 `available` 只有一个 `tokens` 键 ⇒ `total` **只能**等于 1005000。
 * `total` 比它唯一的组成部分还小，在数学上不可能。
 *
 * 为什么当时没被发现：
 *   ① **客户端从不读 `total`**（thunks / 药丸 / 账号页零引用，界面用
 *      `available` 与 `dailyCap`/`dailyUsed`）⇒ 没有任何断言碰它；
 *   ② 而夹具头注释写着「copied field-for-field」/「Verbatim」——
 *      **一个自称逐字复制、却含生产端产不出的值的夹具，比没有夹具更坏**：
 *      它让读的人以为「`total` 是另一个数」，
 *      而 D2 恰恰要求「credits/energy 与算力不互兑、不得跨币种当成算力」。
 *
 * ⇒ 本文件末尾新增一条**不变量断言**（见「`total` 只能是跨币种求和」），
 *   让这个值以后**漂不回**不可能的状态。
 */
const SERVER_RESPONSE = {
  object: 'clawdao.balance',
  available: { tokens: 1005000 },
  // ⚠️ 只能等于 1005000 —— 服务端是 `Object.values(available).reduce(...)`，
  //    而本夹具的 available 里只有 tokens 一个键。
  total: 1005000,
  nextExpiry: '2026-10-07T08:00:00.000Z',
  daily: { used: 12345, cap: 200000, remaining: 187655 },
  breakdown: [
    {
      title: 'ClawDao 注册赠送算力',
      status: 'active',
      expiresAt: '2026-10-07T08:00:00.000Z',
      remaining: { tokens: 1005000 },
      scope: 'global',
    },
  ],
};

const invokeMock = vi.mocked(invoke);

beforeEach(() => {
  globalThis.fetch = vi.fn();
  // ⭐ v1.0.34 / plan 119 —— 打账号服务的请求**不再**从渲染进程直发
  //   （那会被账号服务的 CORS 预检拦掉）⇒ 它们一律走 sidecar 代理
  //   ⇒ 这里把「代理」接回测试已有的 `fetch` 假身（测试正文不用改）。
  invokeMock.mockReset();
  stubAccountServiceViaFetch(invokeMock);
});

describe('fetchOfficialGatewayBalance — server response mapping', () => {
  it('reads `available.tokens` (an object, not a scalar)', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: true, status: 200, json: async () => SERVER_RESPONSE });

    const result = await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }),
    ).unwrap();

    // Regression guard: Number({ tokens: … }) is NaN.
    expect(result!.available).toBe(1005000);
    expect(Number.isNaN(result!.available)).toBe(false);
  });

  it('reads `nextExpiry` (not `expiresAt`)', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: true, status: 200, json: async () => SERVER_RESPONSE });

    const result = await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }),
    ).unwrap();

    expect(result!.nextExpiry).toBe('2026-10-07T08:00:00.000Z');
  });

  it('reads the NESTED daily block (used / cap), not flat dailyUsed / dailyCap', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: true, status: 200, json: async () => SERVER_RESPONSE });

    const result = await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }),
    ).unwrap();

    expect(result!.dailyUsed).toBe(12345);
    expect(result!.dailyCap).toBe(200000);
  });

  it('maps the daily RESET fields (resetsAt / dayBoundary / timezone)', async () => {
    // ⚠️ 这三个字段是 Δ60 加的。它们一旦没被映射过去，界面就退回到
    //   「只有 used/cap、不知道何时能用回来」—— 而界面上看不出退化，
    //   只是那一行不见了。
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ...SERVER_RESPONSE,
        daily: {
          used: 12345,
          cap: 200000,
          remaining: 187655,
          resetsAt: '2026-09-01T16:00:00.000Z',
          dayBoundary: '2026-09-01',
          timezone: 'Asia/Shanghai',
        },
      }),
    });

    const result = await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }),
    ).unwrap();

    expect(result!.dailyResetsAt).toBe('2026-09-01T16:00:00.000Z');
    expect(result!.dailyDayBoundary).toBe('2026-09-01');
    expect(result!.dailyTimezone).toBe('Asia/Shanghai');
  });

  it('leaves the reset fields null when the server does not send them (older gateway)', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: true, status: 200, json: async () => SERVER_RESPONSE });

    const result = await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }),
    ).unwrap();

    expect(result!.dailyResetsAt).toBeNull();
    expect(result!.dailyTimezone).toBeNull();
  });
  it('preserves the global-vs-dao scope flag on each item', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: true, status: 200, json: async () => SERVER_RESPONSE });

    const result = await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }),
    ).unwrap();

    expect(result!.items).toHaveLength(1);
    expect(result!.items[ 0 ].scope).toBe('global');
    expect(result!.items[ 0 ].title).toBe('ClawDao 注册赠送算力');
  });

  it('calls ${root}/v1/balance with a bearer token', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: true, status: 200, json: async () => SERVER_RESPONSE });

    await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: 'tok', baseUrl: 'https://x.test' }),
    ).unwrap();

    const [url, init] = (globalThis.fetch as any).mock.calls[ 0 ];
    expect(url).toBe('https://x.test/api/v1/balance');
    expect(init.headers.Authorization).toBe('Bearer tok');
  });

  it('degrades to null (not NaN, not a throw) on an error response', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    const result = await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }),
    ).unwrap();
    expect(result).toBeNull();
  });

  it('degrades to null on a network error', async () => {
    (globalThis.fetch as any).mockRejectedValue(new Error('ECONNRESET'));
    const result = await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }),
    ).unwrap();
    expect(result).toBeNull();
  });

  it('returns null without a network call when there is no token', async () => {
    const result = await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: null, baseUrl: 'https://x.test' }),
    ).unwrap();
    expect(result).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('tolerates a response with no daily block (daily cap disabled server-side)', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ...SERVER_RESPONSE, daily: null }),
    });

    const result = await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }),
    ).unwrap();

    expect(result!.dailyCap).toBeNull();
    expect(result!.dailyUsed).toBeNull();
    expect(result!.available).toBe(1005000);
  });

  // ── Δ96：数字口径必须**三处一致**，且不能被 `Number()` 的陷阱穿透 ──────────
  //
  // 修掉的是这个：`dailyCap: daily?.cap == null ? null : Number(daily.cap)`
  // 只挡 `null` / `undefined`，而 `Number` 有两个不设防的入口 ——
  //   `Number(true) === 1`   → `dailyCap: 1`   → 界面以为上限只有 1 Token
  //   `Number({})  === NaN`  → `dailyCap: NaN` → `NaN > 0` 为 false
  // 两者都**静默**：不抛错、不退化成可见的「读不到」。
  //
  // 为什么这条值得钉：客户端与服务端是**两个独立发版的仓**（Δ66），
  // `daily` 的形状漂移是**预期内**会发生的事，不是假想敌。
  describe('Δ96 数字字段只接受「能解释成有限数字」的值', () => {
    const withDaily = (cap: unknown, used: unknown) => ({
      ...SERVER_RESPONSE,
      daily: { used, cap, remaining: 0 },
    });

    const run = async (cap: unknown, used: unknown) => {
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => withDaily(cap, used),
      });
      return makeStore().dispatch(
        fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }),
      ).unwrap();
    };

    it('布尔值不是数字：dailyCap 不得变成 1', async () => {
      // `dailyCap = 1` 时，`dailyUsed / dailyCap >= 0.9` **几乎永远成立**
      // ⇒ 药丸永久琥珀。那是用一个错误的紧急信号回答一个正常状态。
      //
      // ⚠️ 守卫是**逐字段**的：`used` 传的是合法数字 5，就该原样是 5 ——
      //   一个坏字段不许连累它的邻居（这条断言自己写错过一次，
      //   第一次错在把 `5` 也断言成 null）。
      const r = await run(true, 5);
      expect(r!.dailyCap).toBeNull();
      expect(r!.dailyUsed).toBe(5);
    });

    it('对象 / 非数字字符串 / Infinity → null（而不是 NaN）', async () => {
      for (const bad of [{}, 'abc', Number.POSITIVE_INFINITY, [], 'NaN']) {
        const r = await run(bad, bad);
        // `expect(NaN).toBeNull()` 会红，这正是我们要的：
        // NaN 静默穿透才是缺陷，null 才是「读不到」。
        expect(r!.dailyCap, `daily.cap = ${JSON.stringify(bad)}`).toBeNull();
        expect(r!.dailyUsed, `daily.used = ${JSON.stringify(bad)}`).toBeNull();
      }
    });

    it('⚠️ 仍然接受**数字字符串** —— 这是有意的宽松，修过头会把它一起弄丢', async () => {
      // 跨发版期 JSON 里冒出 "200000" 是常态。静默变 0 比报错更糟，
      // 所以守卫只挡「无法解释成数字」的值，不挡能解释的。
      const r = await run('200000', '12345');
      expect(r!.dailyCap).toBe(200000);
      expect(r!.dailyUsed).toBe(12345);
    });

    it('真的是 0 仍然是 0（「读不到」与「读到 0」必须能区分）', async () => {
      const r = await run(0, 0);
      expect(r!.dailyCap).toBe(0);
      expect(r!.dailyUsed).toBe(0);
    });

    it('available 走的是同一套口径（不能只修 daily 的一半）', async () => {
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ ...SERVER_RESPONSE, available: { tokens: true } }),
      });
      const r = await makeStore().dispatch(
        fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }),
      ).unwrap();
      expect(r!.available).toBeNull();
    });
  });

  it('tolerates a fully drained account (available.tokens = 0)', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ...SERVER_RESPONSE, available: { tokens: 0 }, nextExpiry: null }),
    });

    const result = await makeStore().dispatch(
      fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }),
    ).unwrap();

    // 0 is a real state (quota spent) and must render as "0 算力", not null.
    expect(result!.available).toBe(0);
    expect(result!.nextExpiry).toBeNull();
  });

  /**
   * ⚠️⚠️ Δ158 —— 把「`total` 只能是跨币种求和」钉成不变量。
   *
   * 这条**不测客户端代码**（客户端根本不读 `total`），它测的是**夹具本身**：
   * 一份自称「逐字复制生产响应」的夹具，若含一个生产端产不出的值，
   * 就会把「`total` 是另一个数」这个错误理解传给每一个读它的人。
   *
   * ⭐ 为什么值得单独一条：修复前 `total < available.tokens`，
   *   而**没有任何既有断言碰 `total`** ⇒ 改与不改对测试结果**完全一样**。
   *   这正是「无断言字段上的谎言不会被任何回归发现」这一类。
   *
   * 服务端口径：`consumption._sumQuota = Object.values(q).reduce((s,n)=>s+n, 0)`
   * —— 跨币种求和，**仅供展示**（D2：credits/energy 与算力不互兑）。
   */
  describe('夹具必须是生产端真的产得出来的（Δ158）', () => {
    it('`total` 必须等于 `available` 各币种之和', () => {
      const sum = Object.values(SERVER_RESPONSE.available).reduce((s, n) => s + n, 0);
      // ⚠️⚠️ 第一版这里写的是 `expect(SERVER_RESPONSE.total, sum, '…')` ——
      //   vitest 的 `expect(actual, message)` 第二个参数是**消息**，
      //   而我又漏了 `.toBe()` ⇒ 那是一条**什么都不断言的空断言**，
      //   变异 M1 下它**照样绿**，只有另一条红了。
      //   ⇒ 「写了 expect」不等于「断言了」；缺 matcher 时它连跑都不跑。
      expect(
        SERVER_RESPONSE.total,
        '`total` 必须是 `available` 的跨币种求和 —— 服务端就是 `_sumQuota` 这么算的',
      ).toBe(sum);
    });

    it('只有一种币种时，`total` 必然等于 `available.tokens`', () => {
      // ⭐ 上面那条对多币种是**弱**断言（任何数都可能「等于某个和」）；
      //   这条在**单币种**下是**强**的：和只有一个值，不等就是错的。
      //   两者的区别正是「这条能不能抓住 1000000 那个错值」——
      //   上一条会红，这一条也会红，而只有这一条在以后**每次**都成立。
      const keys = Object.keys(SERVER_RESPONSE.available);
      expect(keys, '本夹具应当是单币种（多币种的话请拆成两个夹具并各自校验）').toHaveLength(1);
      expect(SERVER_RESPONSE.total).toBe(SERVER_RESPONSE.available.tokens);
    });

    it('客户端**不消费** `total`（钉住「它只是展示用，别拿它做算力判断」）', async () => {
      // 这条把「谁该读什么」也钉住：D2 说预检闸门只认 `available.tokens`，
      // 客户端的界面同理。若哪天有人拿 `total` 去算「还剩多少算力」，
      // 在多币种场景下会**跨币种求和**，结论直接违反 D2。
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          ...SERVER_RESPONSE,
          // 造一个「有 credits、且 credits 被计入 total」的真实形状
          available: { tokens: 100, credits: 900 },
          total: 1000,
        }),
      });

      const r = await makeStore().dispatch(
        fetchOfficialGatewayBalance({ token: 't', baseUrl: 'https://x.test' }),
      ).unwrap();

      // 界面那个数**只**来自 tokens —— credits 绝不能混进来（D2）。
      expect(r!.available).toBe(100);
    });
  });
});
