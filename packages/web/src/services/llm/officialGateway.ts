/**
 * Official LLM gateway — client-side provider entry + model catalog sync.
 *
 * Planning: clawdao docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md
 *   §0.0 Δ9 (client entry points) / Δ10, and docs/adr/043 (protocol surface)
 *   + docs/adr/045 (credential model).
 *
 * ── Why this is its own module and not a BUILTIN_PROVIDERS entry ────────────
 *   `builtinProviders.ts` carries an explicit contract: it is a mirror of
 *   pi-ai's `KnownProvider` union ("Keep in sync"). The DDN gateway is NOT
 *   a pi-ai provider — it is our own OpenAI-compatible façade over several
 *   vendors. Adding it there would silently break that mirror's premise.
 *
 * ── Credential handling (ADR-045 §2.1) ──────────────────────────────────────
 *   The gateway's bearer token is the user's ddn-hub session token. It is
 *   read from the existing account state at CALL TIME and is **never**
 *   written into the ModelEntry — so it never reaches store.bin / auth.json.
 *   `buildRequest` forwards `ProviderConfig.apiKey` per request, so the
 *   sidecar uses the call-scoped key without persisting anything.
 *
 * ── Why `validation.url` is mandatory here ─────────────────────────────────
 *   `callOpenAiModelsEndpoint` (catalog.ts) does
 *   `${entry.validation?.url || entry.baseUrl}/v1/models`.
 *   Our baseUrl is the gateway ROOT (no `/v1`), so the default would
 *   produce `<root>/v1/models` — correct. But we set `validation.url`
 *   explicitly anyway: it makes the intent explicit and keeps the entry
 *   correct even if a future change makes baseUrl point at the API path.
 *   Getting this wrong yields `/v1/v1/models` → 404 → "provider unavailable".
 */
import type { ModelEntry } from './catalog';
import { getAccountBaseUrl } from '../ddnHubConfig';
import { accountBridgeService, getDdnHubAuthHeaders, getDdnHubSessionToken } from '../accountBridge';
// ⭐⭐⭐ plan 119 —— 打账号服务的**唯一出口**（sidecar 代理 ⇒ 绕开 CORS 预检）。
import { accountFetch } from '../http/accountFetch';
import {
  classifyGatewayAuthFailure,
  classifyGatewayError,
  isGatewayAuthFailureStatus,
} from './llmSetupPrompt';
import type { LlmSetupReason } from './llmSetupPrompt';

/** Stable ModelEntry id. Never changes — other code keys off this. */
export const OFFICIAL_GATEWAY_ENTRY_ID = 'api-llm-ddn-official';

/** Stable wire provider id (bypasses display-name mangling). */
export const OFFICIAL_GATEWAY_PROVIDER_ID = 'ddn-official';

/**
 * Display name shown in every picker.
 *
 * ⚠️ 2026-10-18：显示名改成「亿检链官方算力」（原「DDN 官方算力」）。
 *   **只有这一行是文案**。下面两个是机器标识，一个字节都不能跟着改：
 *     · `OFFICIAL_GATEWAY_PROVIDER_ID`（sidecar 令牌注入按**严格相等**判定）
 *     · `OFFICIAL_GATEWAY_ENTRY_ID`  （store.bin 里每条存量配置的 key）
 *   改它们会把所有存量用户的配置打死。
 * ⚠️ 本条目靠 `providerId` 逃出 `providerIdFromDisplayName`
 *   （非 ASCII 显示名会被剥成空串），所以显示名怎么改都不影响路由 ——
 *   前提是 `buildOfficialGatewayEntry` 里那行 `providerId` 还在。
 */
export const OFFICIAL_GATEWAY_DISPLAY_NAME = '亿检链官方算力';

/** Protocol — the gateway is a bare OpenAI-compatible façade. */
const OFFICIAL_GATEWAY_API = 'openai-completions';

/**
 * Models shown before the first successful `/v1/models` sync.
 *
 * These are placeholders, NOT a hardcoded catalog: the server's
 * `ENTITLEMENT_GATEWAY_ALLOWED_MODELS` is the single source of truth for
 * what is actually callable. Seeding with an empty-ish list makes the entry
 * render immediately on first launch instead of appearing broken until the
 * sync lands, and `syncOfficialGatewayEntry` overwrites it.
 */
const FALLBACK_MODELS: string[] = [];

/**
 * 官方网关的 **API 根** = `<站点根>/api`。
 *
 * ⚠️ 刻意 **export**：读侧不止一处（`buildOfficialGatewayEntry` / `fetchOfficialModels` /
 *   以及 `store/officialGatewayThunks.ts` 里的 balance / usage 两个 thunk）。
 *   每处自己写一遍 `getAccountBaseUrl() + '/api'`，就是这次事故的**同款**成因 ——
 *   改了一处、忘了另一处，而两边都安静地 404 / 拿到 HTML。
 *   ⇒ 单一机制（coding-standards §10）：**唯一**的 API 根定义在这里。
 *
 * ⚠️⚠️ 2026-10-16：`gatewayRoot()` 曾返回**站点根**，四条端点挂在裸 `/v1/*`。
 *   协议形状不变（仍是 OpenAI 的 `/v1/…`），只是并入了全站 `/api/` 约定 ——
 *   因为生产边缘（k8s Ingress / nginx）**只反代 `/api/`**，裸 `/v1/` 会落到
 *   SPA 的 `try_files … /index.html` 兜底：
 *     GET https://limschain.com/v1/balance → HTTP 200 + text/html（index.html）
 *   `res.ok` 对 200 为真，直到 `res.json()` 才抛错 ⇒ 界面显示
 *   「算力余额获取失败」，而两侧单测全绿。
 *
 *   ⭐ 这与 `getAccountBaseUrl()` 的语义**刻意分开**：
 *     · `getAccountBaseUrl()` = 站点根 —— 用于**页面**路由，
 *       例如 `/auth/desktop-callback`（桌面端登录回跳页）。加 `/api` 就 404。
 *     · `getGatewayApiRoot()`  = API 根  —— 用于 `/api/v1/…` 数据面。
 *   两者混用会产生两种相反的错误，且都**静默**（一个是 404，一个是 SPA HTML）。
 *
 * @param explicitBase 显式覆盖。语义是 **API 根或站点根都行** —— 下面会幂等地
 *   补 `/api`，所以调用方传哪个都不会拼出 `/api/api`。
 */
export function getGatewayApiRoot(explicitBase?: string): string {
  const override = localStorage.getItem('ddnHubApiBaseUrl');
  const base = (explicitBase || override || getAccountBaseUrl()).replace(/\/+$/, '');
  // 已经是 API 根（用户填过 /api、或 dev 下指向完整地址）就别再拼一次 ——
  // `${base}/api` 若 base 已含 /api 会变成 /api/api，404 且同样静默。
  return /\/api$/.test(base) ? base : `${base}/api`;
}


/**
 * Build the read-only ModelEntry for the official gateway.
 *
 * Read-only by construction: `isSystem: true` keeps it out of the
 * deletable list, and it carries no user-editable fields (the user
 * switches it on/off, never configures it).
 *
 * @param models Optional synced model list; falls back to the seed list.
 * @returns A ModelEntry without `id` / `enabled` so callers own those.
 */
export function buildOfficialGatewayEntry(
  models?: string[]
): Omit<ModelEntry, 'id' | 'enabled'> {
  const list = Array.isArray(models) && models.length ? models : FALLBACK_MODELS;
  const apiRoot = getGatewayApiRoot();

  /**
   * ⚠️ `baseUrl` 与 `validation.url` 是**两个消费者、两套约定**，不能设成同一个值。
   *
   *   - `baseUrl` → pi-ai `new OpenAI({ baseURL })` → SDK 的 `buildURL` 做
   *     `new URL(baseURL + '/chat/completions')`。所以它必须是**带 `/v1` 的 API 根**，
   *     否则打出去的是 `<apiRoot>/chat/completions`，而 ddn-hub 只注册了
   *     `/api/v1/chat/completions` → 404，整条官方算力聊天链路直接不通。
   *     （本仓其它 OpenAI 兼容厂商都是这个约定：`api.minimaxi.com/v1`、
   *      `localhost:11434/v1`。）
   *   - `validation.url` → `callOpenAiModelsEndpoint` 自己会拼 `/v1/models`，
   *     所以它必须是**API 根**（`…/api`），否则变成 `/api/v1/v1/models`。
   *
   * 之前把两者设成同一个（根），修好了目录同步、却弄坏了聊天 ——
   * 而且当时的测试还把这个 bug 断言下来了（见 __tests__/officialGateway.test.ts）。
   *
   * ⭐ 2026-10-16：`root`（站点根）改成了 `apiRoot`（`<站点根>/api`）。
   *   两者的相对关系没变（`validation.url = baseUrl` 去掉 `/v1`），
   *   变的只是**共同的那个前缀** —— 因为服务端四条端点已从裸 `/v1/*`
   *   迁到 `/api/v1/*`（边缘只反代 `/api/`）。
   */
  const baseUrl = `${apiRoot}/v1`;

  return {
    name: OFFICIAL_GATEWAY_DISPLAY_NAME,
    type: 'llm',
    category: 'remote',
    api: OFFICIAL_GATEWAY_API,
    baseUrl,
    // Escapes `providerIdFromDisplayName`, which would strip the Chinese
    // characters and yield "".
    providerId: OFFICIAL_GATEWAY_PROVIDER_ID,
    capabilities: [ 'text-generation', 'text-understanding' ],
    models: list,
    defaultModel: list[ 0 ],
    isSystem: true,
    // The validator appends `/v1/models` itself → it needs the API ROOT,
    // not the `/v1` API root above.
    validation: { strategy: 'v1-models', url: apiRoot },
    docUrl: 'https://limschain.com/helps',
    officialUrl: 'https://limschain.com',
  };
}

export interface FetchOfficialModelsResult {
  ok: boolean;
  models: string[];
  /** Set when ok === false; safe to show the user. */
  error?: string;
  /**
   * Why it failed, as a `LlmSetupReason` — e.g. `gateway-unavailable` when
   * the server's cost allowlist is unconfigured (a 503).
   *
   * This is what lets the settings switch show "官方算力暂不可用" at
   * startup instead of the user discovering it on their first message.
   * Still an enum, never the raw body (ADR-044 §4).
   */
  reason?: LlmSetupReason;
}

/**
 * Fetch the gateway's currently-allowed model list.
 *
 * Never throws — callers treat a failed sync as "keep the previous list",
 * because an empty list would make the entry look permanently broken.
 * 401/403 are reported distinctly so the UI can prompt login rather than
 * showing a generic network error.
 */
export async function fetchOfficialModels(options: {
  token?: string | null;
  baseUrl?: string;
  signal?: AbortSignal;
} = {}): Promise<FetchOfficialModelsResult> {
  const root = getGatewayApiRoot(options.baseUrl);
  // 凭证只能来自 accountBridge（ADR-045）。曾经这里调
  // getDdnHubAuthToken() 无参形式，而那个回落分支读的是一个
  // 从未被写入的 localStorage 键 → 永远空串 → 目录永远同步不上。
  const token = options.token ?? await getDdnHubSessionToken();
  // 自带 X-Dao-Id：否则服务端按「第一个 DAO」归因，多 DAO 用户看到的
  // 模型/算力会和实际消费的 DAO 错位。与 commercialization.ts 同一约定。
  const authHeaders = options.token
    ? { Authorization: `Bearer ${options.token}` }
    : await getDdnHubAuthHeaders();

  if (!token) {
    // ⚠️ plan 065 Δ176：`reason` **必须**带上 `'no-api-key'`。
    //
    //   `OfficialGatewaySwitch` 里的解锁重试写的是
    //   「登录态翻转时解锁重试：没登录时的失败原因**必然**是 `no-api-key`」，
    //   而它的守卫是 `if (!ready || !syncReason || retriedRef.current) return;`
    //   —— 原来这里只返回 `error`、**不返回 `reason`** ⇒ slice 落成
    //   `payload.reason ?? null` = `null` ⇒
    //     · 解锁逻辑在等一个永远不会到来的非空 `syncReason`；
    //     · 登录完成后 `!syncReason` 继续 return，**目录永不再同步**。
    //   而启动时那次同步（`App.tsx` 的 bootstrap）早已跑完
    //   ⇒ **首启未登录 → 登录 → 官方模型下拉一直空着**，直到用户重启应用。
    //
    //   这不是新造语义：「未登录」本来就等于 `no-api-key`
    //   （Δ143 的文案正是「访问凭证无效或未配置，请重新登录或配置凭证后继续」）。
    //   补上之后，**既有的机制按它注释里写的方式开始工作**。
    return { ok: false, models: [], reason: 'no-api-key', error: '未登录亿检链账号' };
  }

  try {
    // ⭐⭐⭐ 2026-11-13（plan 119）：**不能直接 `fetch`**。
    //   桌面端 WebView 的 origin 是 `http://tauri.localhost`，而账号服务在
    //   `https://limschain.com` ⇒ 跨源；这条请求带 `Authorization` 头
    //   ⇒ 浏览器**必须**先发 CORS 预检 ⇒ 账号服务不回
    //   `Access-Control-Allow-Origin` ⇒ 预检就挂了（真实请求压根没发出去）
    //   ⇒ 界面只能显示「官方算力暂不可用」，而真因是跨源被拦。
    //   ⇒ 改走 sidecar 代理（`accountFetch`）：出网的是 sidecar（服务器）
    //     ⇒ 不受同源策略约束。
    const res = await accountFetch({
      url: `${root}/v1/models`,
      headers: authHeaders,
      signal: options.signal,
    });

    if (res.error && !res.ok) {
      return { ok: false, models: [], error: res.error };
    }

    if (isGatewayAuthFailureStatus(res.status)) {
      // 403 is overloaded on this endpoint: it means either "your token is
      // bad" or "this model isn't on the allowlist". Read the body to tell
      // them apart — collapsing both into "log in again" sends a correctly
      // logged-in user to re-authenticate for no reason.
      //
      // ⭐ 归因走**共享的** `classifyGatewayAuthFailure` —— 余额/用量那条路
      //   也用它（同一份真相源，见 llmSetupPrompt.ts 里的说明）。
      //   ⚠️ 刻意**不写兜底分支**：兜底里的文案就是**第二份归因副本** ⇒
      //     又一处真相源。`classifyGatewayAuthFailure` 在 401/403 下必定有值。
      const failure = classifyGatewayAuthFailure(res.body);
      // ⭐⭐ plan 141 —— 只有 `needsRelogin` 才真的降级（清会话 + 提示）。
      //   403「模型没开放」/「账号被停用」**不该**把用户踢去重新登录。
      if (failure.needsRelogin) {
        void accountBridgeService.handleAuthFailure();
      }
      return { ok: false, models: [], reason: failure.reason, error: failure.error };
    }
    if (!res.ok) {
      // 503 with allowlist_not_configured is the deployment blocker: the
      // operator never set ENTITLEMENT_GATEWAY_ALLOWED_MODELS.
      const reason = classifyGatewayError(res.body);
      return {
        ok: false,
        models: [],
        reason: reason ?? 'gateway-unavailable',
        error: `官方算力暂不可用（${res.status}）`,
      };
    }

    const data = res.json as { data?: unknown } | null;
    const models: string[] = Array.isArray(data?.data)
      ? data.data
        .map((m: { id?: unknown }) => (typeof m?.id === 'string' ? m.id : ''))
        .filter(Boolean)
      : [];

    return { ok: true, models };
  } catch (error) {
    return {
      ok: false,
      models: [],
      error: error instanceof Error ? error.message : '网络异常',
    };
  }
}

/**
 * Merge a synced model list into the entry that is already in the store.
 *
 * Returns the SAME object when nothing changed, so callers can compare
 * identity before dispatching and avoid a pointless re-render.
 */
export function syncOfficialGatewayEntry(
  existing: ModelEntry | undefined,
  models: string[]
): ModelEntry {
  const canonical = buildOfficialGatewayEntry(models);
  const base: ModelEntry = existing
    ? { ...existing }
    : {
        ...canonical,
        id: OFFICIAL_GATEWAY_ENTRY_ID,
        // ⚠️ plan 065 Δ166.3：这里原来是 `enabled: true`，与
        //   `ensureOfficialGatewayEntry` 的 `enabled: false` **正好相反** ——
        //   而后者那句注释写得很清楚：
        //     "auto-enabling would silently start spending platform quota
        //      on first launch."
        //
        //   为什么这一位是承重的：`addModel` 的自动选中被 `entry.enabled` 挡着
        //     if (isNewEntry && entry.enabled) {
        //       if (state.activeModelIds[entry.type] == null) { … = entry.id; }
        //     }
        //   ⇒ 一条 enabled=true 的官方算力条目，**只要当前没有激活项**
        //     （全新用户就是这样），一次目录同步就能占掉激活位
        //     ⇒ `OfficialGatewaySwitch` 的 `isOn` 立刻为真，
        //       用户从未点过任何开关，而没有员工扇出、没有快照。
        //
        //   今天两个调用方都先 `ensureOfficialGatewayEntry` 打底，所以走不到
        //   这条分支 —— 它靠的是**调用顺序**，不是靠类型。改成 false 是
        //   **零行为变化**，纯粹把「下一个调用方忘了先 ensure」这颗雷拆掉。
        //   ⭐ 既有条目走 `{ ...existing }`，用户自己开的状态照旧保留。
        enabled: false,
      } as ModelEntry;

  /**
   * ── 自愈（安全面）：`{ ...existing }` 也会把**明文 token** 一起复活 ────
   *
   * 下面那段 URL 自愈的注释已经写明了同一个机制：「`syncOfficialGatewayEntry`
   * 走的是 `{ ...existing }`，老字段原样留着」⇒ **凡是由展开保留下来的字段，
   * 改 `buildOfficialGatewayEntry` 都管不到**。作者对 `baseUrl` /
   * `validation` 认了这个风险并无条件重算，但没延伸到 `apiKey`。
   *
   * 为什么 `apiKey` 同样该被无条件重算（而不是「反正没人会写」）：
   *   · ADR-045 §2.1 的承诺是「这条**条目**永远不携带 token」——
   *     `buildOfficialGatewayEntry` 造出来的确不带，但**这个函数是唯一
   *     处理「已持久化条目」的地方**，承诺要在这里也成立；
   *   · 一旦 `apiKey` 复活，它有两个后果，**都不是磁盘问题**：
   *     ① `catalog.ts:resolveEntryApiKey` 的兜底是 `entry.apiKey ?? undefined`
   *        ⇒ 一个**过期**的 token 会盖过调用时从 accountBridge 读到的**活** token；
   *     ② `toProviderConfig` / 探活会拿它当凭证发出去。
   *
   * ⚠️ 今天**不可达**（如实登记，不要当成活缺陷报）：
   *   · 本条目是 v1.0.32 才有的，store.bin 里不可能有它的**历史**数据；
   *   · 它是 `isSystem: true`，没有可编辑的 key 字段（`setProviderAuth` 只从
   *     用户填写的表单调用）；
   *   · 落盘那一步 `modelSlice.persistModels` 会在**唯一收敛点**剥掉 `apiKey`。
   * ⇒ 但「不可达」的依据是**这三条外部事实**，不是本函数的类型 ——
   *   任何一条变了（老条目迁移、给系统条目开编辑入口、收敛点重构），
   *   复活就变成静默的凭证覆盖，而**没有任何测试会红**。
   *
   * 所以这里与 URL 同规格处理：**无条件剥离**，并计入变更判定
   * （否则「剥掉了东西却按『没变化』返回原对象」⇒ 剥离对调用方不可见）。
   */
  const hadLegacyApiKey = base.apiKey !== undefined;
  if (hadLegacyApiKey) delete base.apiKey;

  if (!models.length) return base;

  const listUnchanged =
    base.models.length === models.length &&
    base.models.every((m, i) => m === models[ i ]);

  /**
   * ── 自愈：老版本持久化下来的 URL 约定要在这里被纠正回来 ──────────────
   *
   * `existing` 来自 store.bin。v1.0.32 之前的条目把 `baseUrl` 设成**站点根**，
   * 那套约定下聊天 URL 拼出来是 `<root>/chat/completions` → 404。
   * 只改 `buildOfficialGatewayEntry` 对**已存在的条目无效** ——
   * `syncOfficialGatewayEntry` 走的是 `{ ...existing }`，老字段原样留着，
   * 于是升级后的用户依然打不通，而新建条目的用户是好的（最难查的那种「有人好有人坏」）。
   *
   * 所以这两个 URL **无条件**从 canonical 重算。
   */
  const urlDrifted =
    base.baseUrl !== canonical.baseUrl ||
    base.validation?.strategy !== canonical.validation?.strategy ||
    base.validation?.url !== canonical.validation?.url;

  // Nothing changed at all → hand back the SAME object so callers can skip
  // the dispatch (it compares by identity to avoid churning subscribers).
  // ⚠️ `hadLegacyApiKey` 必须参与判定：只剥不报 ⇒ 调用方按「同一对象」跳过
  //   dispatch，剥离就白做了（`base` 是新对象，调用方会拿它覆盖回去，
  //   但若这里返回 `existing`，剥离对它完全不可见）。
  if (listUnchanged && !urlDrifted && !hadLegacyApiKey) return existing ?? base;

  base.models = models;
  base.baseUrl = canonical.baseUrl;
  base.validation = canonical.validation;
  // Keep the default pinned to something that actually exists in the new
  // list — a stale defaultModel is exactly the "Pinned model not found"
  // failure the resolver guards against for the CEO.
  if (!models.includes(base.defaultModel ?? '')) {
    base.defaultModel = models[ 0 ];
  }

  return base;
}

/** Is this ModelEntry the official gateway? Single place to ask. */
export function isOfficialGatewayEntry(entry: ModelEntry | null | undefined): boolean {
  if (!entry) return false;
  return entry.providerId === OFFICIAL_GATEWAY_PROVIDER_ID
    || entry.id === OFFICIAL_GATEWAY_ENTRY_ID;
}

/**
 * Is this wire provider id the official gateway?
 *
 * Separate from `isOfficialGatewayEntry` on purpose: the chat path only has
 * the *resolved route* (a provider id string from `resolveProviderRoute`),
 * not the ModelEntry. Two predicates, one source of truth each.
 */
export function isOfficialGatewayProviderId(
  providerId: string | null | undefined,
): boolean {
  return providerId?.toLowerCase() === OFFICIAL_GATEWAY_PROVIDER_ID;
}

/**
 * Generate an idempotency key for **one** gateway model call.
 *
 * ── Why it lives here (Δ37) ──────────────────────────────────────────────
 * The gateway is the only provider that has a billing ledger behind it
 * (plan 065 D1 服务端唯一账本), so the idempotency key is a gateway concern —
 * and this module already owns "what makes a request a gateway request"
 * (`isOfficialGatewayProviderId`).
 *
 * ── Granularity: one model call, NOT one user turn ───────────────────────
 * A single user turn in CEO orchestration expands into many model calls
 * (plan → dispatch → each employee turn → tool calls → follow-ups).
 * Those are genuinely **separate billable calls** and must be charged
 * separately. Giving them one shared key would make every call after the
 * first hit the server's idempotency branch and be **not charged at all**
 * (`consumption.record()` returns the existing row without drawing) —
 * i.e. we would hand out free inference.
 *
 * ── Format ──────────────────────────────────────────────────────────────
 * A bare UUIDv4. The plan's D5 says "turn 级 UUID"; the server treats it as
 * an opaque string scoped to `(user_id, consumption_key)` (Δ35), so there is
 * no format contract to satisfy — but a bare UUID keeps the ledger column
 * readable and stays consistent with the server's own `chatcmpl-<uuid>` ids.
 *
 * `crypto.randomUUID()` is the repo-wide convention (see MCPTab / SessionPanel);
 * it needs no polyfill in the Tauri renderer.
 */
export function newCallIdempotencyKey(): string {
  return crypto.randomUUID();
}

/**
 * The gateway's bearer token for **one chat call**.
 *
 * ── Why this exists (Δ27) ────────────────────────────────────────────────
 * The gateway is the only provider whose credential is NOT in the sidecar's
 * auth.json — by design (ADR-045 §2.1: the ddn-hub session token must never
 * be persisted to auth.json / store.bin). But the chat path resolves its
 * key through `resolveEntryApiKey()` → `getProviderApiKey(<mangled name>)`,
 * which for this entry yields `undefined` **and nothing ever writes one**:
 *
 *   - `buildOfficialGatewayEntry()` never sets `apiKey`;
 *   - the D-1 store.bin→auth.json migration only moves keys that already
 *     exist on an entry, then strips them;
 *   - `setProviderAuth()` is only called from the user-facing provider
 *     forms, and this entry is `isSystem: true` (no editable key field).
 *
 * Net effect before this function: the renderer sent `apiKey: undefined`,
 * the sidecar had no `ddn-official` entry to fall back on, and the request
 * reached ddn-hub with **no Authorization header** → 401 `invalid_api_key`
 * → `classifyGatewayError` → 「登录已失效，请重新登录」… for a user who was
 * perfectly logged in. Same defect class as Δ23, one layer deeper: Δ23 fixed
 * the renderer's own fetches (`/v1/models` / `/v1/balance` / `/v1/usage`),
 * which is why the pill showed a balance while every message failed.
 *
 * Reading the token here — at call time, from the existing account session —
 * keeps the "never persisted" guarantee AND makes the chat path work.
 * `GatewayChatRequest.apiKey` is already forwarded by the sidecar into
 * `apiProvider.streamSimple(model, ctx, { apiKey })`, so **no sidecar change
 * is needed**.
 *
 * @returns the raw session token, or `undefined` when not signed in.
 */
export async function resolveOfficialGatewayChatApiKey(): Promise<string | undefined> {
  const token = await getDdnHubSessionToken();
  return token.trim() || undefined;
}
