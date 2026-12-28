/**
 * officialGateway.ts unit tests.
 *
 * Guards the two failure modes that would make the official gateway look
 * broken to the user with no useful error:
 *
 *   1. `/v1/v1/models` — `callOpenAiModelsEndpoint` appends `/v1/models` to
 *      `validation.url || baseUrl`. A baseUrl that already ends in `/v1`
 *      produces a 404 and the entry reads as "官方算力不可用".
 *   2. Chinese display name mangling — `providerIdFromDisplayName` strips
 *      everything outside [a-z0-9-], so "DDN 官方算力" would collapse to
 *      "ddn-" (or "") without the explicit `providerId` escape hatch.
 *
 * Plus the credential rule from ADR-045 §2.1: the bearer token must never
 * end up on the entry (it would then be persisted to store.bin).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../tauri', () => ({ invoke: vi.fn() }));
import {
  OFFICIAL_GATEWAY_ENTRY_ID,
  OFFICIAL_GATEWAY_PROVIDER_ID,
  OFFICIAL_GATEWAY_DISPLAY_NAME,
  buildOfficialGatewayEntry,
  fetchOfficialModels,
  syncOfficialGatewayEntry,
  isOfficialGatewayEntry,
  getGatewayApiRoot,
} from '../officialGateway';
import { providerIdFromDisplayName } from '../providerId';
import { invoke } from '../../tauri';
import { stubAccountServiceViaFetch } from '../../../test-utils/accountProxy';
import type { ModelEntry } from '../catalog';

/**
 * 一条「已经存在」的网关条目。
 *
 * ⚠️ 必须**基于真实的 buildOfficialGatewayEntry** 构造，不能手搓字段 ——
 * 手搓出来的条目没有 baseUrl / validation，看起来能用，实际永远不等于线上那条。
 * v1.0.32 就踩过：一条「什么都没变就返回同一对象」的用例，
 * 因为夹具缺这两个字段而恒定返回新对象，测了半天测的是夹具不是代码。
 * （同一个教训的另一次出现：Δ30.5 的 G-19 fixture 省略了 `amount`。）
 */
function makeExisting(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    ...(buildOfficialGatewayEntry([ 'ddn-chat-pro' ]) as Partial<ModelEntry>),
    id: OFFICIAL_GATEWAY_ENTRY_ID,
    name: OFFICIAL_GATEWAY_DISPLAY_NAME,
    type: 'llm',
    category: 'remote',
    enabled: true,
    models: [ 'ddn-chat-pro' ],
    defaultModel: 'ddn-chat-pro',
    ...overrides,
  } as ModelEntry;
}

describe('buildOfficialGatewayEntry', () => {
  /**
   * ⚠️ 这两条曾经断言的是**反的**（`baseUrl` 不带 `/v1`），而且当时是绿的。
   *
   * 起因是 `/v1/v1/models`：`callOpenAiModelsEndpoint` 往
   * `validation.url || baseUrl` 后面拼 `/v1/models`，
   * 于是「让 baseUrl 不带 /v1」确实修好了模型目录同步。
   *
   * 但它**顺手把聊天 URL 弄坏了**，而没有任何测试发现：
   * pi-ai 走 `new OpenAI({ baseURL: model.baseUrl })`，
   * OpenAI SDK 的 `buildURL` 是 `new URL(baseURL + '/chat/completions')`。
   * baseUrl 是根 → 打到 `<root>/chat/completions`，
   * 而 ddn-hub 只注册了 `/v1/chat/completions` → **404**。
   *
   * 根因是把**两个消费者当成一件事**：
   *   - `baseUrl`        给 OpenAI SDK，约定是**带 `/v1` 的 API 根**
   *     （本仓其它 OpenAI 兼容厂商都是这样：`api.minimaxi.com/v1`、
   *      `localhost:11434/v1`）
   *   - `validation.url` 给探测函数，它自己会拼 `/v1/models`，
   *     所以要的是**站点根**
   * 拆开之后两个 URL 同时正确，且互不干扰。
   */
  it('baseUrl carries the /v1 API root (OpenAI SDK appends /chat/completions)', () => {
    const entry = buildOfficialGatewayEntry([ 'a', 'b' ]);
    expect(entry.baseUrl).toMatch(/\/v1$/);

    // 这就是 pi-ai → OpenAI SDK 实际会发出的地址（`buildURL` 的拼接规则）。
    const chatUrl = `${entry.baseUrl}/chat/completions`;
    expect(chatUrl).toMatch(/\/v1\/chat\/completions$/);
    expect(chatUrl).not.toMatch(/\/v1\/v1\//);
  });

  it('validation.url is the site ROOT, so `${url}/v1/models` resolves exactly once', () => {
    const entry = buildOfficialGatewayEntry([ 'a' ]);
    // 探测函数自己拼 /v1/models，所以这里必须是根、不能是 /v1 根
    expect(entry.validation).toEqual({ strategy: 'v1-models', url: entry.baseUrl!.replace(/\/v1$/, '') });

    const composed = `${entry.validation!.url}/v1/models`;
    expect(composed).toMatch(/\/v1\/models$/);
    expect(composed.match(/\/v1\//g)).toHaveLength(1);
  });

  it('both composed URLs are right at the same time (the two consumers are decoupled)', () => {
    const entry = buildOfficialGatewayEntry([ 'a' ]);
    const chat = `${entry.baseUrl}/chat/completions`;
    const models = `${entry.validation!.url}/v1/models`;
    expect(chat.endsWith('/v1/chat/completions')).toBe(true);
    expect(models.endsWith('/v1/models')).toBe(true);
    // 两条 URL 落在**同一个 `/v1` API 根**上 —— 说明它们指向同一个网关，
    // 而不是「一个是根、一个是 /v1」这种各说各话的组合。
    expect(chat.replace(/\/chat\/completions$/, '')).toBe(models.replace(/\/models$/, ''));
  });

  it('declares an explicit providerId that survives display-name mangling', () => {
    const entry = buildOfficialGatewayEntry([ 'a' ]);
    expect(entry.providerId).toBe(OFFICIAL_GATEWAY_PROVIDER_ID);

    // Proof the escape hatch is load-bearing: without it the name mangles
    // to a trailing-dash id, not a usable one.
    const mangled = providerIdFromDisplayName(OFFICIAL_GATEWAY_DISPLAY_NAME);
    expect(mangled).not.toBe(OFFICIAL_GATEWAY_PROVIDER_ID);
  });

  it('is a read-only system entry on the openai-completions protocol', () => {
    const entry = buildOfficialGatewayEntry([ 'a' ]);
    expect(entry.isSystem).toBe(true);
    expect(entry.api).toBe('openai-completions');
    expect(entry.type).toBe('llm');
  });

  it('⚠️ never carries an apiKey — the token is injected per call (ADR-045 §2.1)', () => {
    const entry = buildOfficialGatewayEntry([ 'a' ]) as Record<string, unknown>;
    // A token on the entry would be persisted to store.bin / auth.json.
    expect(entry.apiKey).toBeUndefined();
  });

  it('falls back to a seed list and leaves defaultModel consistent', () => {
    const empty = buildOfficialGatewayEntry([]);
    expect(empty.models).toEqual([]);
    expect(empty.defaultModel).toBeUndefined();

    const seeded = buildOfficialGatewayEntry([ 'x', 'y' ]);
    expect(seeded.defaultModel).toBe('x');
  });
});

describe('fetchOfficialModels', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
    // ⭐ v1.0.34 / plan 119 —— 打账号服务的请求**不再**从渲染进程直发
    //   （桌面端会被账号服务的 CORS 预检拦掉）⇒ 一律走 sidecar 代理
    //   ⇒ 这里把「代理」接回测试已有的 `fetch` 假身。
    stubAccountServiceViaFetch(vi.mocked(invoke));
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('requests ${apiRoot}/v1/models with the bearer token', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [ { id: 'a' }, { id: 'b' } ] }),
    });

    const result = await fetchOfficialModels({ token: 'tok', baseUrl: 'https://x.test' });

    expect(result.ok).toBe(true);
    expect(result.models).toEqual([ 'a', 'b' ]);

    const [url, init] = (globalThis.fetch as any).mock.calls[ 0 ];
    // ⚠️ 2026-10-16：这里曾经是 `https://x.test/v1/models`。
    //   生产边缘只反代 `/api/`，裸 `/v1/*` 会落到 SPA 兜底页
    //   （实测 HTTP 200 + index.html）⇒ 目录同步永远失败而看不出原因。
    expect(url).toBe('https://x.test/api/v1/models');
    expect(init.headers.Authorization).toBe('Bearer tok');
  });

  // ── 2026-10-16：站点根 vs API 根，一条缝，两个相反的静默错误 ────────────────
  //
  // `getAccountBaseUrl()` 是**站点根**，只用于页面路由（如
  // `/auth/desktop-callback`）；`getGatewayApiRoot()` 才是数据面根。
  // 拿错的后果都是**静默**的，且方向相反：
  //   · 数据面用了站点根 → 请求打到 SPA → 200 + HTML → 「读不到」
  //   · 页面用了 API 根   → `/api/auth/desktop-callback` → 404 白屏
  // ⇒ 下面把「幂等补 /api」和「两种入参都接受」都钉住。
  describe('getGatewayApiRoot —— API 根的唯一定义', () => {
    beforeEach(() => { localStorage.clear(); });

    it('站点根 → 补 /api', () => {
      expect(getGatewayApiRoot('https://x.test')).toBe('https://x.test/api');
    });

    it('已经是 API 根 → 不重复补（否则 /api/api 同样静默 404）', () => {
      expect(getGatewayApiRoot('https://x.test/api')).toBe('https://x.test/api');
    });

    it('带尾斜杠的两种写法都归一到同一个结果', () => {
      expect(getGatewayApiRoot('https://x.test/')).toBe('https://x.test/api');
      expect(getGatewayApiRoot('https://x.test/api/')).toBe('https://x.test/api');
    });

    // ⭐ 这条是本次事故的直接判据。写成「构造出来的 entry.baseUrl」
    //   而不是硬编码字面量：这样将来若有人把 `/api` 从实现里去掉，
    //   它会跟着一起变绿 —— 那正是我们要的（断言钉的是**两个消费者一致**，
    //   而不是钉死某个前缀字符串）。
    it('⭐ 两条数据面 URL 都落在 /api 前缀下（生产边缘只反代 /api/）', () => {
      const entry = buildOfficialGatewayEntry([ 'a' ]);
      const chat = `${entry.baseUrl}/chat/completions`;
      const models = `${entry.validation!.url}/v1/models`;
      expect(chat).toContain('/api/v1/chat/completions');
      expect(models).toContain('/api/v1/models');
      expect(chat).not.toContain('/api/api');
      expect(models).not.toContain('/api/api');
    });
  });

  it('reports "not logged in" without hitting the network when there is no token', async () => {
    const result = await fetchOfficialModels({ token: null, baseUrl: 'https://x.test' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/未登录/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('surfaces 401/403 as a re-login prompt rather than a generic failure', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });
    const result = await fetchOfficialModels({ token: 't', baseUrl: 'https://x.test' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/重新登录/);
  });

  it('⚠️ 503 allowlist_not_configured → gateway-unavailable (deployment blocker)', async () => {
    // The server is fail-closed: with ENTITLEMENT_GATEWAY_ALLOWED_MODELS
    // unset, EVERY model 503s. Settings must be able to say so at startup
    // instead of the user discovering it on their first message.
    (globalThis.fetch as any).mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({
        error: { code: 'allowlist_not_configured', message: '网关模型白名单未配置，请联系管理员' },
      }),
    });

    const result = await fetchOfficialModels({ token: 't', baseUrl: 'https://x.test' });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('gateway-unavailable');
  });

  it('403 must distinguish "model not allowed" from "log in again"', async () => {
    // Collapsing both into "re-login" sends an already-authenticated user
    // to re-authenticate for no reason.
    (globalThis.fetch as any).mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({
        error: { code: 'model_not_in_allowlist', message: '模型不在可用范围内：x' },
      }),
    });
    const notAllowed = await fetchOfficialModels({ token: 't', baseUrl: 'https://x.test' });
    expect(notAllowed.reason).toBe('model-not-allowed');

    (globalThis.fetch as any).mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: { code: 'invalid_api_key', message: '凭证无效' } }),
    });
    const badToken = await fetchOfficialModels({ token: 't', baseUrl: 'https://x.test' });
    expect(badToken.reason).toBe('no-api-key');
  });

  it('never throws on a network error — a failed sync must keep the old list', async () => {
    (globalThis.fetch as any).mockRejectedValue(new Error('ECONNRESET'));
    const result = await fetchOfficialModels({ token: 't', baseUrl: 'https://x.test' });
    expect(result.ok).toBe(false);
    // ⭐ v1.0.34 / plan 119 —— 传输层失败现在**带人话前缀**（原来裸回
    //   `ECONNRESET`）⇒ 断言改成「仍然看得到真因」，而不是「只有裸错误码」。
    expect(result.error).toContain('ECONNRESET');
    expect(result.models).toEqual([]);
  });

  it('drops non-string ids and tolerates a malformed body', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [ { id: 'ok' }, { id: 123 }, {}, null ] }),
    });
    const result = await fetchOfficialModels({ token: 't', baseUrl: 'https://x.test' });
    expect(result.models).toEqual([ 'ok' ]);
  });
});

describe('syncOfficialGatewayEntry', () => {
  it('creates a full entry when none exists', () => {
    const entry = syncOfficialGatewayEntry(undefined, [ 'a', 'b' ]);
    expect(entry.id).toBe(OFFICIAL_GATEWAY_ENTRY_ID);
    expect(entry.models).toEqual([ 'a', 'b' ]);
    expect(entry.defaultModel).toBe('a');
    // ⚠️⚠️ plan 065 Δ166.3：这里**原来是 `toBe(true)`**，而且从未被审视过 ——
    //   本用例的名字是「creates a full entry」，它检查的是**字段完整性**，
    //   `enabled: true` 只是被顺手固化进期望的一个默认值。
    //   而那个默认值是危险的，理由有三层：
    //     ① `ensureOfficialGatewayEntry`（thunk 那边同一个职责）播种的是
    //        `enabled: false`，注释原文「auto-enabling would silently start
    //        spending platform quota on first launch.」—— 同一件事，两个相反决定。
    //     ② `addModel` 的自动选中被 `entry.enabled` 挡着：
    //          if (isNewEntry && entry.enabled) {
    //            if (state.activeModelIds[entry.type] == null) { … = entry.id; }
    //          }
    //        ⇒ 一条 enabled=true 的官方算力条目，**只要当前没有激活项**
    //          （全新用户就是这样），就能占掉激活位 ⇒ `OfficialGatewaySwitch`
    //          的 `isOn` 立刻为真 —— 用户从未点过任何开关，
    //          而没有员工扇出、没有快照。
    //     ③ 今天两个调用方都先 `ensureOfficialGatewayEntry` 打底（`App.tsx:1531`
    //        是 await 之后才 sync；`OfficialGatewaySwitch.tsx:90` 被 `ready` 挡住），
    //        所以这条分支**今天走不到** —— 它靠的是**调用顺序**，不是靠类型。
    //   ⇒ 改成 false 是**零行为变化**，纯粹拆掉「下个调用方忘了先 ensure」这颗雷。
    //   ⭐ 改动时**不要**把它改回 true：上面三条理由仍然成立。
    expect(entry.enabled, '官方算力条目在没有任何既有条目打底时必须播种为 disabled，'
      + '与 ensureOfficialGatewayEntry 保持一致；enabled=true 会让 addModel 的自动选中'
      + '把总开关凭空点亮。详见本断言上方的三层理由。').toBe(false);
  });

  it('updates models on an existing entry', () => {
    const entry = syncOfficialGatewayEntry(makeExisting(), [ 'a', 'b' ]);
    expect(entry.models).toEqual([ 'a', 'b' ]);
  });

  /**
   * 存量条目的自愈 —— 只改 buildOfficialGatewayEntry 是不够的。
   *
   * 已持久化在 store.bin 里的条目走的是 `{ ...existing }`，老字段原样留着。
   * 于是升级后**新装用户是好的、老用户继续 404**，而两边代码完全一样。
   * 「有人好有人坏」是最难定位的一类症状，必须靠这条测试钉住。
   */
  it('repairs a persisted entry that still carries the old root baseUrl', () => {
    // ⚠️ 不要硬编码域名：测试环境下 `gatewayRoot()` 是 dev 根（localhost:7001），
    //    生产才是 limschain.com。断言只钉「相对形状」，绝对根交给 gatewayRoot() 自己。
    const root = buildOfficialGatewayEntry([]).baseUrl!.replace(/\/v1$/, '');
    const stale = makeExisting({
      baseUrl: root,                                              // 老约定：站点根
      validation: { strategy: 'v1-models', url: root },
      models: [ 'a' ],
      defaultModel: 'a',
    });

    const entry = syncOfficialGatewayEntry(stale, [ 'a' ]);        // 模型列表没变

    expect(entry.baseUrl).toBe(`${root}/v1`);
    expect(entry.validation!.url).toBe(root);
    expect(`${entry.baseUrl}/chat/completions`).toBe(`${root}/v1/chat/completions`);
  });

  it('returns a NEW object when it had to heal (so the caller still dispatches)', () => {
    const root = buildOfficialGatewayEntry([]).baseUrl!.replace(/\/v1$/, '');
    const stale = makeExisting({
      baseUrl: root,
      validation: { strategy: 'v1-models', url: root },
      models: [ 'a' ],
      defaultModel: 'a',
    });
    // store/officialGatewayThunks.ts 用**引用相等**判断「要不要 dispatch」，
    // 自愈必须打破引用相等，否则改了也不会落库。
    const entry = syncOfficialGatewayEntry(stale, [ 'a' ]);
    expect(entry).not.toBe(stale);
  });

  it('still short-circuits to the same object when nothing drifted', () => {
    const healthy = syncOfficialGatewayEntry(undefined, [ 'a', 'b' ]);
    const again = syncOfficialGatewayEntry(healthy, [ 'a', 'b' ]);
    expect(again).toBe(healthy);
  });

  it('repairs a defaultModel that no longer exists in the new list', () => {
    const entry = syncOfficialGatewayEntry(
      makeExisting({ defaultModel: 'gone-model' }),
      [ 'fresh-a', 'fresh-b' ],
    );
    expect(entry.defaultModel).toBe('fresh-a');
  });

  it('keeps a still-valid defaultModel across a sync', () => {
    const entry = syncOfficialGatewayEntry(
      makeExisting({ defaultModel: 'ddn-chat-pro' }),
      [ 'ddn-chat-pro', 'new-model' ],
    );
    expect(entry.defaultModel).toBe('ddn-chat-pro');
  });

  it('returns the SAME object when nothing changed, so callers can skip a dispatch', () => {
    const existing = makeExisting();
    const next = syncOfficialGatewayEntry(existing, [ 'ddn-chat-pro' ]);
    expect(next).toBe(existing);
  });

  it('leaves the model list untouched when the sync returns empty', () => {
    const existing = makeExisting();
    const next = syncOfficialGatewayEntry(existing, []);
    expect(next.models).toEqual([ 'ddn-chat-pro' ]);
  });

  /**
   * ── Δ240：这条守卫**原来是空跑**，名字却是准确的 ──────────────────────
   *
   * 原文是 `does not reintroduce an apiKey on an existing entry`，
   * 但它断言的对象是 `makeExisting()` —— 而 `makeExisting` 从
   * `buildOfficialGatewayEntry` 展开，那个工厂**从不**设 `apiKey`
   * ⇒ 断言的是「一个本来就没有 token 的条目，sync 之后仍然没有」
   * ⇒ **恒真、任何改法都打不红**。
   *
   * 而真正的机制是这样才会发生的（Δ240 实测探针）：
   *   `syncOfficialGatewayEntry` 走 `{ ...existing }`，
   *   凡是展开保留下来的字段都**绕过**了 `buildOfficialGatewayEntry` 的约束。
   *   URL 约定当年正因为这个机制不成立才加了无条件自愈，
   *   `apiKey` —— 一个**安全**字段而不是**约定**字段 —— 当时没被一起处理。
   *
   * ⇒ 本组三条都遵守同一条纪律：**先证明输入真的带着 token**，
   *   再断言输出没有。顺序反过来就是「探针没打中被测对象」。
   */
  const SECRET = 'lims_d240_merge_path_sentinel';

  /** 造一条**真的带着明文 token** 的已持久化条目。 */
  function makeLeakyExisting(): ModelEntry {
    return makeExisting({ apiKey: SECRET } as Partial<ModelEntry>);
  }

  it('⚠️ 防空抽：这条用例的输入必须真的带着明文 token（否则下面两条恒真）', () => {
    const existing = makeLeakyExisting() as Record<string, unknown>;
    expect(existing.apiKey).toBe(SECRET);
  });

  it('⚠️ 破坏点：sync 必须从 existing 上剥掉明文 token（列表变化时）', () => {
    const next = syncOfficialGatewayEntry(makeLeakyExisting(), [ 'x' ]) as Record<string, unknown>;
    expect(next.apiKey).toBeUndefined();
  });

  it('⭐ 破坏点：**其它都没变**时也必须剥 —— 这条是真正有牙的那条', () => {
    // 走的是 `listUnchanged && !urlDrifted` 的快路径：models 相同、
    // URL 与 canonical 相同 ⇒ 改前会 `return existing`，
    // 而 `existing` **带着 token** ⇒ 剥离对调用方完全不可见。
    const existing = makeLeakyExisting();
    const next = syncOfficialGatewayEntry(existing, [ 'ddn-chat-pro' ]) as Record<string, unknown>;

    expect(next.apiKey).toBeUndefined();
    // 「返回的不是同一个对象」——否则调用方按 identity 跳过 dispatch，
    // 剥离就等于没做（这是本条不可省的一半）。
    expect(next).not.toBe(existing);
    // 反向对照：没有 token 的条目仍然走 identity 快路径（别把本刀
    // 写成「每次 sync 都产生新对象」的惊群）。
    const clean = makeExisting();
    expect(syncOfficialGatewayEntry(clean, [ 'ddn-chat-pro' ])).toBe(clean);
  });
});

describe('isOfficialGatewayEntry', () => {
  it('matches by wire id and by entry id', () => {
    expect(isOfficialGatewayEntry(makeExisting())).toBe(true);
    expect(isOfficialGatewayEntry(makeExisting({ providerId: OFFICIAL_GATEWAY_PROVIDER_ID }))).toBe(true);
  });

  it('does not match a normal provider', () => {
    expect(isOfficialGatewayEntry(
      makeExisting({ id: 'api-llm-deepseek-1', name: 'DeepSeek', providerId: 'deepseek' }),
    )).toBe(false);
  });

  it('handles null / undefined', () => {
    expect(isOfficialGatewayEntry(null)).toBe(false);
    expect(isOfficialGatewayEntry(undefined)).toBe(false);
  });
});
