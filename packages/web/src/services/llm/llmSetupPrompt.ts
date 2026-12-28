/**
 * Cross-surface "LLM is not configured" detector + prompt event.
 *
 * The first-run error can be raised from several independent paths
 * (CEO chat, employee sessions, overlay voice). Keep the detector and
 * the UI event in one module so every path opens the same guided modal.
 *
 * Security note: only the reason enum is put on the event. Raw provider
 * errors can contain account/project identifiers and must not be cached
 * or forwarded to the UI layer.
 */

import {
  parseGatewayAvailableModels as parseAvailableModels,
  parseRejectedModelKeyFromText,
  buildModelNotAllowedCopy as composeModelNotAllowedCopy,
} from './gatewayModelDetail';
// ⭐ v1.0.38 —— 上下文溢出（另一类失败；判定与文案在独立模块，本文件有 800 行硬门禁）
import { CONTEXT_OVERFLOW_COPY, isContextOverflowText } from './contextOverflow';

export const LLM_REQUIRED_EVENT = 'clawdao:llm-required';

/** Official help center. The provider-setup / "apply your own API key"
 *  guide lives under this entry (Q-8, confirmed 2026-09-21). */
export const LLM_SETUP_DOC_URL = 'https://limschain.com/helps';

export type LlmSetupReason =
  // ── 本地未配置（沿用既有三种）────────────────────────────────────
  | 'no-model'
  | 'no-api-key'
  | 'unknown'
  // 2026-10-11 新增 —— 「开了官方算力但还没登录 DDN」。
  // 复用 `no-model` 会让一个已配置好模型的用户去重新配模型；
  // 复用 `no-api-key` 会让他去填一个**根本用不上的** API Key
  // （官方算力用的是会话令牌，不是他填的 Key）。
  // ⇒ 用户该做的动作只有一件：登录。
  | 'no-login'
  // ── 官方算力（DDN 网关）专用，对应服务端错误码 ──────────────────────
  //
  // 每一个都对应用户**该做什么完全不同**的动作，所以必须分开：
  //   balance-exhausted   → 算力用完，要充 / 续 / 切自有 Key
  //   daily-cap           → 今日额度用完，**明天自动恢复**，不是钱没了
  //   model-not-allowed   → 选的模型官方没开，换一个或问运营
  //   gateway-unavailable → 平台侧故障/未配置，**用户做什么都没用**，
  //                         只能重试；绝不能让用户以为自己配错了
  | 'balance-exhausted'
  | 'daily-cap'
  | 'model-not-allowed'
  | 'gateway-unavailable'
  //   429 — 被限流。用户**能**做点什么（等一会儿），
  //   所以既不是「钱没了」也不是「平台坏了」，得单列：
  //   复用前两者中的任何一个都会给出错误引导
  //   （「明天恢复」或「你的设置有问题」），而这两句在这里都是假的。
  | 'rate-limited'
  //   401 — 账号被平台停用（plan 065 Δ42）。
  //        复用 `no-api-key` 会让用户去「配置 API Key」—— 他已经配好了，
  //        照着做只会反复失败；复用 `gateway-unavailable` 说的是「平台侧问题」，
  //        会把责任指向平台，而这是**平台主动停用**的结果。
  | 'account-disabled'
  //   403 — 算力账本按 DAO 分账，而这个账号不在目标 DAO 里
  //        （plan 065 Δ61，D10 隔离）。用户该做的是**找该组织的 owner
  //        把他加进去**，或换一个 DAO。
  //        复用任何一个已有 reason 都是错的：
  //          no-api-key        → 「去配置 API Key」，他配好了
  //          gateway-unavailable → 「平台侧问题」，责任指错方向
  //          unknown           → 「模型尚未配置，还差一步」—— 把**账号权限问题**
  //                              说成用户的配置问题（失败不背锅）
  | 'dao-access-denied'
  // 503 — W7 灰度：这个 DAO 不在 `entitlement.gateway.daoAllowlist` 里。
  //      与 `dao-access-denied` 是**两件事**，别合并：他**确实是**成员，
  //      只是这个组织还没被开放。
  //      复用任何已有 reason 都是错的：
  //        model-not-allowed → 「换一个已开放的模型」—— 模型是好的，换一万个也一样
  //        gateway-unavailable → 「稍后重试即可」—— 灰度是**状态**不是故障，
  //                              重试多少次都不会变，那是骗用户反复点
  //        unknown → 「原因暂未识别」—— 诚实但没用，而原因其实完全可识别
  | 'gateway-not-in-rollout'
  // 402 — 额度**过期**（plan 065 Δ252）。与 `balance-exhausted` 是两件事：
  //      一个是「你烧完了」，一个是「到期作废了、且过期的东西**永远不会自己好**」。
  //      复用任一已有 reason 都是错的引导：
  //        balance-exhausted → 「去充值 / 续费」—— 他不是用完的，是**还没来得及用**
  //        daily-cap         → 「明天自动恢复」—— 过期**永远不会**恢复
  //      而服务端此前只发 `insufficient_balance`（= balance-exhausted），
  //      于是一个「7 天赠送一次没用、今天刚过期」的用户被告知「你把 100 万烧掉了」。
  | 'quota-expired';

export interface LlmRequiredDetail {
  reason: LlmSetupReason;
}

const CONFIG_ERROR_PATTERNS: RegExp[] = [
  /\bno api[ _-]?key\b/i,
  /\bmissing api[ _-]?key\b/i,
  /\bapi[ _-]?key\b\s*(?:is\s*)?(?:not found|missing|invalid|required|empty)/i,
  /(?:not found|missing|invalid|required|empty)\s+(?:for\s+)?(?:the\s+)?api[ _-]?key/i,
  /\bapikey\b/i,
  /\bno credentials?\b/i,
  /\bnot authenticated\b/i,
  /未配置.{0,8}(?:模型|api\s*key|api\s*密钥|密钥)/i,
  /(?:模型|api\s*key|api\s*密钥|密钥).{0,8}未配置/i,
  /模型配置/,
];

/**
 * 把「任意形态的网关错误」压成一段**可供正则匹配的文本**。
 *
 * ── 为什么需要它（Δ56）──────────────────────────────────────────────────
 * 两个分类器与 `SessionPanel` 此前各自写着同一行内联提取：
 *
 *   const message = input instanceof Error ? input.message : String(input ?? '');
 *
 * 对 `string` 与 `Error` 它是对的（**当前线上也只有这两种**），
 * 但只要 `input` 是**结构化对象**，`String(obj)` 就是 `"[object Object]"` ——
 * 于是 `classifyGatewaySessionFailure` 只能返回 `'unknown'`，
 * 用户看到的又是「模型尚未配置」。那正是 Δ51 刚修掉的那个 bug，
 * 只不过这次坏在**更上游一层**：分类器没问题，喂进去的东西是空的。
 *
 * ── 当前为什么还不出事（查过的，不猜）────────────────────────────────────
 * 链路上唯一的 IPC 出口是 `src-tauri/src/commands/gateway.rs` 的
 * `gateway_prompt`，签名是 `Result<String, String>` ——
 * Tauri 把 `Err(String)` 序列化成**纯字符串**，所以运行时收到的确实是字符串。
 * 测试里有一条**跨语言契约钉**守着这个签名（见 extractGatewayErrorText.test.ts）：
 * 一旦有人把 Rust 侧改成 `Err(结构体)`，Tauri 就会把对象递到前端，
 * 这时全靠这个函数兜底，否则静默退化成 `[object Object]`。
 *
 * ── 为什么值得为「还没发生的情况」写这段 ─────────────────────────────────
 * 因为它便宜、无副作用，且把「以后换传输层 / 换错误格式」从一次线上事故
 * 降级成一次单测通过。反过来，**不写**这段的代价是：
 * 换传输层之后没有任何东西会红，只会在用户面前复现一次 Δ51。
 */
export function extractGatewayErrorText(input: unknown): string {
  if (input === null || input === undefined) return '';

  if (typeof input === 'string') return input;
  if (typeof input === 'number' || typeof input === 'boolean') return String(input);

  if (input instanceof Error) {
    return input.message || String(input.name || 'Error');
  }

  if (typeof input === 'object') {
    // 依次尝试常见的「消息载体」。`message` 排第一，因为 Error 的字段名就叫它；
    // 之后是本仓/网关常见的几种包法。
    const carriers: unknown[] = [
      (input as { message?: unknown }).message,
      (input as { msg?: unknown }).msg,
      (input as { error?: unknown })?.error,
      (input as { body?: unknown }).body,
      (input as { data?: unknown })?.data,
      (input as { detail?: unknown }).detail,
    ];

    for (const carrier of carriers) {
      if (typeof carrier === 'string' && carrier.trim()) return carrier;
      // 嵌套一层（`{error:{message}}` / `{data:{error:{message}}}`）——
      // 限制深度 2，避免对环状结构死循环。
      if (carrier && typeof carrier === 'object') {
        const nested = extractGatewayErrorText(carrier);
        if (nested && nested !== '[object Object]') return nested;
      }
    }

    // 兜底：**绝不能**返回 '[object Object]'。JSON 至少还带着 code 与文案，
    // 正则仍有机会命中；`[object Object]` 则必然什么都匹配不上。
    try {
      return JSON.stringify(input) ?? '';
    } catch {
      return '';
    }
  }

  return String(input);
}

/**
 * Gateway error codes the DDN gateway can return.
 *
 * Mirrors ddn-hub `service/ai/openaiCompat.js` / `controller/ai/openaiCompat.js`.
 * Kept as literals here (rather than importing a shared package) because the
 * two repos ship independently; the pinned test is what keeps them honest.
 */
export const GATEWAY_ERROR_REASONS: Record<string, LlmSetupReason> = {
  // 402 — OpenAI-ecosystem convention for quota/billing problems.
  insufficient_balance: 'balance-exhausted',
  // 402 — 额度**过期**（plan 065 Δ252）。服务端 `consumption.precheck()`
  //   在「可用为 0 且存在 tokens>0 的过期行」时发这个码，
  //   与 `insufficient_balance`（真的烧光了）严格分开。
  //   ⭐ 归 `balance-exhausted` 的话，引导是「去充值 / 续费」——
  //     对一个**一次都没用过**、只是 7 天到期的用户，那是在指控他；
  //   ⭐ 归 `daily-cap` 更糟：那句写的是「明天自动恢复」，而过期永远不会恢复。
  quota_expired: 'quota-expired',
  // 402 — single-account daily cap. Quota returns tomorrow; nothing is lost.
  daily_cap_reached: 'daily-cap',
  // 403 — the entry is outside the server-side cost allowlist.
  model_not_in_allowlist: 'model-not-allowed',
  // ⚠️ Δ196：`allowlist_disabled` **刻意不在本表**。它在服务端
  //   `service/ai/openaiCompat.js` 只以 `{ allowed: true, reason: … }`（**放行**）产出，
  //   而 controller 只在 `allowed.allowed === false` 时才把 reason 当错误码
  //   ⇒ **它永远到不了响应体**。留着会让「每个 reason 都对应一个真实错误码」失真。
  //   守卫：`allowReasonIsNotErrorCode.test.ts`。
  // 500 — 服务端 `_mapError` 的**兜底**码（`controller/ai/openaiCompat.js:203`），
  // 也在事件白名单里。Δ171：它此前**既不在本表、也不在账本的「刻意不登记」清单** ——
  //   于是 500 走到客户端是 `isGuided=false`，而调用点把 `false` 读成
  //   「sidecar 不可达」⇒ **静默重跑一次请求**。
  //   ⭐ 与 502 的 `upstream_error` 归同一档：两者都是「用户做什么都没用」，
  //   差别只是 502 厂商侧、500 我们自己侧 —— 归一档不损失任何引导精度。
  //   复用到 `unknown` 则是「原因暂未识别」，而原因其实完全可识别（我们挂了）。
  internal_error: 'gateway-unavailable',
  // 503 — operator misconfiguration: ENTITLEMENT_GATEWAY_ALLOWED_MODELS unset.
  allowlist_not_configured: 'gateway-unavailable',
  // 503 — emergency kill switch.
  gateway_disabled: 'gateway-unavailable',
  // 401 — token revoked / expired. 用户该做的是重新登录 / 换 Key。
  invalid_api_key: 'no-api-key',
  // 401 — 平台**主动停用**了该账号（plan 065 Δ42）。
  // 与上面的 token 失效必须分开：让一个被停用的用户去「重新配置 API Key」
  // 是错误的引导 —— 他已经配好了，照着做只会反复失败；
  // 而复用 `gateway-unavailable` 说的是「平台侧问题」，
  // 会把责任指向平台，可这恰恰**是**平台主动做的动作。
  // 正确引导只有一个：联系客服。
  account_disabled: 'account-disabled',
  // 429 — 请求频率闸门（服务端 W6 / R-3）。
  //
  // ⚠️ 原注释写着「带上 Retry-After，客户端能算出『多久后再试』，
  //   用户就不必反复手点」—— **那描述的是一个我们并不具备的能力**：
  //   全仓 `retry-after` 只有这一行注释，**没有任何代码读它**
  //   （plan 065 Δ124 实测）。而 429 在 `NON_RETRYABLE_CODES` 里
  //   ⇒ 客户端**刻意不自动重试**，收到即分类成下面这个 reason 交给用户。
  //
  //   所以现状是：服务端**按 HTTP 契约**带 `Retry-After`（给第三方
  //   OpenAI 兼容客户端用），**我们自己不消费**。这与下面
  //   `LLMRequiredModal` 的 `rate-limited` 文案是一致的 ——
  //   那条文案讲「等几秒再发就行」而不是「N 秒后自动恢复」，
  //   没有承诺我们没做的事。
  //
  //   若将来要做「按 Retry-After 自动等待后重试」，那是**产品取舍**
  //   （自动重试会与 W3.5「出了首字节绝不重发」和 D6「失败不背锅」
  //   的既有约定打架），需先拍板，不能顺手就加。
  rate_limit_exceeded: 'rate-limited',
  // 403 — 显式指定了一个自己不是成员的 DAO（服务端 appAuth 的
  // `handleGatewayDaoAccessFailure`）。这条**不能**落到 unknown：
  // unknown 的文案是「模型尚未配置 / 还差一步」，会把账号权限问题
  // 说成用户的配置问题，用户照着做一万次也一样。
  dao_access_denied: 'dao-access-denied',
  // 400 — 控制器的 DAO 上下文守卫（`openaiCompat` 三处 `_fail(400, …)`）。
  //   与 `dao_access_denied` 同属「你没有可用的组织上下文」，
  //   引导相同：让用户去加入组织，而不是去改模型配置。
  missing_dao_context: 'dao-access-denied',
  // 503 — W7 灰度排除。与上面 `dao_access_denied` 必须分开：他**确实是**
  //   那个组织的成员，只是这个组织还没进入 `daoAllowlist`。
  //   落进 `model-not-allowed` 是最坏的一种错法 —— 服务端文案里的「未开放」
  //   正好命中下面那条文案兜底，界面会告诉用户「换一个已开放的模型」，
  //   而他的模型没问题，换一万个也一样（这条已被 classifyGatewayError.test.ts
  //   钉成用例，见 W7 灰度 describe）。
  gateway_not_in_rollout: 'gateway-not-in-rollout',
  // ⚠️ 刻意**没有** `no_dao_context`。Δ52 曾在客户端登记过它，
  //   但 Δ61 查实：那个 403 从来没有真的发出去过（helper 的 return 只退了
  //   helper，中间件继续 next()，控制器用 200 覆盖掉了它）；
  //   而把终止接上之后又发现「一个 DAO 都没有」按需求 C **本来就该放行**，
  //   服务端 `handleGatewayDaoContextFailure` 已随之删除。
  //   保留一条指向不存在分支的映射 = 永远走不到的死契约（§10 单一机制）。
  //
  // ── 以下三条是 Δ65 之后按「双向全量清点」补上的（2026-10-01）────────────
  // 判据：服务端**确有发出点**、而客户端没登记 → 用户看到「原因未识别」。
  // 补登记前逐个 grep 过发出点；没有发出点的一律**不**登记
  //（那正是上面 `no_dao_context` 的教训）。
  //
  // 502 — 上游厂商失败。用户设置完全正常，重试即可 → 平台侧口径。
  upstream_error: 'gateway-unavailable',
  // 404 — 模型解析不到（客户端点了一个平台没有的模型）→ 换模型。
  model_not_found: 'model-not-allowed',
  // ⚠️ `llm_token_revoked` **刻意没有登记**，且这是**查实后的结论**（plan 065 Δ68）：
  //   服务端 `apiAccessToken.verify()` 把「不存在 / 已吊销 / 已过期」**有意**收敛成
  //   同一个 `null` → `INVALID_TOKEN` → `invalid_api_key`（用户停用账号是另一条
  //   `account_disabled`，因为那个的用户动作完全不同）。
  //   不再细分：三种情况用户的动作都是「重新拿一个凭证」，再拆只会告诉持有者
  //   「这个密钥曾经有效过」，没有收益。plan §11 那行已同步删除。
  //   曾经缺的**不是**服务端那个码，而是客户端没给 `no-api-key` 写文案 ——
  //   那会把凭证失效说成「模型尚未配置」，已由上面那条 `no-api-key` 文案补齐。
};

/**
 * Classify a gateway failure into a reason enum, or null if it isn't one we
 * have specific guidance for.
 *
 * Why match on text rather than parse a typed payload: the error reaches the
 * renderer through several layers (sidecar fetch → gateway JSON → string
 * error → thrown Error), and the code string survives in the message while the
 * structured body usually does not. Returning `null` for anything unknown is
 * deliberate — the caller then keeps the existing generic handling rather than
 * showing misleading quota advice for an unrelated failure.
 */
export function classifyGatewayError(input: unknown): LlmSetupReason | null {
  const message = extractGatewayErrorText(input);
  if (!message.trim()) return null;

  // ── 结构化 code 快路径（v1.0.32 / plan 065 Δ29）──────────────────────
  // 为什么需要这一条：实测 openai SDK 的 `APIError` 把响应体压成
  //   `${status} ${body.error.message}`
  // 也就是说 **`code` 根本不在 message 里**。一个真实 429 的 message 是
  //   `429 请求过于频繁，请稍后再试`
  // 而 `rate_limit_exceeded` 只在 `err.code` 上。后面那条中文兜底正则
  // 确实能命中，但那是**跨语言隐式契约**：服务端改一次文案，客户端
  // 就在毫无提示的情况下掉进 null（→ 用户看到裸的 429）。
  // 这里直接读 `.code`，把契约从"文案碰巧对得上"变成"错误码相等"。
  // 注意是**先判 code**：它最精确，而文本匹配有误伤面。
  // ⚠️ Δ56：原来写成 `input instanceof Error ? input.code : undefined`，
  //   于是**普通对象带 code 字段时读不到** —— 而 `{ code, message }`
  //   恰恰是结构化网关错误最常见的形状。
  //   本条分支下面那段注释早就写明「code 比文本精确、且不受文案改写影响」，
  //   却在最需要它的形态上失效了。改成任何对象都读。
  const directCode =
    input && typeof input === 'object'
      ? (input as { code?: unknown }).code
      : undefined;
  if (typeof directCode === 'string' && GATEWAY_ERROR_REASONS[directCode]) {
    return GATEWAY_ERROR_REASONS[directCode];
  }

  for (const [code, reason] of Object.entries(GATEWAY_ERROR_REASONS)) {
    if (message.includes(code)) return reason;
  }

  // ── Localized fallbacks ──────────────────────────────────────────
  // Needed because the error usually reaches the renderer as a stringified
  // error BODY, in which case only `message` survives and `code` is gone.
  //
  // ⚠️ Order matters and is load-bearing. These were written against the
  // exact strings ddn-hub emits (see `controller/ai/openaiCompat.js`):
  //   白名单未配置 → '网关模型白名单未配置，请联系管理员'  (operator's fault)
  //   模型不在白名单 → '模型不在可用范围内：<key>'        (user's pick)
  // Both contain 白名单, so the operator-side case has to be tested FIRST
  // or a server misconfiguration gets reported as "this model isn't
  // available, pick another" — sending the user to fix a non-problem.

  // Operator-side: server config / kill switch. User can do nothing.
  if (
    /白名单未配置|请联系管理员|官方算力.{0,8}(暂[时]?不可用|未配置|已关闭|维护中)|网关.{0,6}暂停服务|gateway.{0,10}(disabled|not configured|unavailable)/i
      .test(message)
  ) {
    return 'gateway-unavailable';
  }
  // ⭐⭐ Δ218：**裸 message 形状**下的两条中文文案（code 在 sidecar 那一跳丢失）。
  //
  //   为什么需要：`buildError()` 总是产出 `{error:{message, code, …}}`，
  //   但 sidecar `pi-chat.ts:354/435` 把失败压成 `{success:false, error:<字符串>}`
  //   ⇒ **code 在这一跳丢失**，客户端收到的**真的**可能只有 message。
  //   实测（`crossRepoMessageContract.test.ts`）：这三条在裸 message 下判成 `null`
  //   ⇒ 用户看到裸的「缺少有效身份凭证 / 缺少 DAO 上下文」，
  //   没有任何分类；且 `isGuided=false` 会被读成「sidecar 不可达」⇒ 按 Δ179 **还会重发**。
  //
  //   ⚠️ 位置必须在下面「不在可用范围」那条**之前** ——
  //   「缺少 DAO 上下文」不含「未开放」所以不冲突，但 `invalid_api_key` 的
  //   归因（`no-api-key`）必须早于任何泛化的 `gateway-unavailable` 判定。
  if (/缺少有效身份凭证|无效.{0,4}(凭证|密钥|token)/i.test(message)) {
    return 'no-api-key';
  }
  if (/缺少\s*DAO\s*上下文|无\s*DAO\s*上下文/i.test(message)) {
    return 'dao-access-denied';
  }
  // Daily cap. Must precede the generic quota check — 「今日额度已达上限」
  // also matches 额度, which would otherwise report "money gone".
  if (/日.{0,4}(上限|额度|限额)|daily.{0,6}(cap|limit)/i.test(message)) {
    return 'daily-cap';
  }
  // Plain quota exhaustion.
  if (/额度不足|余额不足|算力不足|算力已用完|quota exceeded|insufficient_quota/i.test(message)) {
    return 'balance-exhausted';
  }
  // W7 灰度排除。**必须排在下面那条之前** ——
  // 服务端文案「你的组织尚未开放官方算力」里的「未开放」会被下面那条
  // `/不在可用范围|白名单|allowlist|未开放|…/` 抢答成 `model-not-allowed`，
  // 于是界面叫用户「换一个已开放的模型」，而他的模型根本没问题。
  // 与 `dao_access_denied` 同属跨语言隐式契约：改服务端文案要同步改这里。
  if (
    /尚未开放官方算力|组织.{0,6}(未|尚未)开放|not.{0,10}(in|enabled for).{0,20}rollout|gateway_not_in_rollout/i
      .test(message)
  ) {
    return 'gateway-not-in-rollout';
  }
  // User picked something the platform hasn't opened.
  if (/不在可用范围|白名单|allowlist|未开放|不支持该模型/i.test(message)) {
    return 'model-not-allowed';
  }
  // Throttled. 判定放在最后：它最容易被别的文案误伤
  //（「请稍后再试」也可能出现在平台故障的文案里），
  // 所以前面几条更具体的先判。
  if (/too many requests|rate.?limit|请求过于频繁|发得太快|rate_limit_exceeded/i.test(message)) {
    return 'rate-limited';
  }
  // DAO 上下文被拒（Δ61）。放在最后：前几条都不匹配时才会到这里。
  // ⚠️ 服务端的英文文案里**不含 code 串**（`You are not a member of …`），
  //   所以上面那条 `message.includes(code)` 循环认不出它 ——
  //   而 code 被 openai SDK 压掉时，输入里就只剩这句文案了。
  //   与 `insufficient_balance` 一样，这是跨语言隐式契约：改文案要同步改这里。
  if (
    /not a member of|不是.{0,8}(组织|Dao|DAO).{0,8}成员|无.{0,4}(该|此).{0,4}(组织|Dao|DAO)|dao_access_denied|no_dao_context/i
      .test(message)
  ) {
    return 'dao-access-denied';
  }

  return null;
}

export function isLlmConfigError(input: unknown): boolean {
  const message = input instanceof Error ? input.message : String(input ?? '');
  if (!message.trim()) return false;
  return CONFIG_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

/**
 * 会话面板那条「配置类失败」分支的 reason 判定（Δ51）。
 *
 * 这里的输入是**已经判定为配置类失败**的消息，所以本函数只负责
 * 「在这类失败里，到底是哪种」，不再重复判断是否配置类失败。
 *
 * ⚠️ 顺序是本函数存在的全部理由（v1.0.32 / plan 065 Δ51）：
 *   原实现是 `gatewayReason ?? (/no api key/ ? 'no-api-key' : 'unknown')`，
 *   一个二分。问题在于调用方的入口条件里明写着 `/Gateway error.*500/i`
 *   —— 也就是说**网关自己 500** 也会走进这个分支，而二分的结果是
 *   `'unknown'`。`'unknown'` 当时既没有弹窗卡片也没有气泡文案，
 *   两处都落到「模型尚未配置 / 还差一步，配置大模型后员工就能开始工作」。
 *   于是平台侧的故障，被原样转述成用户的配置问题。
 *
 * `'gateway-unavailable'` 的卡片和文案本来就写着「平台侧的临时问题，
 * 你的设置完全正常，不需要做任何改动」—— 只是从来没接上。
 *
 * 与 `classifyGatewayError` 放在一起是为了**一处真相源**：
 * 这两个函数是同一件事的两级（先认错误码，再认消息形状），
 * 拆到组件内部就会出现第二份判定，而第二份正是出问题的那份。
 */
export function classifyGatewaySessionFailure(input: unknown): LlmSetupReason {
  const message = extractGatewayErrorText(input);

  // 1) 结构化错误码最精确，先用它（与 classifyGatewayError 同一口径）。
  const precise = classifyGatewayError(input);
  if (precise !== null) return precise;

  // 2) ⚠️ Δ177：显式的「没配 Key」证据**必须**排在 5xx 快捷分支之前。
  //
  //   查实的形状（sidecar 两处注释都记着）：**「No API key found」是以 500
  //   送达的** —— `pi-runtime` 的日志注释写明那是「empty auth.json + no model
  //   pin」的 FE/sidecar 不一致，性质是**用户侧配置问题**，不是平台故障。
  //
  //   原顺序把 5xx 放在最前，于是 `Gateway error: 500 … No API key found
  //   for openai-codex.` 被判成 `gateway-unavailable`，界面告诉用户
  //   「平台侧临时问题，**你的设置完全正常，不需要做任何改动**」——
  //   而真相是他的凭证压根没配。失败不背锅（D6）在这里被反向违反：
  //   把用户的配置问题说成平台的问题，用户照着「不用改」等一万次。
  //
  //   为什么这不只是措辞：它同时让 `no-api-key` 成为**唯一**在非官方网关下
  //   仍可用的 provider 中性 reason（见 `PROVIDER_NEUTRAL_REASONS`）——
  //   而它偏偏只以 500 形状到达。先判 5xx 就等于把这条理由废掉。
  //
  //   ⭐ 这条顺序是**既有测试** `llm-handler.test.ts` 变红逼出来的，
  //   不是我推出来的（它的夹具就是上面那串真实的 500 形状）。
  //
  //   Δ51 的顾虑不受影响：它要防的是**裸** 5xx 掉进 `'unknown'`，
  //   而裸 5xx 不含任何配置证据，仍由下面第 3 步接住。
  if (/no api[ _-]?key/i.test(message)) {
    return 'no-api-key';
  }

  // 3) 网关 5xx：平台侧故障。前面的显式配置证据没命中时才轮到这里。
  if (/Gateway error.*5\d\d/i.test(message) || /^\s*5\d\d\s/.test(message)) {
    return 'gateway-unavailable';
  }

  // 4) 其余一律 `unknown`，而 `unknown` 的卡片与文案都**不归因于用户配置**
  //    （见 GATEWAY_BUBBLE_COPY 与 LLMRequiredModal 的 GATEWAY_NOTICES）。
  return 'unknown';
}

/**
 * 一个网关失败在**聊天界面**上该怎么处置（Δ64）。
 *
 * 为什么要抽出来：`SessionPanel` 与 `useCeoChat` 曾经各写一份判定，
 * 而两份**不一致** —— CEO 那份把 `classifyGatewayError` 的 `null`
 * 兜底成 `'no-model'`，于是「网关 5xx（平台侧故障）」被说成
 * 「还没有可用的模型」。用户照着去配模型，一万次也不对。
 * 这正是 Δ47/Δ51 已经修过一次、却在另一个界面复现的那类谎报。
 *
 * 单一真相源（§10）：两个界面都调这里，任一处的改动不会让另一处落后。
 *
 * @param message  网关失败的原始文本（SDK 可能已把结构化 body 压成字符串）
 * @returns `isGuided` = 是否该弹引导卡片；`reason` = 卡片与气泡的措辞依据
 */
export function resolveGatewayFailure(message: unknown): {
  isGuided: boolean;
  reason: LlmSetupReason;
} {
  const precise = classifyGatewayError(message);
  const text = extractGatewayErrorText(message);
  // 网关 5xx 也算「该引导」：平台侧故障，需要告诉用户「你的设置没问题」，
  // 而不是弹一个让他去改配置的卡片 —— 但**仍要**给出
  // `gateway-unavailable` 的措辞（由 classifyGatewaySessionFailure 决定）。
  //
  // ⚠️ Δ171 补正：末行原来写成 `/^\s*5\d\d\s/`，要求状态码后面跟**空白**。
  //   而真实 wire 形状是 `${status}: ${JSON}`（**冒号**）——
  //   实跑真 SDK 取证：`pi-ai/utils/error-body.js` 的 `formatProviderError`
  //   在无 prefix 时产出 `` `${norm.status}: ${norm.body}` ``。
  //   ⇒ 那条分支对官方网关**一次都没成立过**，而它本来要兜的
  //   `internal_error`（500）正好落在缺口里 ⇒ 500 静默重跑。
  //   现在 `[:\s]` 同时认两种形状。
  const isGuided = precise !== null
    || isLlmConfigError(text)
    || /Gateway error.*5\d\d/i.test(text)
    || /^\s*5\d\d[:\s]/.test(text);
  if (!isGuided) return { isGuided: false, reason: 'unknown' };
  return { isGuided: true, reason: classifyGatewaySessionFailure(message) };
}

/**
 * One-line copy for the failed message bubble, keyed by reason.
 *
 * The bubble is the only thing left in the transcript after the modal is
 * dismissed, so it has to stand on its own — and it must NOT say
 * "尚未配置" for a user whose model is perfectly configured. Getting that
 * wrong is how "算力用完了" turns into "系统认为我什么都没配".
 */
export const GATEWAY_BUBBLE_COPY: Partial<Record<LlmSetupReason, string>> = {
  // 2026-10-11 新增 reason 的文案（守卫 `reasonCopyCoverage` 要求每个 reason
  // 至少在一张表里有人话）。说**具体缺什么**：模型配好了、开度也在，
  // 唯独没登录 —— 而「登录」这三个字对已登录的人是最伤的一种误导。
  'no-login': '❌ 你开启了官方算力但还没登录亿检链账号，登录后即可直接用赠送额度。',
  'balance-exhausted': '⚠️ 官方算力已用完，已为你打开处理方式。',
  // Δ252：⭐ **不写「已用完」** —— 他不是用完的，是到期作废了。
  //   也**不写「明天恢复」**（那是 `daily-cap` 的错法，过期不会自己好）。
  'quota-expired': '⚠️ 官方算力额度已到期作废（不是用完的），已为你打开处理方式。',
  'daily-cap': '⚠️ 今天的算力用完了（明天自动恢复），已为你打开处理方式。',
  'model-not-allowed': '⚠️ 这个模型官方暂未开放，已为你打开处理方式。',
  'gateway-unavailable': '⚠️ 官方算力暂时不可用（平台侧问题），已为你打开说明。',
  'rate-limited': '⚠️ 发得太快啦，官方算力让你歇一下再继续。',
  'account-disabled': '⚠️ 该账号已被停用，官方算力无法使用。请联系客服了解详情。',
  // Δ61：缺这一条时，`?? '❌ 模型尚未配置…'` 会把「你不是该组织成员」
  // 说成「你没配模型」。弹窗关掉后留在对话里的**唯一**痕迹就是这个气泡，
  // 说错了用户连去哪里问都不知道。
  'dao-access-denied': '⚠️ 你还不是该组织的成员，官方算力按组织记账所以暂时用不了。'
    + '请让该组织负责人把你加为成员。',
  // Δ139 W7 灰度。刻意**不**写「稍后重试」—— `gateway-unavailable` 那条
  // 有这句话，而它在这个场景里是**假的**：灰度名单不会因为你重试而变。
  // 也不写「换一个模型」（那是 `model-not-allowed` 的错法）。
  'gateway-not-in-rollout': '⚠️ 你的组织还没开放官方算力。这不是设置问题，'
    + '开放后会自动生效，着急的话可以先用你自己的 API Key。',
  // ⚠️ Δ68：这一条**原先根本不存在**，而 `no-api-key` 是**唯一**一个有服务端
  //   发出点（`invalid_api_key`，4 处）却没登记文案的 reason ——
  //   于是它落到调用点的 `??` 兜底上，而 `SessionPanel` 的兜底写的是
  //   「❌ 模型尚未配置，已为你打开配置引导。」
  //   把「凭证失效/未配置」说成「模型没配」：模型是配好的，凭证才是问题。
  //
  //   桌面端网关凭证就是 `lims_` API token（`resolveKey` → lims_），
  //   过期、被用户自己吊销、被 DAO 消失连带吊销（`DAO_GONE`），
  //   三种情况都收敛到 `INVALID_TOKEN` → `invalid_api_key` → 本条。
  //   这三种的用户动作是同一个：**重新拿一个凭证**，所以文案必须覆盖
  //   「无效」与「未配置」两面 —— 只说一面，另一面的用户就被误导。
  'no-api-key': '⚠️ 访问凭证无效或未配置，请重新登录或配置凭证后继续。',
  // Δ51：`unknown` 曾经**没有**这一条，于是
  //   `GATEWAY_BUBBLE_COPY[reason] ?? '❌ 模型尚未配置…'`
  //   把「不知道原因」直接说成「你没配模型」。凡是走到这里的用户，
  //   恰恰是**已经配好了**却在别处失败的人（Δ47 同一规矩）。
  'unknown': '⚠️ 官方算力调用失败（原因未识别），已为你打开说明。你的配置不需要改动。',
};

// ── 401/403 的归因 —— **唯一真相源** ─────────────────────────────────────

/**
 * 一次 401/403 的归因结果。
 */
export interface GatewayAuthFailure {
  /** 归因出的 reason（`no-api-key` / `account-disabled` / …）。 */
  reason: LlmSetupReason;
  /** 给用户看的一句话（**已含补救动作**，可直接展示）。 */
  error: string;
  /**
   * 该不该引导「重新登录」。
   * false ⇒ 重新登录也修不好（账号被停用 / 模型未开放 / 平台侧故障）。
   */
  needsRelogin: boolean;
}

/**
 * 这个状态码是不是**认证/授权失败**（401/403）。
 *
 * ⭐ 单独成一个导出的原因：**「哪些状态码要归因」也是一份真相源**。
 *   散在两个调用点各写一遍 `res.status === 401 || res.status === 403`，
 *   就是下一次「同一份真相源被漏掉一处」的开始 ——
 *   将来加一个 407 之类，两个地方很容易只改一处。
 */
export function isGatewayAuthFailureStatus(status: number): boolean {
  return status === 401 || status === 403;
}

/**
 * 把 401/403 的响应体归因成「原因 + 给用户看的话」。
 *
 * ⭐⭐⭐ **唯一真相源** —— 模型列表（`fetchOfficialModels`）与余额
 *    （`fetchOfficialGatewayBalance`）**共用这一份**。
 *
 * ⚠️⚠️ 为什么不能各写各的（本仓反复出现的病：**同一份真相源被漏掉一处**）：
 *   模型列表那条路早就有「登录已失效，请重新登录」的归因（还有测试钉着），
 *   而**余额**那条路只「如实记录」了裸的 `账号服务返回 401`
 *   ⇒ 同一个 401 在两个界面显示两套话
 *   ⇒ 用户只看到一句**查不出问题、也不知道该做什么**的提示。
 *
 * ⚠️ `bodyText` 传**响应体原文**（`res.text()` / `JSON.stringify(body)`），
 *   不是解析后的对象 —— `classifyGatewayError` 优先读结构化 `code`，
 *   而 `code` 只在原文里。
 */
export function classifyGatewayAuthFailure(bodyText: string): GatewayAuthFailure {
  const reason = classifyGatewayError(bodyText);

  // 账号被停用 / 不是该组织成员 —— 重新登录**修不好**，必须分开说。
  if (reason === 'account-disabled' || reason === 'dao-access-denied') {
    return {
      reason,
      error: GATEWAY_BUBBLE_COPY[reason] ?? '官方算力无法使用',
      needsRelogin: false,
    };
  }
  // 403 在模型列表端点是「token 无效」或「这个模型没开放」——
  // 分开说，否则会让一个**配置完全正常**的用户去重新登录。
  if (reason === 'gateway-unavailable' || reason === 'model-not-allowed') {
    return { reason, error: '官方算力暂不可用', needsRelogin: false };
  }
  // 其余（含 body 认不出来）都归到「凭证失效」⇒ 引导重新登录。
  return { reason: 'no-api-key', error: '登录已失效，请重新登录', needsRelogin: true };
}

// ── Δ177：失败该算在谁头上 ─────────────────────────────────────────────

/**
 * 一次失败的责任归属。**它决定文案与引导**，而 `resolveGatewayFailure`
 * 只管「这是哪一类失败」—— 两者刻意分开。
 *
 * ── 为什么必须分开（Δ177）────────────────────────────────────────────────
 * `resolveGatewayFailure` 是纯文本 / 错误码分类器：它看到
 * `insufficient_quota` 就知道「这是额度类问题」，但**不知道这次请求打到了谁**。
 *
 * 而它的四个调用方**全部**是「用户自选模型」的聊天链路 ——
 * `resolveModelConfig` 从 `modelState.entries` 里挑一条，官方算力条目
 * （`api-llm-ddn-official`）与用户自己的 Key（`api-llm-deepseek-1` …）
 * 是**同列表的平级项**，不存在「聊天的失败必然来自官方网关」这回事。
 *
 * ⇒ 后果（探针实测，自有 Key 的 5 种真实 wire 形状**全部**命中）：
 *   自有 OpenAI Key 额度耗尽 → 「⚠️ **官方算力**已用完」
 *   自有 Key 触发 RPM 限流   → 「发得太快啦，**官方算力**让你歇一下」
 *   自有 Key 点了没有的模型 → 「这个模型**官方**暂未开放」
 *   中转商 503              → 「**官方算力**调用失败（原因未识别）」
 *   并且同时弹出**官方算力**的登录 / 开通引导 —— 把用户往「充算力」带，
 *   而他的钱在 OpenAI 那边。
 *
 * ⭐ 为什么撞名必然发生：`insufficient_quota` / `rate_limit_exceeded` /
 *   `model_not_found` 本身就是 OpenAI / Anthropic 的**官方错误码**，
 *   与 DDN 侧字面量重合。分类器只认字面量，撞名就会认错人。
 *
 * 失败不背锅（D6）：把第三方的账单问题说成平台算力问题，是同一类谎报，
 * 与 Δ47/Δ51「平台侧故障被说成你没配模型」同族，只是方向相反。
 */
export type FailureAttribution = 'official-gateway' | 'other-provider';

/**
 * 唯一一条**与 provider 无关**、因而在非官方网关上仍然成立的 reason。
 *
 * ⚠️ 刻意**只有这一条**。其余每一条要么点名「官方算力」，要么给出只有
 *   官方网关才成立的补救动作（联系客服 / 让组织 owner 加你 / 等灰度放开）。
 *   复用到自有 Key 上就是谎报 —— 那正是 Δ177 的缺陷形态。
 *
 * `'no-model'` **刻意不在**这里：它是「压根没解析出模型」，与「谁失败」无关；
 * 而且四个调用点都在调用前就各自判过（`LlmHandler` 的 `!resolved`、
 * `SessionPanel` 的 `if (!llm)`），走不到分类这一步。
 */
const PROVIDER_NEUTRAL_REASONS: ReadonlySet<LlmSetupReason> = new Set<LlmSetupReason>([
  'no-api-key',
]);

/** 文案表缺失时的兜底。Δ68 起所有聊天失败路径共用这一句，不再各抄一份。 */
const UNGUIDED_OFFICIAL_FALLBACK = '❌ 官方算力调用失败，已为你打开说明。';

// ── plan 070 D2/D3：把「哪个模型出事了」和「现在能用哪些」带进气泡 ───────

// ── plan 070 D3：「模型细节」解析已移到 ./gatewayModelDetail ─────────────
// 那边的公开函数一律接收**已取好的文本**（它自己不做取文本，避免与本文件
// 的 `extractGatewayErrorText` 变成两份真相源）。下面这三个是**唯一**的
// 「任意形态 → 文本」封装，全部收敛在本文件里，一行不多。

/** 取回服务端下发的「现在能用哪些模型」；字段缺失返回 null（≠ 空数组）。 */
export function parseGatewayAvailableModels(input: unknown): string[] | null {
  return parseAvailableModels(input);
}

/** 捞出被拒的那个模型名；认不出来返回 null（绝不瞎猜）。 */
export function parseRejectedModelKey(input: unknown): string | null {
  return parseRejectedModelKeyFromText(extractGatewayErrorText(input));
}

/**
 * 带模型名 + 可用列表的文案；认不出模型名返回 null，由调用方退回静态文案。
 *
 * ⚠️ 两段解析分别喂给下游：模型名走**文本**（正则），可用清单走**对象**
 * （结构化 body 里才有）。都先压成文本会让对象形态丢字段。
 */
export function buildModelNotAllowedCopy(input: unknown): string | null {
  return composeModelNotAllowedCopy(parseRejectedModelKey(input), parseGatewayAvailableModels(input));
}

export type ChatFailureResolution =
  | { isGuided: true; reason: LlmSetupReason; copy: string }
  | { isGuided: false; reason: null; copy: string };

/**
 * 聊天回合失败时**该显示什么、该不该弹引导**——四个调用点的唯一真相源（§10）。
 *
 * 分类 + 归因（Δ177）收在一处：分开留着的后果就是「同一份真相源被漏掉一处」。
 *
 * @param input        原始错误（`Error` / 字符串 / 结构化对象皆可）
 * @param attribution  本回合实际用的 provider，见 {@link FailureAttribution}
 */
export function resolveChatFailure(
  input: unknown,
  attribution: FailureAttribution,
): ChatFailureResolution {
  const text = extractGatewayErrorText(input);
  // ⭐ v1.0.38 —— 上下文溢出先认（与 provider / 配置都无关，且绝不能重发）
  if (isContextOverflowText(text)) {
    return { isGuided: false, reason: null, copy: CONTEXT_OVERFLOW_COPY };
  }

  const unguided = (): ChatFailureResolution => ({
    isGuided: false,
    reason: null,
    copy: `处理失败: ${text || '未知错误'}`,
  });

  const { isGuided, reason } = resolveGatewayFailure(input);
  if (!isGuided) return unguided();
  if (attribution !== 'official-gateway' && !PROVIDER_NEUTRAL_REASONS.has(reason)) {
    // 非官方网关 + 只有官方网关才成立的 reason ⇒ 不引导、不点名官方算力。
    //
    // 这**不是**退步：它就是本仓对「未分类失败」的原有措辞，与改动前的
    // 非引导分支逐字一致 —— 所以不新增任何原始报错的暴露面。
    // 而且第三方的原文往往就是最可执行的信息
    // （"check your plan and billing details"），比替它编一句「官方算力」有用。
    return unguided();
  }
  // ⭐ plan 070：只有「模型不在可用范围」这一条需要带**具体模型名与当前可用列表**。
  //   刻意放在**归因判定之后**、文案兜底之前 —— 非官方网关的同名字段
  //   （OpenAI 自己也用 `model_not_found`）不能被我们改写成「已为你打开处理方式」
  //   那种**只有官方网关才成立**的引导措辞（Δ177 的教训）。
  if (reason === 'model-not-allowed') {
    const detailed = buildModelNotAllowedCopy(input);
    if (detailed) return { isGuided: true, reason, copy: detailed };
  }
  return { isGuided: true, reason, copy: GATEWAY_BUBBLE_COPY[reason] ?? UNGUIDED_OFFICIAL_FALLBACK };
}

export function promptLlmSetup(detail: Partial<LlmRequiredDetail> = {}): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<LlmRequiredDetail>(LLM_REQUIRED_EVENT, {
      detail: { reason: detail.reason ?? 'unknown' },
    }),
  );
}
