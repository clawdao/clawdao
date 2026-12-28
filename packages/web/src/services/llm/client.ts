/**
 * services/llm/client.ts — LLM HTTP client（037-C 由 llmClient.ts 改名）
 *
 * Thin client over the agent-server (Bun sidecar on :5291). All provider-
 * specific HTTP / streaming / auth logic lives server-side in pi-chat.ts
 * (pi-ai based). The renderer just forwards (provider, model, messages,
 * apiKey, baseUrl) and consumes the unified ChatResult.
 *
 * v1.0.25 fix-llm-chat-params:
 *   - `buildRequest` now uses `resolveChatParams()` to merge
 *     per-model defaults + user overrides + per-call options.
 *   - `callWithAdaptiveRetry`（037-C 起迁居 ./retry.ts）wraps the raw
 *     gateway call and uses `CHAT_PARAM_ERROR_PATTERNS` to retry on
 *     vendor 4xx with adjusted params (e.g. Kimi Coding k3-256k
 *     hard-requires temperature=1).
 *
 * Auth + baseUrl resolution (unchanged from v1.0.22):
 *   - apiKey is forwarded from the renderer's ModelEntry when present
 *     (so Settings → 模型管理 "测试" validates the exact key in the
 *     form); when absent the sidecar resolves it from its own
 *     auth.json, tolerating separator drift in historical keys
 *     (see pi-runtime.ts chat()).
 *   - The wire provider id is derived from the entry's display name
 *     (lowercase, whitespace stripped) — the same normalization every
 *     setProviderAuth() save path applies, so the id matches the auth.json
 *     key. The ModelEntry row id is never sent as a provider id.
 *   - baseUrl comes from the same source; the sidecar uses it to route
 *     Ollama / LM Studio / vLLM / custom OpenAI-compatible endpoints.
 *
 * Streaming (plan 065 W3.5 / D8): the sidecar's /api/llm/chat honors
 * `stream: true` and replies with SSE frames `{event, data, incremental}`
 * — the same dialect ddn-hub's `sendStandardChatStream` emits, so a future
 * direct-to-gateway path can reuse the parser verbatim. The **consumer
 * contract is unchanged**: callers still pass onChunk/onFinish/onError and
 * still receive `{text, usage}`, so existing UI code needed no edits.
 * `streamChat()` degrades to the old one-shot `chat()` only when there is
 * **no usable answer** in hand: sidecar down, or a non-SSE reply whose body
 * doesn't parse. That is the one window where re-issuing is safe — the
 * first call never got to settle anything. After the first delta it never
 * retries, because the server has already settled usage for what it sent
 * (D5 idempotency / D6 settlement) and a re-send would bill twice.
 *
 * ⚠️ Δ151 收窄了这句：它原来写的是「when the first byte never arrives」，
 * which silently merged two opposite states — a *broken* body (still
 * generating, re-issue is right) and a *complete* JSON body (old sidecar
 * already ran to completion **and billed**; re-issuing bills the same user
 * turn twice). See `readCompletedJsonAnswer`.
 */

import { resolveChatParams } from './chatParams';
import {
  callWithAdaptiveRetry,
  isAbortError,
  isTimeoutError,
  toWireBody,
  DEFAULT_MAX_RETRY_ATTEMPTS,
  type GatewayChatRequest,
} from './retry';
import { fetchWithAuth } from '../http/gatewayService';
import {
  isOfficialGatewayProviderId,
  newCallIdempotencyKey,
  resolveOfficialGatewayChatApiKey,
} from './officialGateway';
import type {
  ChatOptions,
  StreamChatOptions,
  ChatResult,
  ChatMessage,
  EmbedOptions,
  EmbedResult,
} from './types';
import { providerIdFromDisplayName } from './providerId';
import type { ProviderConfig } from './catalog';

// ── helpers ───────────────────────────────────────────────────────────

/**
 * v1.0.30 — onion refactor. `ChatMessage.content` 现在是
 * `string | ContentBlock[]`（`ContentBlock` 来自 `services/llm/contentBlock.ts`，
 * 与 pi-ai `UserMessage.content` 形状一致）。**不再做任何"拍扁"。**
 *
 * 历史：v1.0.29 之前有 `flattenContent()` 把 image part 拍成
 * `[image: data:…40字符…]` 文本占位符——这是 γ 路径（VisionAnalysisModal
 * / 6 个内部 use case）图片永远到不了 LLM 的根因。该函数已删除。
 *
 * 现在的契约：wire 层只做"翻译"（serialize string 与 ContentBlock[]），
 * 不做"重塑"。任何中途把 ContentBlock 转成字符串占位符的代码都视为
 * onion 违规。
 */

/**
 * Plan 037-A — single provider/baseUrl/apiKey resolution path shared by
 * chat (`buildRequest`) and `embed()`. Do NOT invent a second one.
 *
 * The wire provider id must match the key the apiKey was saved under in
 * the sidecar's auth.json: it is derived from the entry's display name
 * via `providerIdFromDisplayName` ("MiniMax (CN)" → `minimax-cn`), NOT
 * from ProviderConfig.id (which is the renderer-unique ModelEntry row id
 * and exists nowhere in pi-ai's catalog or auth.json). See the longer
 * rationale comment inside `buildRequest`.
 */
function resolveProviderRoute(provider: ProviderConfig | undefined): {
  providerId: string;
  baseUrl?: string;
  apiKey?: string;
} {
  // An explicit `providerId` on the entry wins over display-name mangling.
  // `providerIdFromDisplayName` strips everything outside [a-z0-9-], so a
  // non-ASCII display name (e.g. the official gateway's "DDN 官方算力")
  // would otherwise collapse to the empty string and every credential
  // lookup would miss. Builtins leave it unset and keep the derived id,
  // which must continue matching the sidecar's auth.json keys.
  const providerId = provider?.providerId
    || (provider?.name ? providerIdFromDisplayName(provider.name) : '')
    || provider?.id
    || 'openai';
  return {
    providerId: providerId.toLowerCase(),
    // Plan 037 v3 §3.2 (D-2) — baseUrl comes only from the caller's
    // ProviderConfig (sourced from the ModelEntry, the store.bin single
    // source). The old providerAuth-cache fallback was volatile and is gone.
    baseUrl: provider?.baseUrl || undefined,
    apiKey: provider?.apiKey?.trim() || undefined,
  };
}

function buildRequest(options: ChatOptions): GatewayChatRequest {
  // The wire provider id must match the key the apiKey was saved under
  // in the sidecar's auth.json. Every save path (ModelTab,
  // ApiProviderConfigForm, onboarding) writes `setProviderAuth(entry.name, …)`
  // which normalizes to `name.toLowerCase().replace(/\s+/g, '')`
  // ("DeepSeek" → "deepseek", "Kimi Coding" → "kimicoding"), and the
  // employee-prompt chat path (ceo-chat-service) sends the same
  // name-derived id — which is why chat worked while the 测试 button
  // did not.
  //
  // ProviderConfig.id is NOT usable as the wire id: toProviderConfig()
  // sets it to the renderer-unique ModelEntry row id (e.g.
  // "api-llm-deepseek-1753…"), a string that exists nowhere in pi-ai's
  // catalog or in auth.json. Every /api/llm/chat call keyed off it
  // missed the stored credentials — the permanent "不可用" on the test
  // button. Hyphen/space drift in historical auth.json files
  // ("kimi-coding" vs "kimicoding") is handled server-side by a
  // tolerant key scan in pi-runtime.ts chat().
  //
  // 2026-08-20 — Plan 36 follow-up: route through `providerIdFromDisplayName`
  // so a builtin picked from the picker ("MiniMax (CN)" → `minimax-cn`)
  // matches the sidecar's catalog. Falls back to the legacy mangled
  // form for user-added custom providers.
  const route = resolveProviderRoute(options.provider);

  // ── chatParams: 3-layer merge (per-call > user > model) ──────────────
  //
  // Backwards compat: callers using `options.temperature` / `options.maxTokens`
  // (the legacy top-level fields) are mapped into the chatParams map so
  // they participate in the merge. New callers should use `options.chatParams`
  // directly.

  const perCallLayer: Record<string, unknown> = { ...(options.chatParams ?? {}) };
  if (options.temperature !== undefined) perCallLayer.temperature = options.temperature;
  if (options.maxTokens !== undefined) perCallLayer.max_tokens = options.maxTokens;
  if (options.tools) perCallLayer.tools = options.tools;

  const finalParams = resolveChatParams(
    options.modelEntry,
    options.userOverrides,
    perCallLayer,
  );

  const req: GatewayChatRequest = {
    provider: route.providerId,
    model: options.model,
    // v1.0.30 — onion 透传。`content: string | ContentBlock[]` 原样
    // 转发到 sidecar,sidecar 端 `toPiMessages` 直接喂给 pi-ai
    // `UserMessage.content`。中途不拍扁、不重命名、不裁剪。
    messages: options.messages.map((m) => ({
      role: m.role,
      content: m.content,
      toolCallId: m.toolCallId,
      toolName: m.toolName,
    })),
    apiKey: route.apiKey,
    baseUrl: route.baseUrl,
    // v1.0.27-pi D — prefer the call-site `api`; fall back to the
    // entry's `api` (which the form populates from the dropdown).
    // Plan 037 v3 §3.2 (D-2) — the providerAuth `api` fallback is
    // gone with the volatile baseUrl/model cache fields.
    api:
      options.api?.trim() ||
      options.modelEntry?.api?.trim() ||
      undefined,
    chatParams: finalParams,
    disableAdaptiveRetry: (options as ChatOptions & { disableAdaptiveRetry?: boolean }).disableAdaptiveRetry,
    // plan 065 G-11：只在**官方网关**这一条分支带上（见 buildRoutedRequest）。
    // 这里是 `undefined`，刻意不在 buildRequest 里放 ——
    // buildRequest 是所有 provider 共用的，放进来就得在每个出口都记得剔除，
    // 而「第三方请求里混进我们的内部 session key」是不能靠记得来防的。
    sessionId: undefined,
  };

  console.log('[LlmClient] buildRequest:', {
    provider: req.provider,
    model: req.model,
    apiKey: req.apiKey ? req.apiKey.slice(0, 8) + '...' : '(none)',
    baseUrl: req.baseUrl ?? '(none)',
    msgCount: req.messages.length,
    chatParamKeys: Object.keys(finalParams),
  });

  return req;
}

// ── client ─────────────────────────────────────────────────────────────

/**
 * `buildRequest` + the one credential that cannot come from the ModelEntry.
 *
 * Kept separate from `buildRequest` deliberately: that function is sync and
 * exported (tests + embed() depend on it), while the ddn-hub session token
 * lives behind an **async** account-session read. Rather than making
 * `buildRequest` async — which would ripple through every caller — the
 * gateway case is resolved here, in the one place that owns the async seam.
 *
 * Why the gateway is special: it is the only provider whose key is, by
 * design, NOT in the sidecar's auth.json (ADR-045 §2.1 — the ddn-hub session
 * token must never be persisted). `resolveEntryApiKey()` therefore returns
 * `undefined` for it and nothing ever fills the gap, so the request would go
 * out unauthenticated.
 *
 * ⚠️⚠️ Δ190 更正：这段原来写着「去看 `resolveOfficialGatewayChatApiKey`
 *   拿完整的事故复盘」—— 而那个函数**只有四行**（取 token、trim、返回），
 *   **从来没有过任何复盘**。⇒ 读者要么相信一个不存在的证据，要么白翻一趟。
 *   更要紧的是它**遮住了真正的理由**：规则存在的根据不是「某次事故」，
 *   而是下面这条**结构性事实**，它今天仍然成立且被断言钉着：
 *   **官方网关的 key 只能来自 async 会话读，sidecar 的 auth.json 里永远没有它**
 *   （ADR-045 §2.1）⇒ `buildRequest`（同步、导出、被 embed() 依赖）拿不到，
 *   所以这个 async 接缝是**唯一**能填上它的位置。
 *   行为侧由 `store/__tests__/gatewayChatCredential.test.ts` 钉住
 *   （已登录注入 / 真发到 sidecar / 重试期间复用同一 token /
 *   非网关 provider 不动 / per-call 显式 key 优先 / auth.json 里已有的 key 不动 /
 *   未登录时仍发请求让服务端 401 驱动 / 空白 token 视为登出）。
 *   ⭐ 这里**刻意不写「共 N 条断言」** —— 条数会随新增用例过期而过期，
 *   而过期时没有任何东西会红；列**行为**才既准确又可核对。
 *
 * Rules:
 *   - gateway route + no key on the request → attach the session token;
 *   - an explicit key already present is never overwritten (per-call
 *     overrides win, same rule as `resolveProviderRoute`);
 *   - every other provider is returned untouched — this adds no new branch
 *     to the shared path, it only fills a hole that was there before.
 */
export async function buildRoutedRequest(
  options: ChatOptions,
): Promise<GatewayChatRequest> {
  const req = buildRequest(options);

  // plan 065 §0.0 Δ37 — 官方网关幂等键。
  //
  // 判定放在这里（而不是 sidecar）是因为 sidecar 对「谁是官方网关」零认知：
  // 那是渲染层 ModelEntry 的概念。**不给第三方厂商发这个头** ——
  // 否则等于把我们内部的调用 id 泄露给 OpenAI / Anthropic。
  if (isOfficialGatewayProviderId(req.provider)) {
    // 调用方显式给了就用它（同一逻辑动作的多次 chat() 调用要共用一个键，
    // 典型场景：上层自己做了重试）。否则现生成一个。
    const idempotencyKey = options.idempotencyKey?.trim() || newCallIdempotencyKey();
    // plan 065 G-11：会话标识**只**发给官方网关。
    //
    // ⚠️ 绝不发给第三方厂商：`clawdao:ceo:*` 是我们的内部结构，
    //   发给 OpenAI / DeepSeek 等等于泄露内部拓扑，而且对它们毫无意义。
    const sessionId = options.sessionId?.trim() || undefined;
    if (req.apiKey) return { ...req, idempotencyKey, sessionId };
    const apiKey = await resolveOfficialGatewayChatApiKey();
    if (!apiKey) {
      // Not signed in. Send the request without a key and let the server's
      // 401 drive the existing 「登录已失效，请重新登录」 path — inventing a
      // local error here would duplicate (and eventually drift from) it.
      // 幂等键仍然带上：这次请求会 401、不落账，但键先占住，
      // 万一上层重试时已经登录，命中既有记录也不会重复扣。
      return { ...req, idempotencyKey, sessionId };
    }
    return { ...req, apiKey, idempotencyKey, sessionId };
  }

  if (req.apiKey) return req;
  return req;
}

/** Fallback baseUrl for embed() when the entry carries none (OpenAI default). */
const DEFAULT_EMBEDDINGS_BASE_URL = 'https://api.openai.com/v1';

class LlmClient {
  async chat(options: ChatOptions): Promise<ChatResult> {
    // Plan 037-A — timeoutMs threads through to an AbortSignal on each
    // attempt's fetch; adaptive retry stays the ONLY retry wrapper
    // (dispatch must not add another one around this call).
    //
    // plan 065 Δ117 — `signal` 也必须传下去。`streamChat` 的降级支
    // `streamViaNonStreaming()` 走的就是这里；不传的话，「点停止」在
    // sidecar 没起来 / 版本旧时**完全无效**（上游照烧 token）。
    return callWithAdaptiveRetry(
      await buildRoutedRequest(options),
      DEFAULT_MAX_RETRY_ATTEMPTS,
      options.timeoutMs,
      options.signal,
    );
  }

  /**
   * Plan 037-A — OpenAI-compatible embeddings call.
   *
   * POSTs directly to `{baseUrl}/embeddings` on the provider (the sidecar
   * has no /api/llm/embed endpoint today). Provider/baseUrl/apiKey
   * resolution goes through the SAME `resolveProviderRoute()` as chat —
   * there is no second resolution path.
   */
  async embed(options: EmbedOptions): Promise<EmbedResult> {
    const route = resolveProviderRoute(options.provider);
    const baseUrl = (route.baseUrl ?? DEFAULT_EMBEDDINGS_BASE_URL).replace(/\/+$/, '');
    const url = `${baseUrl}/embeddings`;

    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(route.apiKey ? { Authorization: `Bearer ${route.apiKey}` } : {}),
        },
        body: JSON.stringify({ model: options.model, input: options.input }),
        signal: options.timeoutMs && options.timeoutMs > 0
          ? AbortSignal.timeout(options.timeoutMs)
          : undefined,
      });
    } catch (err) {
      if (isTimeoutError(err)) {
        throw new Error(`LLM embed 请求超时（${options.timeoutMs}ms）：${route.providerId} 未在时限内响应。`);
      }
      throw new Error(
        `LLM embed 请求失败（${route.providerId} ${url}）: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`LLM embed HTTP ${res.status}: ${text.slice(0, 200) || 'unknown'}`);
    }

    const data = (await res.json()) as {
      data?: Array<{ embedding?: number[]; index?: number }>;
      usage?: { prompt_tokens?: number; total_tokens?: number };
    };
    const items = (data.data ?? []).slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const vectors = items.map((d) => d.embedding ?? []);
    if (vectors.length === 0 || vectors.some((v) => v.length === 0)) {
      throw new Error('LLM embed 响应缺少 embedding 数据');
    }
    return {
      vectors,
      usage: data.usage
        ? {
            promptTokens: data.usage.prompt_tokens ?? 0,
            totalTokens: data.usage.total_tokens ?? 0,
          }
        : undefined,
    };
  }

  /**
   * 保留「流式不可用时」的老行为：一次性 `chat()`（带超时 + 自适应重试），
   * 再把整段文本作为**单个** chunk 交出去。
   *
   * 这不是降级方案的凑数，而是**流式的正确性前提**：只要还没收到第一个字节，
   * 重发是安全的；一旦吐过字，重发就会让用户看到两遍内容、
   * 并且在官方网关侧触发第二次落账（plan 065 D5 幂等 / D6 结算）。
   */
  private async streamViaNonStreaming(options: StreamChatOptions): Promise<ChatResult> {
    const result = await this.chat(options);
    options.onChunk(result.text);
    options.onFinish?.(result.text);
    return result;
  }

  /**
   * plan 065 Δ151 —— 「响应不是 SSE」有**两种方向相反**的形态，旧代码当成一种。
   *
   * 旧 sidecar（`stream` 被解构出来、打进日志、然后从不使用的那一版）会
   * **照常跑完一次完整生成**，最后回一个 `application/json`。那不是
   * 「sidecar 没这个能力」，那是**答案已经算好了、正躺在响应体里**。
   * 而调用方看到「不是 SSE」就无条件 `cancel()` 掉它、退回非流式**再发一次**
   * ⇒ 两次生成、**两次落账**，而用户只发了一条消息，界面还白等一整轮。
   *
   * ⭐ Δ116 的 `res.body.cancel()` 只解决了「第一次那个请求**还活着**」，
   * 解决不了「它**已经跑完并落账了**」—— 那种情况下响应体已经完整拿到手，
   * `cancel()` 是空操作。Δ116 的注释把「cancel 了就安全」写成了闭环，
   * 实际只闭环了一半。
   *
   * 所以这里先问一句「这份响应体里是不是已经有一份完整答案」：
   *   · 是 ⇒ 直接用，**不重发**（省一次生成、省一次落账、界面立刻出字）；
   *   · 否（解析失败 / `success:false` / 非 2xx）⇒ 才走原来的退回路径。
   *
   * 形状与 `callGatewayOnce` 成功分支保持一致（`text` / `toolCalls` / `usage`），
   * 否则同一个消费方在「流式」和「退回」两条路上会拿到两种结果对象。
   */
  private async readCompletedJsonAnswer(res: Response): Promise<ChatResult | null> {
    let data: {
      success?: boolean;
      text?: string;
      toolCalls?: Array<{
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }>;
      usage?: ChatResult['usage'];
    };
    try {
      data = (await res.json()) as typeof data;
    } catch {
      // 响应体不完整 / 不是 JSON —— 那正是「sidecar 还没生成完」的样子，
      // 这时候退回重发才是对的。解析失败**不**是错误，往下走即可。
      return null;
    }
    // `success` 缺省或为 false ⇒ 这份响应没有可用的答案，退回重发。
    if (!data?.success) return null;
    return { text: data.text ?? '', toolCalls: data.toolCalls ?? [], usage: data.usage };
  }

  async streamChat(options: StreamChatOptions): Promise<ChatResult> {
    // plan 065 W3.5 / D8 — sidecar 真的流起来了。
    //
    // 消费方契约**一个字都没变**（仍是 onChunk/onFinish/onError + 返回
    // usage），所以 `SessionPanel` 那条既有调用线不需要改：它今天收到的是
    // 一大块文本，改完之后收到的是一串增量。
    //
    // ⚠️ 为什么这条路径**不走** `callWithAdaptiveRetry`：
    // 自适应重试的前提是「还没产生任何对外可见的副作用」。流式一旦吐出
    // 第一个增量，UI 上已经显示了内容，重发会导致内容重复、并在官方网关
    // 侧二次落账。⇒ 重试只允许发生在**首个字节之前**，那正是下面
    // `streamViaNonStreaming` 兜底的区间。
    // ⭐ plan 065 Δ161：降级重发**必须复用同一个幂等键**。
    //
    // 原来这里是 `body: JSON.stringify({ ...(await buildRoutedRequest(options)), stream: true })`，
    // 而重发那一支 `streamViaNonStreaming()` → `chat()` → **又一次** `buildRoutedRequest`。
    // `buildRoutedRequest` 的键是 `options.idempotencyKey?.trim() || newCallIdempotencyKey()`
    // ⇒ 没显式传键时**每次现生成一个** ⇒ 两次拿到**两个不同的键**。
    //
    // 服务端按 `(user_id, consumption_key)` 去重 ⇒ 两个键 = 两次独立调用 = 各记一笔。
    // 而这条降级路径**存在的原因**就是「第一次那个请求可能已经落过账」
    // （Δ151 的注释自己写着「这份回答已经在官方网关侧落过账了」）⇒
    // 最该靠幂等键兜住的场景，恰恰是幂等键失效的场景。
    let routed: Awaited<ReturnType<typeof buildRoutedRequest>> | null = null;
    /**
     * 把第一次那个请求用掉的键带给重发。
     *
     * ⚠️ `routed` 为 `null` ⇒ `buildRoutedRequest` **自己就抛了** ⇒ 第一次请求
     * 根本没发出去 ⇒ 那不是「重发」，是第一次尝试，**用新键才是对的**。
     * 所以这里必须判空，不能无脑塞一个空串（空串会被 `buildRoutedRequest`
     * 的 `?.trim()` 判成 falsy 而现生成，等于没修）。
     */
    const carryIdempotencyKey = (o: StreamChatOptions): StreamChatOptions =>
      (routed?.idempotencyKey ? { ...o, idempotencyKey: routed.idempotencyKey } : o);

    let res: Response;
    try {
      routed = await buildRoutedRequest(options);
      res = await fetchWithAuth('/api/llm/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // ⭐⭐ Δ182：必须走 `toWireBody`。顶层 `temperature` / `maxTokens`
        //   只在它里面从 `chatParams` 派生出来 ——
        //   而**这条才是主路径**（非流式是 `streamViaNonStreaming` 降级支）。
        //   Δ181 只改了 `callGatewayOnce` 那一条，等于把修复修在了降级支上：
        //   用户实际走的流式聊天里，参数依然到不了模型。
        body: JSON.stringify({ ...toWireBody(routed), stream: true }),
        // plan 065 W3.5：用户点「停止」要真的断连。
        // 不带 signal 的话 abort 只置一个 flag，fetch 继续跑、
        // sidecar 继续生成、**token 继续烧** —— 而用户以为已经停了。
        // 断连后 sidecar 的 `c.req.raw.signal` 会触发，中止上游 provider 调用。
        signal: options.signal,
      });
    } catch (err) {
      // 用户主动取消不是错误：**不要**退回非流式再跑一遍（那就白烧一次）。
      if (isAbortError(err)) throw err;
      // sidecar 没起来 —— 退回非流式，那条路有超时与重试。
      return this.streamViaNonStreaming(carryIdempotencyKey(options));
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok || !contentType.includes('text/event-stream') || !res.body) {
      // ⭐ plan 065 Δ151 —— 「不是 SSE」不等于「还没生成完」。
      //
      // 先看第一次的响应体里是不是**已经有一份完整答案**。有就直接用，
      // 不 cancel、不重发：这份回答已经在官方网关侧落过账了（D6），
      // 再发一次就是**同一个用户回合扣两次算力**。
      //
      // 只在 `res.ok` 时考虑：`!res.ok` 是失败响应，里面没有可用答案，
      // 而且那正是「重试有意义」的区间（交给 `callWithAdaptiveRetry`）。
      if (res.ok) {
        const completed = await this.readCompletedJsonAnswer(res);
        if (completed) {
          options.onChunk(completed.text);
          options.onFinish?.(completed.text);
          return completed;
        }
      }

      // ⭐ plan 065 Δ116 — 退回之前必须**先把第一次那个请求中止掉**。
      //
      // 「sidecar 版本旧」这一支最危险：旧 sidecar 会把 `stream: true` 当空气
      // （那正是 `stream` 被解构出来、打进日志、然后**从不使用**的年代），
      // 照常跑完一次完整的 `chat()` 生成，回一个 `application/json`。
      // 客户端判定「老版本」→ 退回非流式 → **再发一次**
      // ⇒ **两次并发生成、两次落账，而用户只发了一条消息。**
      //
      // `res.body.cancel()` 断掉这条连接；Δ115 之后 sidecar 侧
      // `c.req.raw.signal` 会随之触发，把上游那次调用一并中止 —— 三层闭环。
      // 上面 `catch` 分支不用管：那里根本没有 `res` 可关。
      //
      // ⚠️ Δ151 补正：这段只覆盖「**还没跑完**」的旧 sidecar。已经跑完的那种
      //   在上面就 return 了 —— cancel 一个已经完整的响应体是空操作，
      //   保护不了任何东西，却让调用方以为「cancel 过就安全」。
      try {
        await res.body?.cancel();
      } catch {
        /* 响应体可能已被丢弃，忽略 */
      }
      return this.streamViaNonStreaming(carryIdempotencyKey(options));
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let usage: ChatResult['usage'];
    let finished = false;
    let streamError: Error | null = null;

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        // SSE 以空行分帧；sidecar 只发 \n，但代理/网关可能换成 \r\n。
        buffer = buffer.replace(/\r\n/g, '\n');

        let sep = buffer.indexOf('\n\n');
        while (sep !== -1) {
          const frame = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);

          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            let payload: { event?: string; data?: unknown };
            try {
              payload = JSON.parse(line.slice(5).trim());
            } catch {
              continue; // 半个帧 / 非 JSON 心跳，忽略而不是炸掉整条流
            }
            if (payload.event === 'chat') {
              const delta = String(payload.data ?? '');
              if (delta) {
                fullText += delta;
                options.onChunk(delta);
              }
            } else if (payload.event === 'usage') {
              usage = payload.data as ChatResult['usage'];
            } else if (payload.event === 'error') {
              streamError = new Error(String(payload.data ?? 'LLM 流式调用失败'));
            } else if (payload.event === 'finish') {
              finished = true;
            }
          }
          sep = buffer.indexOf('\n\n');
        }
      }
    } catch (err) {
      if (isAbortError(err)) {
        // 用户主动取消：不是错误，也不该由这里发 onError ——
        // 调不调用由调用方决定（它才知道「停止」是不是用户点的）。
        // ⚠️ 这里**绝不能**退回非流式：那就等于取消后又跑一遍，白烧 token。
        throw err;
      }
      // 读到一半断线。**这里绝不重发** —— 服务端已按 D6 结算过已产出的
      // usage，重发就是二次扣费。改为把已收到的部分连同错误一起交出去。
      streamError = err instanceof Error ? err : new Error(String(err));
    }

    if (streamError) {
      options.onError?.(streamError);
      throw streamError;
    }
    if (!finished) {
      const err = new Error('LLM 流在收到结束帧之前就断了');
      options.onError?.(err);
      throw err;
    }

    options.onFinish?.(fullText);
    return { text: fullText, usage };
  }
}

// ── singleton ──────────────────────────────────────────────────────────

export const llmClient = new LlmClient();

// ── compatibility re-exports ────────────────────────────────────────────

export type { ChatOptions, StreamChatOptions, ChatResult, EmbedOptions, EmbedResult };
export { buildRequest };
