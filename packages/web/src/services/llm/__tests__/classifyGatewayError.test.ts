/**
 * classifyGatewayError() — official-gateway failure classification.
 *
 * Planning: clawdao docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md
 *   §0.0 Δ20, ADR-044 §4 (cross-surface events carry enums only).
 *
 * The load-bearing property: each server error code maps to a reason whose
 * guidance is genuinely different. Collapsing `insufficient_balance` and
 * `daily_cap_reached` into one bucket would tell a user whose quota
 * returns tomorrow that their money is gone. Collapsing
 * `allowlist_not_configured` into a user-fixable reason would tell someone
 * to reconfigure a model that is already correct.
 *
 * The code strings are mirrored from ddn-hub
 * `service/ai/openaiCompat.js` / `controller/ai/openaiCompat.js`; this
 * suite is the contract that fails when one side drifts.
 */
import { describe, it, expect } from 'vitest';
import {
  classifyGatewayError,
  isLlmConfigError,
  GATEWAY_ERROR_REASONS,
  GATEWAY_BUBBLE_COPY,
  promptLlmSetup,
  LLM_REQUIRED_EVENT,
} from '../llmSetupPrompt';
import type { LlmSetupReason } from '../llmSetupPrompt';

describe('classifyGatewayError — server error codes', () => {
  it('insufficient_balance (402) → balance-exhausted', () => {
    expect(classifyGatewayError('insufficient_balance')).toBe('balance-exhausted');
    expect(classifyGatewayError(new Error('{"error":{"code":"insufficient_balance"}}')))
      .toBe('balance-exhausted');
  });

  it('daily_cap_reached (402) → daily-cap, NOT balance-exhausted', () => {
    // The whole reason this enum exists: the quota comes back tomorrow.
    expect(classifyGatewayError('daily_cap_reached')).toBe('daily-cap');
    expect(classifyGatewayError('daily_cap_reached'))
      .not.toBe('balance-exhausted');
  });

  // Δ196：`allowlist_disabled` 的断言已删 —— 它只以 `allowed: true`（放行）产出，
  //   服务端永远发不出（守卫：`allowReasonIsNotErrorCode.test.ts`）。
  it('allowlist failure → model-not-allowed', () => {
    expect(classifyGatewayError('model_not_in_allowlist')).toBe('model-not-allowed');
  });

  it('operator-side 503s → gateway-unavailable (user cannot fix these)', () => {
    expect(classifyGatewayError('allowlist_not_configured')).toBe('gateway-unavailable');
    expect(classifyGatewayError('gateway_disabled')).toBe('gateway-unavailable');
  });

  it('invalid_api_key → no-api-key (re-login path already exists)', () => {
    expect(classifyGatewayError('invalid_api_key')).toBe('no-api-key');
  });

  it('account_disabled → account-disabled（不能复用 no-api-key）', () => {
    // 破坏①：把 account_disabled 映射成 no-api-key → 本条会红。
    //   那会让一个**被平台停用**的用户去「配置 API Key」——
    //   他已经配好了，照着做只会反复失败。
    //   唯一出路是联系客服，所以必须单列（plan 065 Δ42）。
    expect(classifyGatewayError('account_disabled')).toBe('account-disabled');
  });

  it('从 APIError 上读结构化 code（401 现在真的带 code 了）', () => {
    // ⚠️ 这条对应服务端 Δ42 的改动：以前 401 由 appAuth 中间件返回
    //   `{success:false}`，**code 从来没到过客户端**，
    //   所以 classifyGatewayError 只能返回 null → 用户看到裸的 401。
    //   现在 401 是 OpenAI 形状的，code 在 err 上，
    //   这条快路径才第一次真正对 401 生效。
    const apiError = Object.assign(new Error('401 Invalid credentials for the ddn-hub gateway.'), {
      code: 'account_disabled',
    });
    // 破坏②：去掉结构化 code 快路径 → 本条会红，
    //   而真实错误 message 里**没有**那个 code 字符串（服务端只回自然语言 message）。
    expect(classifyGatewayError(apiError)).toBe('account-disabled');
  });
});

describe('classifyGatewayError — localized gateway messages', () => {
  it('recognizes the Chinese quota message the gateway actually returns', () => {
    expect(classifyGatewayError('算力额度不足')).toBe('balance-exhausted');
    expect(classifyGatewayError('额度不足')).toBe('balance-exhausted');
  });

  it('recognizes the daily-cap phrasing', () => {
    expect(classifyGatewayError('今日额度已达上限')).toBe('daily-cap');
  });

  it('recognizes the EXACT strings ddn-hub emits', () => {
    // Verbatim from ddn-hub controller/ai/openaiCompat.js → completions()
    expect(classifyGatewayError('网关模型白名单未配置，请联系管理员'))
      .toBe('gateway-unavailable');
    expect(classifyGatewayError('模型不在可用范围内：ddn-chat-pro'))
      .toBe('model-not-allowed');
  });

  it('does NOT report a server misconfiguration as "pick another model"', () => {
    // Both messages contain 白名单; ordering is what keeps them apart.
    // Getting this backwards sends the user to fix a problem they don't have.
    expect(classifyGatewayError('白名单未配置')).not.toBe('model-not-allowed');
  });

  it('recognizes allowlist phrasing', () => {
    expect(classifyGatewayError('该模型不在白名单内')).toBe('model-not-allowed');
  });

  it('does NOT claim a gateway outage from a bare "暂不可用"', () => {
    // A user's own provider can return that too. Claiming an outage would
    // send them to the wrong place.
    expect(classifyGatewayError('服务暂不可用')).toBeNull();
  });

  it('requires the gateway framing before claiming an outage', () => {
    expect(classifyGatewayError('官方算力暂时不可用')).toBe('gateway-unavailable');
  });
});

describe('classifyGatewayError — must stay silent on unrelated failures', () => {
  it('returns null for generic provider errors', () => {
    // ⚠️ Δ66：本条原来还断言 `upstream_error` / `model_not_found` 必须返回 null，
    //   理由是「别过度匹配」。但双向全量清点查出这两个码**服务端确有发出点**
    //   （`controller/ai/openaiCompat.js` 的 502 / 404），
    //   不登记的后果是用户看到「原因未识别」——
    //   那是**匹配不足**，而本条守的是匹配过度。两件事方向相反。
    //   所以把已登记的两个移出本条，**意图（不泛化）仍由下面这些守住**。
    expect(classifyGatewayError(new Error('ECONNRESET'))).toBeNull();
    expect(classifyGatewayError('the model refused to answer')).toBeNull();
    expect(classifyGatewayError('something went sideways')).toBeNull();
  });

  it('⚠️ Δ66：服务端确有发出点的码必须被认出来（否则用户只看到「原因未识别」）', () => {
    // 发出点：openaiCompat.js:159/484/500（502 上游厂商失败）
    expect(classifyGatewayError('upstream_error')).toBe('gateway-unavailable');
    // 发出点：openaiCompat.js:156 + service/ai/openaiCompat.js:280（404 模型解析不到）
    expect(classifyGatewayError('model_not_found')).toBe('model-not-allowed');
    // 发出点：openaiCompat.js:318/585/630（控制器 DAO 上下文守卫）
    expect(classifyGatewayError('missing_dao_context')).toBe('dao-access-denied');
  });

  it('returns null for an empty / absent error', () => {
    expect(classifyGatewayError('')).toBeNull();
    expect(classifyGatewayError(null)).toBeNull();
    expect(classifyGatewayError(undefined)).toBeNull();
  });

  it('returns null for an abort (the user pressed stop)', () => {
    expect(classifyGatewayError('AbortError')).toBeNull();
  });
});

describe('every mapped reason has user-facing copy', () => {
  it('no error code maps to a reason without bubble copy', () => {
    // A reason with no copy would silently fall back to
    // "模型尚未配置" — the exact wrong-message bug this suite guards.
    for (const [code, reason] of Object.entries(GATEWAY_ERROR_REASONS)) {
      if (reason === 'no-api-key' || reason === 'no-model') continue;
      expect(
        GATEWAY_BUBBLE_COPY[reason],
        `error code "${code}" maps to reason "${reason}" which has no bubble copy`,
      ).toBeTruthy();
    }
  });

  it('bubble copy never says "尚未配置" for a quota problem', () => {
    const quotaReasons: LlmSetupReason[] = ['balance-exhausted', 'daily-cap'];
    for (const r of quotaReasons) {
      expect(GATEWAY_BUBBLE_COPY[r]).not.toMatch(/尚未配置|未配置/);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────
// v1.0.32 / plan 065 Δ29 — 429 请求频率闸门（W6 / R-3）
// ─────────────────────────────────────────────────────────────────────────

describe('Δ29 rate_limit_exceeded (429)', () => {
  it('the code table maps rate_limit_exceeded', () => {
    // Asserted on the TABLE itself, not on classifyGatewayError(). Going
    // through the classifier is toothless here: the localized fallback
    // regex contains `rate.?limit`, which also matches the literal string
    // "rate_limit_exceeded", so deleting this entry would keep every
    // behavioural test green while silently downgrading a 429 to whatever
    // the next matching branch happens to be.
    expect(GATEWAY_ERROR_REASONS.rate_limit_exceeded).toBe('rate-limited');
  });

  it('reads a structured error .code even when the text says nothing', () => {
    // The load-bearing one. Measured against the real openai SDK against a
    // stub 429: APIError renders `${status} ${body.error.message}`, so the
    // code is NOT in the message. This message deliberately contains NO
    // throttling wording at all — so the ONLY thing that can produce
    // 'rate-limited' is the .code fast path. That makes the test a real
    // guard: remove the fast path and this goes red.
    const err = Object.assign(new Error('upstream rejected the request'), {
      code: 'rate_limit_exceeded',
      status: 429,
    });
    expect(classifyGatewayError(err)).toBe('rate-limited');
  });

  it('the real SDK shape classifies too', () => {
    // Regression on the measured string, so the fast path and the
    // localized fallback are both pinned to reality.
    const err = Object.assign(new Error('429 请求过于频繁，请稍后再试'), {
      code: 'rate_limit_exceeded',
      status: 429,
    });
    expect(classifyGatewayError(err)).toBe('rate-limited');
  });

  it('a .code that is not a gateway code does not hijack the message', () => {
    // Guard the guard: .code is only trusted when it is a KNOWN gateway code.
    // An unrelated code (e.g. a provider's own error taxonomy) must fall
    // through to the normal text path, not be coerced into a reason.
    const err = Object.assign(new Error('算力额度不足'), { code: 'some_other_error' });
    expect(classifyGatewayError(err)).toBe('balance-exhausted');
  });

  it('is NOT collapsed into a quota reason', () => {
    // Reusing balance-exhausted would tell a user with a full balance that
    // their money is gone. Reusing gateway-unavailable would tell them the
    // platform is down and send them to a status page. Neither is true.
    expect(classifyGatewayError('rate_limit_exceeded')).not.toBe('balance-exhausted');
    expect(classifyGatewayError('rate_limit_exceeded')).not.toBe('daily-cap');
    expect(classifyGatewayError('rate_limit_exceeded')).not.toBe('gateway-unavailable');
  });
});

describe('Δ29 the 429 copy is a CROSS-REPO CONTRACT — pinned verbatim', () => {
  // These two strings are copied character-for-character from
  // ddn-hub `controller/ai/openaiCompat.js` → completions():
  //
  //   rate.scope === 'ip'   → '请求过于频繁，请稍后再试'
  //   rate.scope  其他档    → '你发得太快了，请稍等几秒再试'
  //
  // The two scopes get different copy on purpose: an IP-level rejection is
  // about the network, a user/DAO-level one is about the person's own
  // pacing. If ddn-hub rewords either of them, the test below goes red and
  // the contract is renegotiated deliberately instead of silently drifting.
  it('recognizes the ip-scope message the server actually sends', () => {
    expect(classifyGatewayError('请求过于频繁，请稍后再试')).toBe('rate-limited');
  });

  it('recognizes the user/dao-scope message the server actually sends', () => {
    expect(classifyGatewayError('你发得太快了，请稍等几秒再试')).toBe('rate-limited');
  });

  it('recognizes them in the exact shape the openai SDK produces', () => {
    // `"${status} ${body.error.message}"` — measured, not assumed.
    expect(classifyGatewayError('429 请求过于频繁，请稍后再试')).toBe('rate-limited');
    expect(classifyGatewayError('429 你发得太快了，请稍等几秒再试')).toBe('rate-limited');
  });

  it('the ip-scope copy is not mistaken for a platform outage', () => {
    // 「请稍后再试」 also appears in gateway-outage copy. The throttling
    // check is deliberately LAST so the more specific branches win.
    expect(classifyGatewayError('请求过于频繁，请稍后再试')).not.toBe('gateway-unavailable');
  });

  it('the user/dao-scope copy is not mistaken for a daily-cap', () => {
    // 等几秒 (seconds) vs 明天恢复 (tomorrow) are completely different
    // promises. The daily-cap regex must not swallow this.
    expect(classifyGatewayError('你发得太快了，请稍等几秒再试')).not.toBe('daily-cap');
  });
});

describe('Δ29 rate-limited copy tells the truth about what happened', () => {
  it('bubble copy exists and does not blame the wallet', () => {
    const copy = GATEWAY_BUBBLE_COPY['rate-limited'];
    expect(copy).toBeTruthy();
    // The user's balance is untouched. Saying so prevents a support ticket
    // that starts with "it says I'm out of credits but I just topped up".
    expect(copy).not.toMatch(/额度|余额|算力已用完|欠费/);
  });

  it('bubble copy does not promise an automatic reset the server never promised', () => {
    // daily-cap is "tomorrow, automatically". Rate limiting is "after this
    // fixed window, i.e. within 60s". Reusing that sentence would set a
    // false expectation of a 24h wait for a 20-second throttle.
    expect(GATEWAY_BUBBLE_COPY['rate-limited']).not.toMatch(/明天|自动恢复/);
  });

  it('bubble copy does not send the user to fix their configuration', () => {
    expect(GATEWAY_BUBBLE_COPY['rate-limited']).not.toMatch(/尚未配置|未配置|设置有问题/);
  });
});

describe('isLlmConfigError is unchanged (regression)', () => {  it('still catches the original missing-key phrasings', () => {
    expect(isLlmConfigError(new Error('No API key found for the selected model'))).toBe(true);
    expect(isLlmConfigError(new Error('未配置模型'))).toBe(true);
    expect(isLlmConfigError(new Error('some unrelated failure'))).toBe(false);
  });

  it('does not fire on a quota rejection', () => {
    // Important: if this returned true, the "尚未配置" branch would win
    // over the gateway branch in the old call order.
    expect(isLlmConfigError('insufficient_balance')).toBe(false);
  });

  it('does not fire on a throttle (Δ29)', () => {
    // Same reasoning, extended to 429: a rate-limited user is fully
    // configured. If this returned true, the modal would open on the
    // "go configure a model" step and ask them to change nothing.
    expect(isLlmConfigError('rate_limit_exceeded')).toBe(false);
    expect(isLlmConfigError('请求过于频繁，请稍后再试')).toBe(false);
    expect(isLlmConfigError('你发得太快了，请稍等几秒再试')).toBe(false);
  });
});

describe('promptLlmSetup — enum-only contract', () => {
  it('emits the reason and nothing else', () => {
    const received: any[] = [];
    const handler = (e: Event) => received.push((e as CustomEvent).detail);
    window.addEventListener(LLM_REQUIRED_EVENT, handler);

    promptLlmSetup({ reason: 'balance-exhausted' });
    promptLlmSetup();

    window.removeEventListener(LLM_REQUIRED_EVENT, handler);

    expect(received).toEqual([ { reason: 'balance-exhausted' }, { reason: 'unknown' } ]);
    // Security (ADR-044 §4): no raw provider error may ride along.
    expect(JSON.stringify(received)).not.toMatch(/Bearer|token|apiKey/i);
  });
});

// ── Δ61：算力按 DAO 分账，「你不是成员」不得被说成「你没配模型」────────────
describe('Δ61 DAO 上下文被拒：必须是可执行引导，不是「模型尚未配置」', () => {
  // 判据是「归到哪个 reason」，不是「文案里有没有某个词」——
  // 落进 unknown 时，弹窗与气泡都会说「模型尚未配置 / 还差一步」，
  // 而用户该做的动作是**找组织 owner 把自己加进去**，两件事毫无关系。
  // ⚠️ 这里**没有** `no_dao_context` 的用例：Δ61 查实那个 403 从来没发出去过，
  //   而「一个 DAO 都没有」按需求 C 本来就该放行，服务端已删除该分支。
  //   给一个不存在的码写用例，等于把一条死契约重新钉活。
  it('显式指定他人 DAO → dao-access-denied（结构化 code）', () => {
    // message 刻意取 'x' 这种**不含任何可匹配文案**的值。
    // 第一版我写的是服务端真实文案（'not a member of any DAO'），
    // 结果它**同时**命中了下面那条文案兜底正则 ——
    // 于是把 GATEWAY_ERROR_REASONS 里的映射整条删掉，测试照样全绿。
    // 变异验证抓到的：判据碰巧成立 = 无牙。
    expect(classifyGatewayError({ code: 'dao_access_denied', message: 'x' }))
      .toBe('dao-access-denied');
  });

  it('服务端真实文案（含 not a member of）也认得出', () => {
    // 这条走的是**文案**分支。两者都要有：code 分支扛住「文案被改写」，
    // 文案分支扛住「code 被 SDK 压掉」——
    // openai SDK 会把响应体压成 `${status} ${body.error.message}`，
    // code 根本不在输入里。
    expect(classifyGatewayError('403 You are not a member of "某组织". The ddn-hub gateway reads and writes quota per DAO'))
      .toBe('dao-access-denied');
    expect(classifyGatewayError('403 This account is not a member of any DAO yet.'))
      .toBe('dao-access-denied');
  });

  it('⚠️ 破坏点：不得落进 unknown', () => {
    // 写成「不为 null」是**半盲**的：它分不清 unknown 和别的 reason。
    // 这里点名 unknown，因为 unknown 的文案正是「模型尚未配置」。
    for (const input of [
      { code: 'dao_access_denied', message: 'x' },
      '403 You are not a member of "某组织".',
    ]) {
      expect(classifyGatewayError(input), `${JSON.stringify(input)} 落进了 unknown`).not.toBe('unknown');
    }
  });
});

/**
 * Δ139 W7 灰度：`gateway_not_in_rollout`（503）。
 *
 * 为什么必须单列一个 reason —— 它落进任何已有 reason 都是**错误引导**：
 *   · `model-not-allowed` → 「换一个已开放的模型」：模型是好的，换一万个也一样
 *   · `gateway-unavailable` → 「稍后重试即可」：灰度下重试多少次都不会变
 *   · `unknown` → 「原因暂未识别」：诚实但无用
 * 三种都指向「用户该做点别的」，而他**什么都没做错，也没有任何可做的操作**。
 */
describe('W7 灰度：gateway_not_in_rollout', () => {
  /** 服务端 controller/ai/openaiCompat.js 实际发出的文案，两处调用点同一句。 */
  const SERVER_MESSAGE = '你的组织尚未开放官方算力，请稍后再试';

  it('结构化 code → gateway-not-in-rollout（不是 model-not-allowed）', () => {
    expect(classifyGatewayError('gateway_not_in_rollout')).toBe('gateway-not-in-rollout');
    expect(classifyGatewayError({ code: 'gateway_not_in_rollout', message: 'x' }))
      .toBe('gateway-not-in-rollout');
  });

  it('⚠️ 跨语言隐式契约：code 被 SDK 压掉后只剩文案，也必须认出来', () => {
    // openai SDK 把响应体压成 `${status} ${body.error.message}`，
    // `code` 根本不在输入里 ⇒ 文案分支是唯一承重的那条。
    // 危险点：文案里的「未开放」正好命中下面那条
    // `/不在可用范围|白名单|allowlist|未开放|不支持该模型/` → model-not-allowed。
    // 所以这条用例是**专门**为那个抢答的分支写的。
    expect(classifyGatewayError(`503 ${SERVER_MESSAGE}`)).toBe('gateway-not-in-rollout');
    expect(classifyGatewayError(SERVER_MESSAGE)).toBe('gateway-not-in-rollout');
  });

  it('⚠️ 破坏点：不得落进「让用户去改设置」的那两个 reason', () => {
    for (const input of [
      'gateway_not_in_rollout',
      { code: 'gateway_not_in_rollout', message: 'x' },
      `503 ${SERVER_MESSAGE}`,
      SERVER_MESSAGE,
    ]) {
      const got = classifyGatewayError(input);
      expect(got, `${JSON.stringify(input)} → ${got}`).not.toBe('model-not-allowed');
      expect(got, `${JSON.stringify(input)} → ${got}`).not.toBe('gateway-unavailable');
      expect(got, `${JSON.stringify(input)} → ${got}`).not.toBe('unknown');
    }
  });

  it('文案必须说清「不是设置问题」，且不承诺重试有用', () => {
    // 「稍后重试」在这个场景下是**假的**（`gateway-unavailable` 的文案
    // 就写着这句，所以更不能复用它）。文案里出现它就是在骗用户重试。
    const copy = GATEWAY_BUBBLE_COPY['gateway-not-in-rollout'];
    expect(copy, '缺气泡文案').toBeTruthy();
    expect(copy).not.toMatch(/请(重新)?配置|去配置|换一个模型/);
    expect(copy, '灰度是状态不是故障，承诺「重试即可」是假的').not.toMatch(/重试即可|稍后重试/);
  });
});
