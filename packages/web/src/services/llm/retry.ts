/**
 * services/llm/retry.ts — adaptive retry on vendor 4xx param errors.
 *
 * 037-C 收拢自两处：
 *   - services/llm/adaptiveRetryConfig.ts  developer-only env knobs
 *   - services/llm/client.ts (旧 llmClient.ts) 的 `callWithAdaptiveRetry`
 *     （含其私有依赖 `callGatewayOnce` / `GatewayChatRequest` /
 *     `GatewayChatResponse` / `RawGatewayResult`）
 *
 * ── env knobs（原 adaptiveRetryConfig.ts）───────────────────────────
 *
 * History:
 *   - v1.0.25 shipped a user-facing toggle in Settings → 模型管理
 *     (persisted in settings.advancedSettings.llm). Removed per
 *     2026-08-13 ADR-027 amendment: the switch protects users silently
 *     when ON, so surfacing it in the UI only confused non-developers.
 *   - Control is now build/dev-time via Vite env vars, aimed at
 *     developers debugging vendor 4xx failures:
 *
 *       VITE_LLM_AUTO_RETRY_ON_PARAM_ERROR=0|false|off|no  → disable
 *       VITE_LLM_MAX_RETRY_ATTEMPTS=<1-10>                  → cap
 *
 *   Set them in `apps/desktop/.env.local` (gitignored) or inline:
 *   `VITE_LLM_AUTO_RETRY_ON_PARAM_ERROR=0 yarn dev`.
 *
 * Per-call opt-out via `ChatOptions.disableAdaptiveRetry` is unchanged
 * and always wins over these globals.
 *
 * @see docs/adr/027-auto-retry-default-on.md
 */

import { fetchWithAuth } from '../http/gatewayService';
import { CHAT_PARAM_ERROR_PATTERNS } from './chatParams';
import type { ChatResult } from './types';

export const LLM_AUTO_RETRY_ENV = 'VITE_LLM_AUTO_RETRY_ON_PARAM_ERROR';
export const LLM_MAX_RETRY_ENV = 'VITE_LLM_MAX_RETRY_ATTEMPTS';

export const DEFAULT_MAX_RETRY_ATTEMPTS = 3;
export const MAX_RETRY_ATTEMPTS_LIMIT = 10;

const DISABLED_VALUES = new Set(['0', 'false', 'off', 'no']);

/**
 * Resolve the effective max attempt count for `callWithAdaptiveRetry`.
 *
 * Returns 1 when the developer disabled auto-retry (1 attempt = no
 * retry, matching the existing `effectiveMax <= 1` bypass in the
 * gateway). Otherwise returns the env cap when set, else the caller's
 * own `callerMaxAttempts`.
 *
 * Pure function: pass `import.meta.env` in the renderer, or a plain
 * record in tests.
 */
export function resolveAdaptiveRetryMaxAttempts(
  callerMaxAttempts: number,
  env: Record<string, string | undefined> = {},
): number {
  const toggle = env[LLM_AUTO_RETRY_ENV]?.trim().toLowerCase();
  if (toggle && DISABLED_VALUES.has(toggle)) return 1;

  const rawCap = env[LLM_MAX_RETRY_ENV]?.trim();
  if (rawCap) {
    const cap = Number.parseInt(rawCap, 10);
    if (Number.isFinite(cap)) {
      return Math.max(1, Math.min(MAX_RETRY_ATTEMPTS_LIMIT, cap));
    }
  }

  return callerMaxAttempts;
}

// ── wire format (matches sidecar agent-server/src/launcher.ts LlmChatRequest) ────────

export interface GatewayChatRequest {
  provider: string;
  model: string;
  // v1.0.30 — onion 透传。`content` 现在是 `string | ContentBlock[]`（与
  // pi-ai `UserMessage.content` 形状一致），不再被 `flattenContent` 拍扁。
  messages: Array<{
    role: 'user' | 'assistant' | 'system' | 'tool';
    content: string | import('./contentBlock').ContentBlock[];
    toolCallId?: string;
    toolName?: string;
  }>;
  apiKey?: string;
  baseUrl?: string;
  /**
   * v1.0.27-pi D — explicit API protocol override. When set, the
   * sidecar's `pi-chat.ts::resolveModel` synthesizes the model with
   * this api instead of the catalog default. Used by the
   * "API 协议" dropdown in the form so the renderer can route
   * a model like MiniMax-M3 through Anthropic Messages even when
   * the catalog default is OpenAI.
   */
  api?: string;
  /**
   * v1.0.25 fix-llm-chat-params — free-form chat params map (vendor-neutral
   * keys like `temperature`, `max_tokens`, `thinking.budget_tokens`, etc.).
   * The sidecar / pi-ai reads this map and forwards each key to the
   * provider as a wire-format field. Kept loose (Record<string, unknown>)
   * for forward compat with new vendor params.
   *
   * ⚠️⚠️ Δ181：上面最后两句**曾经是假的**。`/api/llm/chat` 的对端（sidecar
   * `launcher.ts`）**只声明并只解构顶层** `temperature` / `maxTokens`，
   * `chatParams` 不在那张表里 ⇒ 这个 map 到达边界就被丢弃。
   * 真相：只有 `temperature` 与 `max_tokens` 真的生效，且是靠
   * `toWireBody` 在**发送时**派生出的顶层字段生效的。
   * 其余键（`top_p` / `seed` / `reasoning.effort` / `thinking.*` / `tools` …）
   * 在这条路上**没有槽位**，属已登记的能力缺口。
   */
  chatParams?: Record<string, unknown>;
  /**
   * plan 065 Δ181 —— wire 形状的**顶层**采样参数。
   *
   * 不由 `buildRequest` 填：它在 `toWireBody` 里从 `chatParams` 派生，
   * 这样重试改写 `chatParams` 之后下一次 attempt 自动跟着变。
   * 声明在这里只是为了让 `GatewayChatRequest` 与 wire 形状对齐。
   */
  temperature?: number;
  maxTokens?: number;
  /**
   * v1.0.25 fix-llm-chat-params — when true, allow automatic retry on
   * vendor 4xx errors via CHAT_PARAM_ERROR_PATTERNS. Defaults to true.
   * Per-call opt-out via `ChatOptions.disableAdaptiveRetry: true`.
   */
  disableAdaptiveRetry?: boolean;
  /**
   * plan 065 §0.0 Δ37 — 官方网关的幂等键（**调用级** UUID）。
   *
   * 由 `buildRoutedRequest` 在**请求构建时一次性**生成并挂在这里，
   * 所以 `callWithAdaptiveRetry` 的每一次 attempt 用的都是同一个键
   * （它只替换 `currentReq` 的 `chatParams`，其余字段靠展开保留）。
   * 这正是幂等要的东西：重试 = 同一次调用，不是两次调用。
   *
   * 粒度是**一次模型调用**而不是「一个用户回合」——
   * CEO 编排里一个回合会展开成很多次模型调用，它们**本来就该各记一笔**。
   * 把它们合并成一个键会让第 2 次之后的调用全部命中幂等而**不扣费**
   * （服务端 `record()` 命中既有记录就不扣），等于白送。
   */
  idempotencyKey?: string;
  /**
   * plan 065 G-11「按会话」—— 一段对话的标识。
   *
   * 透传给官方网关后会落进 `entitlement_consumption.metadata.sessionId`，
   * 「我的权益」据此按会话聚合消耗。**不传就归进匿名桶**，不会被丢掉。
   *
   * 用现有的 session key 原样传（`clawdao:ceo:*` / `clawdao:employee:*`）——
   * CEO 与员工的会话因此天然分开，不需要额外的口径开关。
   */
  sessionId?: string;
}

interface GatewayChatResponse {
  success: boolean;
  text?: string;
  toolCalls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  error?: string;
}

interface RawGatewayResult {
  ok: boolean;
  result?: ChatResult;
  error?: Error;
  bodyText?: string;
  /**
   * plan 065 Δ121 / Δ180 — 服务端回传的**结构化错误码**，用来做**显式**的
   * 不可重试判定。
   *
   * 之前这里没有这个字段，于是「哪些错误不能重试」这件事是**隐式**的：
   * 靠「这些码的响应体碰巧不匹配任何 `CHAT_PARAM_ERROR_PATTERNS`」而正确。
   * 那是承重的巧合 —— 改一句文案就可能让 4xx 变成可重试。
   *
   * ⭐⭐ Δ180：它读出来的**形状曾经是错的**。原来 `extractErrorCode` 只认
   * OpenAI 形状的 `error.code`，而 sidecar 的 `/api/llm/chat` **三个**失败出口
   * 一个都不产那个形状（见下面 `extractErrorCode` 的三种形状）。
   * ⇒ `code` 恒为 `undefined` ⇒ 这张表**从建立到 Δ180 一次都没被查过**。
   */
  code?: string;
}

/**
 * plan 065 Δ121 / G-4「不无限重试」—— **明确**不可重试的结构化错误码。
 *
 * 这些码表示「再发一次必然还是同样的结果」：账号被禁、额度用尽、
 * 日上限打满、模型不在白名单、鉴权失败、DAO 无权访问。
 * 对它们重试既没有意义，也在官方网关侧有**二次落账**风险。
 *
 * ⚠️ 为什么必须是**显式**清单而不是靠 pattern 不匹配：
 * 靠巧合的实现是「文案一改就变」。这个清单一旦与 G-4 的验收
 * （`account_disabled` 不无限重试）对不上，
 * `retryGateReachesWire.test.ts` 会红 —— 它钉的就是这一条。
 *
 * ⭐⭐ Δ180：这张表在建立之后到 Δ180 之间，**一次都没被真正查过**。
 * 原因不是表写错了，是 `code` 压根取不到（`extractErrorCode` 读的形状
 * sidecar 产不出来）⇒ `res.code` 恒 `undefined` ⇒ 这道 `if` 恒假。
 * ⇒ G-4 那段时间是靠「真实文案碰巧不匹配任何 pattern」兜住的，
 * 而**任何一条文案改动、或新加一条 pattern，都会立刻击穿它**。
 * 现在 `code` 真取得到了，`_test.ts` 按**真实 wire 形状**逐码钉住。
 */
export const NON_RETRYABLE_CODES: ReadonlySet<string> = new Set([
  'account_disabled',
  // ⚠️ 这里**曾经**有 `llm_token_revoked`，Δ143 删掉了。
  //   查实：服务端**零命中**（Δ68 已把「不存在 / 已吊销 / 已过期」有意收敛成
  //   同一个 `null` → `INVALID_TOKEN` → `invalid_api_key`），它是一个**死契约** ——
  //   留着会让人以为这个码还在用，而 `gatewayErrorContractLedger.test.ts`
  //   还会把「客户端表 == 服务端会发的码」这条不变式顶红。
  //   ⇒ 与 Δ52/Δ61/Δ68 对 `no_dao_context` 的同一处置：删，不留。
  'insufficient_balance',
  'daily_cap_reached',
  // Δ252：过期是**状态**不是故障 —— 再发一次必然还是同样结果
  // （额度不会因为重发而复活），归 `insufficient_balance` 同档。
  'quota_expired',
  'model_not_in_allowlist',
  'allowlist_not_configured',
  'gateway_disabled',
  'invalid_api_key',
  'dao_access_denied',
  'missing_dao_context',
  'rate_limit_exceeded',
  // ⚠️ Δ143 补两条 —— 「再发一次必然还是同样结果」的**配置/状态**类码。
  //   它们此前**不在**这张表里，而 §Δ143 实测：当时不会真的重发
  //   （重试循环最后 `if (!adjusted) break` 会兜住），所以当时判定为
  //   **承重的巧合**而非活缺陷 —— 正如上面写的「改一句文案就可能让 4xx 变成可重试」。
  //   ⭐ Δ180：真正兜住它们的从来不是这张表（见上面：`code` 取不到），
  //   而是「文案碰巧不匹配 pattern」这一层。现在 `code` 取得到了，
  //   这两条才真的由**码**决定。
  //   ⇒ 与 `gateway_disabled` / `allowlist_not_configured` 同类，显式列进来。
  //
  //   `gateway_not_in_rollout`：W7 灰度排除，是**稳态**（Δ139 加的新码）。
  //   客户端文案刻意不写「稍后重试」（因为重试多少次都不会变）——
  //   若这里不列，文案与行为就互相打脸。
  'gateway_not_in_rollout',
  // ⚠️ Δ196 **撤回** Δ143 加的 `allowlist_disabled`，并更正它当时的理由。
  //   Δ143 的原话是「同族的 `model_not_in_allowlist` 在表里，它不在」——
  //   ⭐⭐ 那个前提是**假的**：服务端只在 `{ allowed: true, reason: 'allowlist_disabled' }`
  //   （**放行**）时产出它，而 controller 只在 `allowed.allowed === false` 时
  //   才把 reason 当错误码 ⇒ **它永远发不出来**。
  //   与其并列的唯一后果是「读起来像活覆盖」。需要它被拒时的防御在
  //   `model_not_in_allowlist` 上（那个是同一条判定里的 `allowed:false` 分支）。
  // `internal_error`：服务端 `_mapError` 的**兜底**桶，意思是「我们不知道哪儿错了」。
  //   自动重试一个未知的失败正是把一次小故障放大成重试风暴的做法，
  //   而 D6「失败不背锅」保证失败的 turn 没计费 ⇒ 重试保护不了钱，只多打一发。
  //   ⚠️ Δ171：它此前**两个清单都不在**（既没登记、也没「刻意不登记」），
  //   归 `gatewayErrorContractLedger.test.ts` 时被那条「每个码都必须被显式归类」
  //   的破坏点顶红 —— 那正是这张表存在的意义。
  'internal_error',
  // ⚠️⚠️ Δ187：`missing_model` —— 服务端 `service/ai/openaiCompat.js:235`
  //   设的 `err.code`，被 `controller/ai/openaiCompat.js:206` 的
  //   `if (error.code) return { code: error.code }` **原样透传**进响应体。
  //
  //   它此前在客户端**三处清单全不在**（`SERVER_EMITTED` / `DELIBERATELY_UNMAPPED`
  //   / 本表）⇒ 账本测试 `gatewayErrorContractLedger.test.ts` 一直绿，
  //   而它是一个**真实的**服务端码。根因见 Δ187：**服务端码是运行时透传的**，
  //   客户端那份「服务端会发出的码」是**手抄**的 ⇒ 抄漏了没人会知道。
  //
  //   ⭐ 为什么**当前不可达也要列**：客户端每次都发 model，所以这条路上
  //   它根本走不到。但「重试决策」是**契约**而不是「当前行为」——
  //   `missing_model` 属于「再发一次必然还是同样结果」那一类
  //   （与 Δ143 那两条同类），必须由**码**决定而不是由「恰好不可达」兜住。
  //   同样的理由让 `classifyGatewaySessionFailure` 把它落 `unknown`
  //   （见 `gatewayErrorContractLedger.test.ts` 的 `DELIBERATELY_UNMAPPED`）。
  'missing_model',
]);

/** JSON 解析，失败返回 undefined（不抛 —— 调用点在错误处理路径上）。 */
function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

/** 从一个**已解析**的值里读码：顶层 `code`，或 OpenAI 形状的 `error.code`。 */
function readCodeFromValue(value: unknown): string | undefined {
  const obj = asRecord(value);
  if (!obj) return undefined;
  for (const candidate of [ obj.code, asRecord(obj.error)?.code ]) {
    if (typeof candidate === 'string' && candidate) return candidate;
  }
  return undefined;
}

/** 把字符串里第一对 `{}` 抠出来（pi-ai 会在前面留 `状态码: ` 前缀）。 */
function jsonRegion(s: string): string | undefined {
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  return start > -1 && end > start ? s.slice(start, end + 1) : undefined;
}

/**
 * 从**真实 wire** 里取结构化错误码。
 *
 * ── 为什么它曾经是错的（Δ180）─────────────────────────────────────────
 * 原来只做一件事：`JSON.parse(bodyText)` 然后读 `error.code`。
 * 而 `callGatewayOnce` 唯一的服务端是 **sidecar**（`fetchWithAuth` 永远打
 * `http://127.0.0.1:<port>`，从不直连 ddn-hub），它的 `/api/llm/chat`
 * **三个**失败出口产出的形状是：
 *
 *   ① `launcher.ts:1173` 400 `{success:false, error:'Missing required fields…'}`
 *   ② `pi-chat.ts:399` 失败**不抛** → `pi-runtime.chat()` 原样返回 →
 *      `launcher.ts:1211` `c.json(result)` ⇒ **HTTP 200** + `{success:false, error}`
 *      —— 这才是网关错误到达客户端的**主通道**
 *   ③ `launcher.ts:1214` catch 500 `{success:false, error: err.message}`
 *
 * 三个都**没有** `error.code`（`error` 是字符串）⇒ 旧实现恒返回 `undefined`
 * ⇒ `NON_RETRYABLE_CODES` 一次都没被查过。判别格实测：不可重试的码 +
 * 命中参数 pattern 的正文，在 ②③ 上各发 **3 次**，只有 OpenAI 形状才 1 次
 * —— 而那个形状 sidecar 产不出来。
 *
 * ── 三种形状 ────────────────────────────────────────────────────────
 *   ① OpenAI：`{"error":{"code":"…"}}` —— 直连 OpenAI 兼容端点时才有
 *   ② 包裹串：`{"success":false,"error":"402: {\"code\":\"…\"}"}`
 *   ③ 裸串：`402: {"code":"…"}` —— `!data.success` 分支直接把 `data.error` 当 body
 *
 * ⚠️ 为什么不改成「让 sidecar 回结构化码」：sidecar 那侧手里也只有
 * `err.message`（一个字符串），照样要解析一遍 —— 只是把解析挪到对面，
 * 还多一条跨仓契约 + 一次 `bin/launcher.js` 重建。判据留在**做决定的一侧**。
 */
export function extractErrorCode(bodyText: string | undefined | null): string | undefined {
  if (!bodyText) return undefined;
  const parsed = tryParseJson(bodyText);

  // 形状 ①：body 本身就是 JSON
  const direct = readCodeFromValue(parsed);
  if (direct) return direct;

  // 形状 ②③：钻进（可能带 `状态码: ` 前缀的）字符串里，把 `{…}` 抠出来再解一次。
  const nested = asRecord(parsed)?.error;
  const sources = [ bodyText, ...(typeof nested === 'string' ? [ nested ] : []) ];
  for (const src of sources) {
    const region = jsonRegion(src);
    if (region === undefined) continue;
    const code = readCodeFromValue(tryParseJson(region));
    if (code) return code;
  }
  return undefined;
}

// ── wire body：chatParams → 顶层 temperature / maxTokens（Δ181）──────────

/** 数值判定：`0` 是**合法**值（`temperature: 0` = 确定性），不能按真值过滤。 */
const asFiniteNumber = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

/**
 * plan 065 Δ181 —— 渲染层的词汇是 `chatParams`，**wire 的词汇是顶层字段**。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────
 * 侧车 `launcher.ts` 的 `LlmChatRequest` 只声明了 `temperature` / `maxTokens`
 * 两个槽，并且**只解构顶层** —— `chatParams` 压根不在那张表里。
 * 而客户端 `buildRequest` 把一切都塞进 `chatParams`
 * （`temperature` / `max_tokens` / `tools` / `reasoning.effort` / …），
 * **顶层一个都不填**。实测 `req.temperature === undefined`。
 *
 * ⇒ 用户在模型管理页配的温度、上下文里配的 maxTokens，
 *   **从来没有到达过模型调用**。连自适应重试的 `adjust()` 也是空转 ——
 *   它改的是 `chatParams`，而那个字段在边界上被丢弃
 *   ⇒ 重试发出去的是**逐字相同**的请求。
 *
 * ── 为什么在**发送时**派生，而不是在 `buildRequest` 里填一次 ──────────
 * ⭐ 重试会改写 `chatParams`（`pattern.adjust` 改 `temperature` / `max_tokens` /
 * 删 `reasoning.effort`）。若在构建时填一次，**第二次 attempt 拿到的仍是旧值**
 * —— 那正是「每一跳都接上了、跨跳没接上」。放在 `callGatewayOnce` 里，
 * 每次发送都从**当次**的 `chatParams` 派生 ⇒ 调整自动生效。
 *
 * ⚠️ 只映射这两个键：侧车的接口里**只有**这两个槽。
 * 其余键（`top_p` / `seed` / `stop_sequences` / `response_format` /
 * `reasoning.effort` / `thinking.*` / `tools`）在 `/api/llm/chat` 这条路上
 * **没有对应槽位**，属已登记的能力缺口，不在这里猜着映射。
 */
export function toWireBody(req: GatewayChatRequest): Record<string, unknown> {
  const params = req.chatParams ?? {};
  const temperature = asFiniteNumber(params.temperature);
  const maxTokens = asFiniteNumber(params.max_tokens);
  return {
    ...req,
    ...(temperature !== undefined ? { temperature } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  };
}

/**
 * Plan 037-A — distinguish an AbortSignal.timeout() abort from generic
 * network failures so callers see 「超时」 instead of a misleading
 * "无法连接到 Agent服务". The only AbortSignal source on this path is
 * the timeout, so AbortError is treated the same.
 *
 * Matched by `name` rather than `instanceof Error`: DOMException does
 * not extend Error on every runtime (Node), so an instanceof check
 * would silently miss real timeout aborts.
 */
export function isTimeoutError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null | undefined)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
}

/**
 * 用户**主动**取消（点「停止」）——与「超时」是两件事。
 *
 * plan 065 W3.5：接上真流式后必须有这个区分。
 * `isTimeoutError` 把 `AbortError` 也算进去，所以不能拿它判「用户取消」——
 * 判错的后果是**取消之后又退回非流式重跑一遍**，那等于白烧一次 token。
 */
export function isAbortError(err: unknown): boolean {
  return (err as { name?: unknown } | null | undefined)?.name === 'AbortError';
}

const toError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));
const noop = () => {};

/**
 * 把「本次 attempt 的超时」与「用户主动取消」合成**一个**信号。
 *
 * plan 065 Δ117。修的是：`callGatewayOnce` 原本只造 `AbortSignal.timeout`，
 * 把调用方传下来的 `signal` 整个丢掉了 —— 于是「点停止」在**非流式**链路上
 * 完全无效（`streamChat` 的降级支正是走这条）。
 *
 * ⚠️ 为什么不用 `AbortSignal.any([...])`：它要 **Safari 17.4+**，
 * 而本仓已经背着 Safari 16 兼容欠账（Δ102），不该再叠一个运行时门槛。
 *
 * ⭐ 手写合成还顺带保住了**错误归因**——这才是关键：
 *   · 超时 ⇒ `AbortSignal.timeout` 的 reason 是 `TimeoutError` ⇒ 原样转发；
 *   · 取消 ⇒ 调用方 signal 的 reason 是 `AbortError` ⇒ 原样转发。
 * 两者合进一个 controller 时必须转发 `reason` 而不是无参 `abort()`，
 * 否则「用户取消」会退化成默认的 `AbortError` 之外的糊弄，
 * 而 `isTimeoutError` 与 `isAbortError` 就再也分不开了。
 */
export function composeAttemptSignal(
  timeoutMs?: number,
  callerSignal?: AbortSignal,
): { signal: AbortSignal | undefined; dispose: () => void } {
  const useTimeout =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0;

  if (!useTimeout && !callerSignal) return { signal: undefined, dispose: noop };
  // 只有超时：直接用 AbortSignal.timeout（自带弱引用计时器，无需清理）。
  if (!callerSignal) return { signal: AbortSignal.timeout(timeoutMs as number), dispose: noop };

  const controller = new AbortController();
  const offs: Array<() => void> = [];

  const hook = (src: AbortSignal) => {
    const onAbort = () => controller.abort(src.reason);
    if (src.aborted) {
      onAbort();
      return;
    }
    src.addEventListener('abort', onAbort, { once: true });
    offs.push(() => src.removeEventListener('abort', onAbort));
  };

  if (useTimeout) hook(AbortSignal.timeout(timeoutMs as number));
  hook(callerSignal);

  return {
    signal: controller.signal,
    // 每次 attempt 最多 10 次（MAX_RETRY_ATTEMPTS_LIMIT），监听器不清会累积。
    dispose: () => offs.forEach((f) => f()),
  };
}

async function callGatewayOnce(
  req: GatewayChatRequest,
  timeoutMs?: number,
  callerSignal?: AbortSignal,
): Promise<RawGatewayResult> {
  const { signal, dispose } = composeAttemptSignal(timeoutMs, callerSignal);
  try {
    let res: Response;
    try {
      res = await fetchWithAuth('/api/llm/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // ⭐ Δ181：必须走 `toWireBody` —— 顶层 `temperature` / `maxTokens`
        //   在这里才从 `chatParams` 派生出来。直接 `JSON.stringify(req)`
        //   会把它们整个丢掉（而重试改的恰恰是 `chatParams`）。
        body: JSON.stringify(toWireBody(req)),
        signal,
      });
    } catch (err) {
      // ⭐ 用户主动取消**不是超时**，而且**绝不能重试**（重发 = 白烧一次 token）。
      //
      // 判据必须是「调用方那个 signal 有没有被 abort」，不能直接用
      // `isTimeoutError(err)`：它**故意**把 `AbortError` 也算成超时
      // （为了兼容 `AbortSignal.timeout`），所以用户点「停止」会被报成
      // 「Agent服务未在时限内响应」—— 而按那条提示，用户会合理地**再点一次重试**。
      if (callerSignal?.aborted) {
        return { ok: false, error: toError(err), bodyText: '' };
      }
      if (isTimeoutError(err)) {
        const budget =
          typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
            ? `（${timeoutMs}ms）`
            : '';
        // ⚠️ 原来直接插值 `${timeoutMs}`，没设超时时会给用户看
        //    「LLM 请求超时（undefinedms）」—— 一个没人看得懂的报错。
        return {
          ok: false,
          error: new Error(`LLM 请求超时${budget}：Agent服务未在时限内响应。`),
          bodyText: '',
        };
      }
      return {
        ok: false,
        error: new Error(
          `无法连接到 Agent服务: ${err instanceof Error ? err.message : String(err)}。` +
            `请检查 Bun sidecar 是否已启动。`,
        ),
      };
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      // Δ121：把结构化错误码带出去，供重试层做**显式**的不可重试判定。
      const code = extractErrorCode(text);
      if (res.status === 401) {
        return { ok: false, error: new Error('Agent服务 鉴权失败'), bodyText: text, code };
      }
      return {
        ok: false,
        error: new Error(`Agent服务 error ${res.status}: ${text || 'unknown'}`),
        bodyText: text,
        code,
      };
    }

    const data = (await res.json()) as GatewayChatResponse;
    if (!data.success) {
      console.error('[LlmClient] chat failed:', data.error);
      // ⭐ Δ180 —— 这条分支原来**根本不填 `code`**（只有 `!res.ok` 那条填），
      // 而它才是网关错误到达客户端的**主通道**（sidecar 对 pi-chat 的失败
      // 不抛，`pi-runtime.chat()` 原样返回 `{success:false,error}` ⇒ HTTP 200）。
      // ⇒ 不可重试的码在这条最常见的通道上被无条件忽略。
      return {
        ok: false,
        error: new Error(data.error || 'Unknown LLM error'),
        bodyText: data.error,
        code: extractErrorCode(data.error),
      };
    }

    return {
      ok: true,
      result: {
        text: data.text ?? '',
        toolCalls: data.toolCalls ?? [],
        usage: data.usage,
      },
    };
  } finally {
    dispose();
  }
}

/**
 * v1.0.25 fix-llm-chat-params — call with adaptive retry on param errors.
 *
 * Wraps `callGatewayOnce`. On 4xx, matches the response body against
 * `CHAT_PARAM_ERROR_PATTERNS` and mutates the request before retrying
 * (up to `maxAttempts` total). The retry mutates the *request payload*
 * (`chatParams` map), not the model entry — the entry is the long-term
 * source of truth, but adaptive retry is per-call.
 *
 * Opt-out (per-call):
 *   - `req.disableAdaptiveRetry = true` (set by callers via
 *     `ChatOptions.disableAdaptiveRetry`) bypasses retry entirely.
 *   - `maxAttempts = 1` also bypasses retry.
 *
 * Global opt-out (developer-only env, ADR-027 amendment 2026-08-13):
 *   - `VITE_LLM_AUTO_RETRY_ON_PARAM_ERROR=0|false|off|no` turns this
 *     into a thin pass-through (1 attempt) regardless of caller intent.
 *   - `VITE_LLM_MAX_RETRY_ATTEMPTS=<1-10>` overrides the attempt cap.
 *   Both are build/dev-time Vite vars (`.env.local`); the user-facing
 *   settings toggle was removed because it confused non-developers.
 */
export async function callWithAdaptiveRetry(
  req: GatewayChatRequest,
  maxAttempts: number = 3,
  /**
   * Plan 037-A — per-call timeout (ms) applied to every attempt's fetch
   * via AbortSignal.timeout. Undefined = no explicit timeout (legacy).
   */
  timeoutMs?: number,
  /**
   * plan 065 Δ117 — 用户主动取消（点「停止」）。
   *
   * 刻意**不**挂在 `req` 上：`req` 会被 `JSON.stringify` 成 wire body，
   * 塞 `AbortSignal` 进去等于把它序列化出去。所以只能走独立参数。
   */
  signal?: AbortSignal,
): Promise<ChatResult> {
  // `import.meta.env` is injected by Vite in the renderer; the `?? {}`
  // keeps plain-node harnesses (where `env` is undefined) on defaults.
  const effectiveMax = resolveAdaptiveRetryMaxAttempts(
    maxAttempts,
    (import.meta.env ?? {}) as Record<string, string | undefined>,
  );

  if (req.disableAdaptiveRetry || effectiveMax <= 1) {
    const once = await callGatewayOnce(req, timeoutMs, signal);
    if (!once.ok) throw once.error!;
    return once.result!;
  }

  let currentReq: GatewayChatRequest = { ...req, chatParams: { ...(req.chatParams ?? {}) } };
  let lastError: Error | undefined;

  for (let attempt = 1; attempt <= effectiveMax; attempt++) {
    const res = await callGatewayOnce(currentReq, timeoutMs, signal);
    if (res.ok && res.result) return res.result;

    lastError = res.error;

    // ⭐ Δ121 / G-4 —— 明确不可重试的码，**立刻停手**。
    // 放在「取消之后」之前：取消时 `lastError` 已经是 AbortError，语义更贴切。
    if (res.code && NON_RETRYABLE_CODES.has(res.code)) break;

    // ⭐ Δ117 — 用户取消后**立刻停手**。
    // 与下面的「参数错误才重试」是两种不同的理由：那条重发是**免费的**
    // （厂商 4xx 拒绝了，第一次压根没生成）；而用户取消后重发，
    // 上一次很可能正在**花着钱生成** ⇒ 重发就是两次落账。
    if (signal?.aborted) break;

    // On the last attempt we don't retry; throw the original error
    if (attempt >= effectiveMax) break;

    const body = res.bodyText ?? '';
    let adjusted = false;
    for (const pattern of CHAT_PARAM_ERROR_PATTERNS) {
      if (pattern.match.test(body)) {
        const newParams = pattern.adjust({ ...(currentReq.chatParams ?? {}) });
        if (newParams) {
          console.warn(
            `[LlmClient] ${pattern.describe} (attempt ${attempt}/${effectiveMax})`,
          );
          currentReq = { ...currentReq, chatParams: newParams as Record<string, unknown> };
          adjusted = true;
          break;
        }
      }
    }
    if (!adjusted) break; // Unrecognized error → surface to caller
  }

  throw lastError ?? new Error('Retry exhausted');
}
