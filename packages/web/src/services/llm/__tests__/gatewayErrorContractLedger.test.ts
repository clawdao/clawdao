import { describe, it, expect } from 'vitest';
import { GATEWAY_ERROR_REASONS } from '../llmSetupPrompt';
import { NON_RETRYABLE_CODES } from '../retry';

/**
 * 跨面契约账本：服务端**实际会发出**的网关错误码 ↔ 客户端登记的映射。
 *
 * ── 为什么要把它写成「字面清单」而不是动态推导 ──────────────────────
 * 两个仓独立发版，客户端拿不到服务端源码，**没法运行时校验**。
 * 所以这里把服务端侧的清点结果抄成字面量，并**连同每个码的发出点**一起钉住。
 * 抄一份的代价是它会过期 —— 缓解办法是每条都写明发出位置，
 * 服务端改了就必须回来改这里（且下面两条断言会先红）。
 *
 * 2026-10-01 全量清点的结论（Δ65 之后）：
 *   · 服务端发出、客户端没登记 → 补了 3 条（`upstream_error` /
 *     `model_not_found` / `missing_dao_context`）
 *   · 客户端登记、服务端没有发出点 → 0 条（`no_dao_context` 已在 Δ61 删掉）
 *   · plan §11 承诺但**代码没实现** → `llm_token_revoked`，
 *     **刻意不登记**（登记即造死契约）
 */

/** 服务端会发出的、且**需要用户可执行引导**的码。 */
const SERVER_EMITTED = [
  'insufficient_balance',
  'daily_cap_reached',
  // 402 — 额度**过期**（Δ252）。服务端 `consumption.precheck()` 的
  //   「可用为 0 且存在 tokens>0 的过期行」分支；与 `insufficient_balance`
  //   严格分开（同族的 `daily_cap_reached` 也是独立码）。
  'quota_expired',
  'model_not_in_allowlist',
  // ⚠️⚠️ `allowlist_disabled` **刻意不在这里**（Δ196）。
  //   它在服务端 `service/ai/openaiCompat.js` 确实存在，但只在
  //   `{ allowed: true, reason: 'allowlist_disabled' }`（**放行**）时返回；
  //   而 controller 只在 `allowed.allowed === false` 时才把 reason 当错误码
  //   ⇒ **它永远到不了响应体**，登记它等于让账本**高估**服务端码域。
  //   服务端 `gatewayEventCodeDomain.e2e.test.js` 也有一张测试明令它不得成为码。
  //   ⭐ 它在 `NON_RETRYABLE` 与 `llmSetupPrompt` 里**仍保留**（前向防御：
  //   万一服务端改成拒绝路径就已经在正确处理），但那是**不可达的防御**，
  //   不构成「它会被发出」的证据。守卫：`allowReasonIsNotErrorCode.test.ts`。
  'allowlist_not_configured',
  'gateway_disabled',
  'invalid_api_key',
  'account_disabled',
  'rate_limit_exceeded',
  'dao_access_denied',
  'missing_dao_context',
  'upstream_error',
  'model_not_found',
  // 500 — `_mapError` 的兜底码（`controller/ai/openaiCompat.js:203`），
  // 也在服务端事件白名单里。Δ171 实测：它此前**两个清单都没有**，
  // 所以既没被登记、也没被「刻意不登记」—— 是**漏**，不是决定。
  'internal_error',
  // 503 — W7 灰度排除（Δ139）。controller 两处调用点：completions 与 models。
  'gateway_not_in_rollout',
] as const;

/**
 * 服务端会发出、但**刻意不登记**的码。理由逐条写明 ——
 * 留空清单比没有清单好：它逼你把「不登记」当成一个**决定**记下来，
 * 而不是「忘了」。
 */
const DELIBERATELY_UNMAPPED: Record<string, string> = {
  // 400 请求体不合法（messages 不是非空数组等）—— 服务端
  // `service/ai/openaiCompat.js` 设的 code。属于请求内容问题，
  // 不是配置/额度问题，落 `unknown`（不归因于用户配置）是诚实的。
  invalid_messages: '请求体不合法，与用户配置无关',
  missing_user_message: '请求体不合法，与用户配置无关（同上）',
  invalid_user: '请求体不合法，与用户配置无关（同上）',
  // ⚠️ Δ187：`missing_model` 此前**三处清单全不在**（`SERVER_EMITTED` /
  //   `DELIBERATELY_UNMAPPED` / 生产 `NON_RETRYABLE_CODES`）⇒ 本账本一直绿。
  //   实证它在服务端是活的：`service/ai/openaiCompat.js:235` 设 `err.code`，
  //   被 controller 的 `if (error.code) return { code: error.code }` 原样透传。
  //   落 `unknown` 的理由与上面三条同族：请求体不合法，**与用户配置无关**
  //   （客户端每次都发 model，所以当前不可达；不可达是**当前**性质，
  //   而「重试决策」是契约 ⇒ 已在 `retry.ts::NON_RETRYABLE_CODES` 里显式列出）。
  missing_model: '请求体不合法（缺 model），与用户配置无关；同族，见 retry.ts 的 NON_RETRYABLE_CODES',
  // 400 DAO 上下文守卫的旧码名，已由 missing_dao_context 取代。
  no_dao_context: 'Δ61 查实该分支已从服务端删除，登记即死契约',
  // plan §11 曾写过，但 Δ68 查实这是**有意收敛**而非未实现：
  // `apiAccessToken.verify()` 把「不存在/已吊销/已过期」都归到 `null` →
  // `INVALID_TOKEN` → `invalid_api_key`，用户动作同一个（重新拿凭证）。
  llm_token_revoked: 'Δ68 查实：服务端有意把吊销/过期/不存在收敛成一个码，无需细分（见 plan 065 Δ66.3 / Δ68）',
};

describe('跨面契约账本：服务端错误码 ↔ 客户端登记（Δ66）', () => {
  const registered = Object.keys(GATEWAY_ERROR_REASONS).sort();

  it('⚠️ 破坏点：客户端登记表必须与清点结果逐字一致', () => {
    expect(registered, '客户端登记的错误码集合变了 —— 若新增/删除，请同步更新本文件顶部的清点说明').toEqual(
      [ ...SERVER_EMITTED ].sort(),
    );
  });

  it('每个登记项都必须有一个 reason（不允许 undefined）', () => {
    for (const code of registered) {
      expect(GATEWAY_ERROR_REASONS[code as keyof typeof GATEWAY_ERROR_REASONS],
        `${code} 没有对应 reason`).toBeTruthy();
    }
  });

  it('刻意不登记的码，不得偷偷出现在登记表里', () => {
    for (const code of Object.keys(DELIBERATELY_UNMAPPED)) {
      expect(registered, `${code} 被登记了，但本文件写着不应登记：${DELIBERATELY_UNMAPPED[code]}`)
        .not.toContain(code);
    }
  });

  it('「不登记」必须写明理由 —— 空清单会让下一个人以为可以随便加', () => {
    for (const [ code, why ] of Object.entries(DELIBERATELY_UNMAPPED)) {
      expect(why, `${code} 缺理由`).toBeTruthy();
      expect(why.length, `${code} 的理由太短`).toBeGreaterThan(4);
    }
  });
});

/**
 * ── 第二张表：可重试性（Δ143 补上）────────────────────────────────
 *
 * ⭐ 客户端有**两张**手维护的码表，而它们会各自漂移：
 *   ① `GATEWAY_ERROR_REASONS`（错误码 → 用户引导 reason）
 *   ② `NON_RETRYABLE_CODES`（哪些码「再发一次必然还是同样结果」）
 * Δ139 新增 `gateway_not_in_rollout` 时**只登记了 ①**，
 * 于是 ② 里没有它 —— 而 ① 的文案刻意不写「稍后重试」，
 * 文案与行为互相打脸。
 *
 * ⇒ 这条账本要求：**每个服务端会发出的码，都必须在 ② 里被显式归入
 * 「不可重试」或「可重试」**。留空清单比没有清单好：
 * 它逼你把「可重试」也当成一个**决定**记下来，而不是「忘了列」。
 */
const NON_RETRYABLE = new Set([
  'insufficient_balance',
  'daily_cap_reached',
  // 402 — 额度**过期**（Δ252）。服务端 `consumption.precheck()` 的
  //   「可用为 0 且存在 tokens>0 的过期行」分支；与 `insufficient_balance`
  //   严格分开（同族的 `daily_cap_reached` 也是独立码）。
  'quota_expired',
  'model_not_in_allowlist',
  'allowlist_not_configured',
  'gateway_disabled',
  'gateway_not_in_rollout',
  'invalid_api_key',
  'account_disabled',
  'rate_limit_exceeded',
  'dao_access_denied',
  'missing_dao_context',
  // 500 — `_mapError` 的**兜底**桶，意思是「我们不知道哪儿错了」（Δ171）。
  //
  // 归**不可重试**，理由与上面同类但更强一层：
  //   ① 它是 unknown 的桶 —— **自动重试一个未知的失败**，正是把一次小故障
  //      放大成重试风暴的标准做法；
  //   ② D6「失败不背锅」保证失败的 turn 本来就没计费 ⇒ 重试保护不了任何钱，
  //      只会多打一发请求给正在出问题的服务器；
  //   ③ 与 502 的 `upstream_error` 归一档不损失引导精度：两者的用户动作
  //      都是「等平台」，文案已经这么说了（`gateway-unavailable`）。
  //
  // ⚠️ 此前它**两个清单都不在** ⇒ 可重试性靠「响应体碰巧不匹配任何
  //   CHAT_PARAM_ERROR_PATTERNS」兜住 —— 账本里点名的**承重巧合**。
  'internal_error',
  // ⚠️ Δ187 补：`missing_model`（服务端 `service/ai/openaiCompat.js:235` 抛，
  //   controller `_mapError` 的 `if (error.code)` 原样透传进响应体）。
  //   归**不可重试**的理由：「再发一次必然还是同样结果」——
  //   请求体里没有 model，重发同一个请求仍然不会有 model。
  //   ⭐ 客户端当前**不可达**（每次都发 model），但不可达是「当前」性质而
  //   重试决策是**契约** ⇒ 由码决定，不靠「恰好走不到」兜住（与 Δ143 同理）。
  'missing_model',
] as const);

/**
 * 明确**不在**「永不重试」表里的码。理由逐条写明。
 *
 * ⭐⭐ Δ180 更正：这段原来写的是「明确**可重试**的码」—— **措辞过度自信**。
 * 运行时**根本没有**「可重试集合」这个机制：
 * `callWithAdaptiveRetry` 的重试只有一个通道 —— 响应体命中
 * `CHAT_PARAM_ERROR_PATTERNS` 且 `adjust()` 产出了新参数。
 * 所谓「不在这张表里」只保证**那道闸不拦它**，不保证它会被重发。
 * （实测：这两个码在真实 wire 上，正文不命中 pattern 时同样只发 1 次。）
 * ⇒ 准确的表述是「**不被永不重试闸拦下**」，而不是「会被自动重试」。
 * `retryGateReachesWire.test.ts` 把这条不变式钉成断言。
 */
const DELIBERATELY_RETRYABLE: Record<string, string> = {
  // 502 厂商侧失败。key 配错 / 区域限流 / 厂商抖动都属于「重试可能好」。
  // ⚠️ 代价是**可能重复落账**——但 D6「失败不背锅」保证失败的 turn 不计费，
  //   所以重试的那次若也失败，仍然不扣。
  upstream_error: '厂商侧失败，重试可能成功；失败的 turn 按 D6 不计费',
  // 404 模型解析不到。用户可以换模型（那是**显式**动作，不是自动重试）。
  // ⚠️ Δ180 更正理由措辞：原文「重发同一请求无意义」其实是在论证
  //   **不可重试** —— 放在「不拦它」这个桶里自相矛盾。正解：换模型是
  //   用户的显式动作，而那次换模型的请求是一个**新的** attempt，不受
  //   「不拦」也不受「拦」影响；本桶只是声明**自动**重试不由码决定。
  model_not_found: '模型不存在，换模型是用户的显式动作；本桶只声明不被闸拦下',
};

describe('跨面契约账本：可重试性（Δ143）', () => {
  const decided = [ ...NON_RETRYABLE, ...Object.keys(DELIBERATELY_RETRYABLE) ].sort();

  it('⚠️ 破坏点：每个服务端会发出的码都必须被显式归类', () => {
    const undecided = SERVER_EMITTED.filter(c => !decided.includes(c));
    expect(undecided,
      `这些服务端码没有被归入 NON_RETRYABLE 或 DELIBERATELY_RETRYABLE：`
      + `${JSON.stringify(undecided)} —— 它们的可重试性目前是「碰巧正确」`
      + '（靠「响应体碰巧不匹配任何 CHAT_PARAM_ERROR_PATTERNS」），'
      + '而那正是 G-4 注释里点名的承重巧合。').toEqual([]);
  });

  it('⚠️ 破坏点：NON_RETRYABLE_CODES 与账本必须逐字一致', () => {
    expect([ ...NON_RETRYABLE_CODES ].sort(), '客户端实际的重试判定表变了').toEqual(
      [ ...NON_RETRYABLE ].sort(),
    );
  });

  it('两个桶不得重叠', () => {
    const overlap = [ ...NON_RETRYABLE ].filter(c => c in DELIBERATELY_RETRYABLE);
    expect(overlap, `既标成不可重试又标成可重试：${JSON.stringify(overlap)}`).toEqual([]);
  });

  it('归类必须写明理由 —— 空理由会让下一个人以为可以随便改', () => {
    for (const [ code, why ] of Object.entries(DELIBERATELY_RETRYABLE)) {
      expect(why, `${code} 缺理由`).toBeTruthy();
      expect(why.length, `${code} 的理由太短`).toBeGreaterThan(10);
    }
  });
});
