/**
 * 对话路径凭证接线 —— 发给官方网关的**聊天请求**真的带上登录 token 了吗。
 *
 * Planning: clawdao docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md
 *   §0.0 Δ27
 *
 * ⚠️ 这个测试是为一个**已经发生过的缺陷**写的，且它与
 * `gatewayCredentialWiring.test.ts`（Δ23）测的是**不同的路径**。
 *
 * 缺陷：Δ23 修的是渲染进程自己发的三个 fetch（`/v1/models`、`/v1/balance`、
 * `/v1/usage`）。**聊天请求不在其中** —— 它由渲染进程组装成
 * `GatewayChatRequest` 交给 sidecar，再由 pi-ai 发出。而凭证的解析走
 * `toProviderConfig()` → `resolveEntryApiKey()` → `getProviderApiKey(<name>)`：
 *
 *   - 官方网关条目**不设** `apiKey`（`buildOfficialGatewayEntry()` 从不写）
 *   - D-1 迁移只搬运条目上**已有**的 key，然后把它剥掉
 *   - `setProviderAuth()` 只在用户填 Key 的表单里调用，而该条目
 *     `isSystem: true`（没有可编辑的 Key 输入框）
 *   - ADR-045 §2.1 又**禁止**把 ddn-hub 会话 token 写进 auth.json
 *
 * 四条一叠加，链路上**没有任何一环**会给这个 provider 产出 key →
 * `apiKey: undefined` → sidecar 的 `ddn-official` 也无从回退 →
 * 请求**不带 Authorization** 打到 ddn-hub → 401 `invalid_api_key` →
 * `classifyGatewayError` → 「登录已失效，请重新登录」。
 *
 * 而用户其实**登录得好好的**，界面上还显示着 100 万算力。
 * 于是每一句话都失败，每一句都在让一个没问题的用户去重新登录。
 *
 * 所以这个测试和 Δ23 那个一样，**能不 mock 就不 mock token 源**：
 * 真实的 accountBridge 从真实的 store 里读凭证，只 mock 网络出口。
 * 区别在于这里跑的是**完整装配链**：
 *   `buildOfficialGatewayEntry` → `toProviderConfig` → `buildRoutedRequest`
 *   → `llmClient.chat` → sidecar 请求体
 * 任何一环把 key 弄丢，这一层都会红。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  buildOfficialGatewayEntry,
  isOfficialGatewayProviderId,
  OFFICIAL_GATEWAY_PROVIDER_ID,
} from '../../services/llm/officialGateway';
import { toProviderConfig } from '../../services/llm/catalog';
import { buildRequest, buildRoutedRequest } from '../../services/llm/client';
import { llmClient } from '../../services/llm/client';
import {
  initProviderAuth,
  setProviderAuth,
  __resetForTest as resetProviderAuth,
} from '../../services/llm/providerAuth';
import type { ChatOptions, ModelEntry } from '../../services/llm/types';

/** Tauri store.bin 的内容 —— accountBridge 真正读凭证的地方。 */
const storeBin = new Map<string, unknown>();

// ⭐⭐ **部分 mock**（`importOriginal`）而不是「只给 invoke」：
//   只给 `invoke` ⇒ 这个模块**新增任何导出**（本次是 `isWebMode`，
//   被 gatewayService 间接用到）⇒ 所有这类 mock **集体炸**
//   （Vitest 报 "No 'isWebMode' export is defined on the mock"）。
//   ⇒ 保留真实模块的其余导出 ⇒ 以后再加导出**不会再破**。
vi.mock('../../services/tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/tauri')>()),
  invoke: vi.fn(),
}));
vi.mock('../../services/store', () => ({
  localStore: {
    getItem: async (k: string) => (storeBin.has(k) ? storeBin.get(k) : null),
    setItem: async (k: string, v: unknown) => { storeBin.set(k, v); },
    removeItem: async (k: string) => { storeBin.delete(k); },
  },
}));
// ⚠️ 故意**不** mock services/ddnHubConfig、accountBridge、providerAuth ——
// 这正是原缺陷能藏住的地方。

const CREDENTIAL = 'jwt-from-store-bin';
const GATEWAY_ROOT = 'https://ddn.test';

/** 官方网关条目 —— 与 `ensureOfficialGatewayEntry` 产出的形状一致。 */
function gatewayEntry(): ModelEntry {
  return {
    ...buildOfficialGatewayEntry([ 'gpt-4o' ]),
    id: 'api-llm-ddn-official',
    enabled: true,
  } as ModelEntry;
}

function chatOptions(provider = toProviderConfig(gatewayEntry())): ChatOptions {
  return {
    provider,
    model: 'gpt-4o',
    messages: [ { role: 'user', content: '你好' } ],
  } as ChatOptions;
}

function signIn(opts: { daoId?: string; token?: string | null } = {}) {
  storeBin.set('auth_state', {
    ddnHub: {
      status: 'connected',
      displayName: 'Tester',
      email: 't@example.com',
      daoName: 'Default',
      daoId: opts.daoId ?? 'dao-1',
      roleLabel: 'DAO 创建者',
      connectedAt: '2026-09-30T00:00:00.000Z',
      source: 'credentials',
      baseUrl: GATEWAY_ROOT,
      authToken: opts.token === undefined ? CREDENTIAL : opts.token,
    },
  });
}

/** sidecar 收到的请求体。 */
let posted: Array<Record<string, unknown>>;

beforeEach(() => {
  storeBin.clear();
  posted = [];
  // providerAuth 的缓存是**模块级**的（`__resetForTest` 是它自带的重置入口）。
  // 不清的话，上一条用例写进 auth.json 的 key 会漏到后面几条，让
  // 「未登录」用例凭空拿到一把钥匙。
  resetProviderAuth();
  signIn();

  vi.stubGlobal('fetch', async (url: string, init?: any) => {
    const path = String(url);
    if (path.includes('/api/llm/chat')) {
      posted.push(JSON.parse(String(init?.body ?? '{}')));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          text: '你好',
          toolCalls: [],
          usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        }),
      };
    }
    // providerAuth 的懒加载：空 auth.json
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('官方网关聊天请求：凭证必须真的发出去', () => {
  it('buildRoutedRequest attaches the session token to a gateway chat request', async () => {
    const req = await buildRoutedRequest(chatOptions());

    expect(req.provider).toBe(OFFICIAL_GATEWAY_PROVIDER_ID);
    expect(req.apiKey).toBe(CREDENTIAL);
    // baseUrl 由 getAccountBaseUrl() 决定（localStorage → env → 默认值），
    // 与账号会话里的 baseUrl 是两个来源；本文件只关心凭证，不管它。
    expect(req.baseUrl).toBeTruthy();
  });

  it('llmClient.chat actually posts that key to the sidecar', async () => {
    // 端到端：装配链一路走到 sidecar 请求体
    await llmClient.chat(chatOptions());

    expect(posted).toHaveLength(1);
    expect(posted[ 0 ].apiKey).toBe(CREDENTIAL);
    expect(posted[ 0 ].provider).toBe(OFFICIAL_GATEWAY_PROVIDER_ID);
  });

  it('the same token is reused across adaptive-retry attempts', async () => {
    // 重试复用的是同一个 req 对象，所以凭证只能解析一次。
    // 若哪天改成每次 attempt 重新解析，这条会抓住「重试时 token 变了/丢了」。
    vi.stubGlobal('fetch', async (url: string, init?: any) => {
      if (String(url).includes('/api/llm/chat')) {
        posted.push(JSON.parse(String(init?.body ?? '{}')));
        return {
          ok: false,
          status: 400,
          text: async () => 'temperature must be 1',
          json: async () => ({}),
        };
      }
      return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    });

    await llmClient.chat(chatOptions()).catch(() => undefined);

    expect(posted.length).toBeGreaterThan(1);
    for (const body of posted) expect(body.apiKey).toBe(CREDENTIAL);
  });

  it('buildRequest (sync, unaugmented) still yields no key — the async step is what fills it', async () => {
    // 明确记录这两层的分工。buildRequest 保持同步、不读账号态（ADR-045
    // 要求的「不落盘」由 accountBridge 单独保证）；补凭证的是 buildRoutedRequest。
    const sync = buildRequest(chatOptions());
    expect(sync.apiKey).toBeUndefined();

    const routed = await buildRoutedRequest(chatOptions());
    expect(routed.apiKey).toBe(CREDENTIAL);
  });
});

describe('边界：不能为了网关去动其他 provider', () => {
  const foreignProvider = {
    id: 'api-llm-deepseek-1',
    name: 'DeepSeek',
    providerId: 'deepseek',
    type: 'llm',
    category: 'remote',
    api: 'openai-completions',
    baseUrl: 'https://api.deepseek.com',
    models: [ 'deepseek-chat' ],
    defaultModel: 'deepseek-chat',
    enabled: true,
  } as unknown as ModelEntry;

  it('a non-gateway provider is returned untouched', async () => {
    const req = await buildRoutedRequest(chatOptions(toProviderConfig(foreignProvider)));
    expect(req.provider).toBe('deepseek');
    // 就算账号里有 ddn token，也不能被塞进别人的请求里
    expect(req.apiKey).toBeUndefined();
  });

  it('an explicit per-call key wins — the gateway must not overwrite it', async () => {
    // 与 resolveProviderRoute 的「显式覆盖优先」规则一致
    const opts = chatOptions();
    const withKey = toProviderConfig(gatewayEntry());
    withKey.apiKey = 'explicit-key-from-caller';
    const req = await buildRoutedRequest({ ...opts, provider: withKey } as ChatOptions);

    expect(req.apiKey).toBe('explicit-key-from-caller');
  });

  it('a key already in the sidecar auth store is also left alone', async () => {
    await initProviderAuth();
    await setProviderAuth(OFFICIAL_GATEWAY_PROVIDER_ID, 'auth-json-key');
    const req = await buildRoutedRequest(chatOptions());
    // 装进 auth.json 就不再从账号会话取 —— 单一口径，不做「谁优先」的猜测
    expect(req.apiKey).toBe('auth-json-key');
  });
});

describe('未登录：交给服务端的 401，不在本地另造一套错误', () => {
  it('no session → no key is attached, and the request still goes out', async () => {
    signIn({ token: null });
    const req = await buildRoutedRequest(chatOptions());
    expect(req.apiKey).toBeUndefined();

    await llmClient.chat(chatOptions());
    expect(posted).toHaveLength(1);
    expect(posted[ 0 ].apiKey).toBeUndefined();
  });

  it('a blank / whitespace-only token is treated as signed out', async () => {
    signIn({ token: '   ' });
    const req = await buildRoutedRequest(chatOptions());
    expect(req.apiKey).toBeUndefined();
  });
});

describe('G-8 未登录 × 自有 Key：自有 Key 路径必须完全不受登录态影响', () => {
  /**
   * 计划原文：「未登录用户用**自有 Key** 聊天完全不受影响」，
   * 验证列写的是「干净 profile 跑一遍老路径」。
   *
   * ── 为什么这里只需要 `chat()`，不用再补 `streamChat()` ────────────────
   * `buildRoutedRequest` 是**唯一**的凭证解析入口，`chat()`（client.ts:270）
   * 与 `streamChat()`（client.ts:369）都在自己那次调用里 `await` 它。
   * 网关那条特殊分支（`isOfficialGatewayProviderId`）挂在这个函数**内部**，
   * 而本文件用的 provider 是第三方 ⇒ 两条路都走不到那段分支。
   * 所以这两条覆盖的是「自有 Key 的解析结果」，而那正是流式与非流式
   * 唯一的差异点。再补一条 streamChat 的同义断言只会制造重复覆盖。
   */
  const ownKeyProvider = {
    id: 'api-llm-deepseek-own-key',
    name: 'DeepSeek',
    providerId: 'deepseek',
    type: 'llm',
    category: 'remote',
    api: 'openai-completions',
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'sk-user-own-key',
    models: [ 'deepseek-chat' ],
    defaultModel: 'deepseek-chat',
    enabled: true,
  } as unknown as ModelEntry;

  it('干净 profile（连 auth_state 都没有）→ 用自有 Key 聊天真的成功', async () => {
    // beforeEach 里 signIn() 写过 auth_state；这里刻意把它整个删掉，
    // 模拟「这台机器上的用户从来没登过 ddn-hub」。
    storeBin.delete('auth_state');

    const result = await llmClient.chat(chatOptions(toProviderConfig(ownKeyProvider)));

    expect(result.text).toBe('你好');
    expect(posted).toHaveLength(1);
    expect(posted[0].apiKey).toBe('sk-user-own-key', '自有 Key 必须真的发到 sidecar');
  });

  it('会话存在但没有 token（真·未登录）→ 聊天照样成功，且请求里是**自有 Key**', async () => {
    // 这条比上一条更硬：断言的不是「结果对」，而是
    // **登录凭证没有渗进第三方请求**。
    //
    // 破坏路径：`buildRoutedRequest` 里那段 `isOfficialGatewayProviderId` 分支
    // 哪天被提到分支**外面**（无脑给每次请求补账号 token）⇒ 自有 Key 被覆盖，
    // 用户把请求发给了 DeepSeek，头里带的却是 ddn-hub 的 token。
    // 这不会报任何错：请求照样 200，只是密钥泄露给了第三方。
    signIn({ token: null });

    const result = await llmClient.chat(chatOptions(toProviderConfig(ownKeyProvider)));

    expect(result.text).toBe('你好');
    expect(posted[0].apiKey).toBe('sk-user-own-key');
    expect(posted[0].apiKey).not.toBe(CREDENTIAL);
  });

  it('已登录时自有 Key 也不被覆盖（登录态不是「谁优先谁获胜」）', async () => {
    // 与上一条互为对照：证明闸门不是「有没有登录」，而是「是不是官方网关」。
    // beforeEach 的 signIn() 就是已登录态。
    const result = await llmClient.chat(chatOptions(toProviderConfig(ownKeyProvider)));

    expect(result.text).toBe('你好');
    expect(posted[0].apiKey).toBe('sk-user-own-key');
    expect(posted[0].apiKey).not.toBe(CREDENTIAL);
  });
});

describe('provider 判定：两处谓词必须一致', () => {
  it('isOfficialGatewayProviderId matches the wire id the entry declares', () => {
    const entry = gatewayEntry();
    expect(entry.providerId).toBe(OFFICIAL_GATEWAY_PROVIDER_ID);
    expect(isOfficialGatewayProviderId(entry.providerId)).toBe(true);
  });

  it('is case-insensitive, because resolveProviderRoute lowercases', () => {
    // resolveProviderRoute 走 `providerId.toLowerCase()`，所以谓词必须同样
    // 容忍大小写，否则一个大小写不同的 id 就会静默拿不到凭证。
    expect(isOfficialGatewayProviderId('DDN-Official')).toBe(true);
    expect(isOfficialGatewayProviderId('deepseek')).toBe(false);
    expect(isOfficialGatewayProviderId(undefined)).toBe(false);
  });
});
