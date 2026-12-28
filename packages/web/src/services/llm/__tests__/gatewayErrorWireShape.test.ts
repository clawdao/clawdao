/**
 * Δ171 —— 错误码分类必须按**真实 wire 形状**验，而不是按「服务端文案」。
 *
 * ── 起因（一次差点写错的结论） ────────────────────────────────────────
 * 我先写了个探针，把服务端的**裸中文 message** 直接喂给 `resolveGatewayFailure`，
 * 量到「12 条生产文案里有 6 条没被识别」，其中包括 `daily_cap_reached`。
 * 看着像个 P0，几乎就要按它开工了。
 *
 * ⭐⭐ **那个结论是假的**，而假的理由正是本文件要钉的东西：
 *   客户端**收不到**裸中文 message。实跑真 SDK（真 `openai-completions` 解析器 +
 *   真 openai SDK，只 stub `globalThis.fetch`）取到的真实形状是：
 *
 *     `402: {"message":"算力额度不足","type":"…","code":"insufficient_balance","status":402}`
 *
 *   —— `pi-ai/utils/error-body.js` 的 `formatProviderError` 在无 prefix 时
 *   产出 `` `${norm.status}: ${norm.body}` ``，而 `body` 是
 *   `JSON.stringify(error.error)`，**`code` 字面量就在里面**。
 *   ⇒ `classifyGatewayError` 的 `message.includes(code)` 那条循环**能命中**，
 *   重测是 11/12，不是 6/12。
 *
 * ── 那为什么这个文件仍然必要 ──────────────────────────────────────────
 * 1. **整条错误契约是「承重的巧合」**：它活着**只因为** pi-ai 恰好把整个 body
 *    JSON 化了。`formatProviderError` 同一函数的另一条分支明写着
 *    `if (messageCarriesBody) return norm.message` —— 只要 SDK 哪天走了那条，
 *    **全部 14 个码的 code 快路径同时失效**，且**没有任何测试会红**。
 *    本文件就是那个会红的测试。
 * 2. **`internal_error` 此前在账本两个清单里都不存在**（既没登记、也没
 *    「刻意不登记」）⇒ 500 落到 `isGuided=false`，而三个调用点都把 `false`
 *    读成「sidecar 不可达」⇒ **静默重跑一次请求**。
 * 3. `resolveGatewayFailure` 里的 5xx 快捷分支原来要求状态码后跟**空白**，
 *    而 wire 是**冒号** ⇒ 那条分支对官方网关一次都没成立过。
 *
 * ── 形状从哪来（不要照抄我这句话，去实跑） ─────────────────────────────
 * `sidecar src/__tests__/gatewayErrorWireSeam.test.ts` 用真 SDK 跑同一批
 * 响应体并把真实字符串吐出来；本文件用**同一个构造函数**重建它。
 * 两边靠**一个字面量形状**接合 —— 跨仓不 import 对方源码（Δ153 的做法）。
 */
import { describe, it, expect } from 'vitest';

import { classifyGatewayError, resolveGatewayFailure, GATEWAY_ERROR_REASONS } from '../llmSetupPrompt';

// ⚠️ 刻意**不** import `NON_RETRYABLE_CODES`：可重试性归类是
// `gatewayErrorContractLedger.test.ts` 的职责（它已经把「每个服务端会发的码
// 都必须被显式归类」钉成破坏点）。两个文件各守一件事，不互相抄 ——
// 那正是它们当初各自漂移的原因（Δ143 注释原话）。
//
// ⭐⭐ Δ180：**这两句曾经漏掉第三个跨跳，而且漏的那一跳是承重的。**
// 本文件钉「码 → 分类器」，账本钉「码 → 可重试性表」，两边都绿；
// 但**没有任何一个文件钉「码 → 重试层」** —— 而那一跳当时是断的
// （`extractErrorCode` 读的形状 sidecar 产不出来 ⇒ `code` 恒 undefined）。
// ⇒ 现在由 `retryGateReachesWire.test.ts` 单独守，并按**真实 wire 形状**验。
// 判据固定成一句问句：**「码从服务端到得了要做决定的那一层吗？」**

/**
 * 重建「sidecar 交给客户端的那一串」。
 * ⭐ 这不是随手写的格式 —— 它等于
 *   `${status}: ${JSON.stringify(parsedBody.error)}`，
 * 而 `parsedBody.error` 就是 `buildError()` 造出来的那个对象。
 * `status` 逐个取自服务端各自的 `_fail(status, …)` / `_mapError`。
 */
const wire = (status: number, message: string, code: string): string =>
  `${status}: ${JSON.stringify({
    message,
    type: 'invalid_request_error',
    param: null,
    code,
    status,
  })}`;

/**
 * 逐条查证自 ddn-hub 源码的「状态码 + 用户可见文案」。
 * 改服务端文案/状态码时，这个表会先红。
 *
 * ⚠️⚠️ Δ196：`at` 里的**行号会漂移**（服务端加一行注释，全表就偏一位），
 * 而这张表是整个错误契约的**证据底座** ⇒ 行号一错，证据就成了摆设。
 * 实测：15 条里有 **8 条**的行号指向的是**注释行或空行**，
 * 其中 `allowlist_disabled` 那条指向的行里**根本没有这个码**（该码在服务端
 * `app/` 全域出现 0 次，且只在 `allowed: true` 时产出 ⇒ 根本发不出），
 * 已整行删除。
 * ⇒ 全部行号已重锚到真实行；`wireShapeCitationAnchors.test.ts` 负责防再次漂移。
 * ⭐ `model_not_in_allowlist` 在 controller 里**没有字面量**（走 `error.code = allowed.reason`
 * 运行时值），所以它的锚点指向**设置 message 的那行**而不是码字面量。
 * ⚠️ `gateway_disabled` 在 controller 里有**两个发点、文案不同**：
 *   `:446`（throw → `_mapError` 透传，文案「网关已暂停服务」）与
 *   `:833`（`_fail`，文案「网关已暂停服务，请稍后再试」）。本表记的是后者。
 *   ⇒ 分类**必须靠 `code`** —— 这也是本表早已写明的那条口径。
 */
const REAL: Array<{ code: keyof typeof GATEWAY_ERROR_REASONS; status: number; message: string; at: string }> = [
  { code: 'insufficient_balance', status: 402, message: '算力额度不足', at: 'controller/platform/openaiCompat.js:264' },
  // ⚠️ Δ252：下面那条 `daily_cap_reached` 的 `at` 从 634 挪到 638 ——
  //   因为新增 `quota_expired` 时在它上方插了注释块。
  //   ⭐ `wireShapeCitationAnchors.test.ts` 就是为这件事存在的：
  //   它逐条验证 `at` 那一行**真的含该码或该文案**，行号漂移当场红。
  { code: 'daily_cap_reached', status: 402, message: '今日算力消耗已达上限，请明日再试或升级套餐', at: 'service/platform/openaiCompat.js:909' },
  // Δ252：额度**过期**。与 `insufficient_balance` 同为 402，但文案刻意不同 ——
  //   「额度不足」会被读成「你烧光了」，而他只是到期了。
  { code: 'quota_expired', status: 402, message: '算力额度已过期，请获取新的额度或使用自有 API Key', at: 'service/platform/openaiCompat.js:910' },
  { code: 'invalid_api_key', status: 401, message: '缺少有效身份凭证', at: 'middleware/auth/appAuth.js:116' },
  { code: 'missing_dao_context', status: 400, message: '缺少 DAO 上下文', at: 'controller/platform/openaiCompat.js:462' },
  { code: 'gateway_disabled', status: 503, message: '网关已暂停服务，请稍后再试', at: 'controller/platform/openaiCompat.js:491' },
  { code: 'allowlist_not_configured', status: 503, message: '网关模型白名单未配置，请联系管理员', at: 'controller/platform/openaiCompat.js:602' },
  { code: 'gateway_not_in_rollout', status: 503, message: '你的组织尚未开放官方算力，请稍后再试', at: 'controller/platform/openaiCompat.js:523' },
  { code: 'model_not_in_allowlist', status: 403, message: '模型不在可用范围内：gpt-4o', at: 'controller/platform/openaiCompat.js:84' },
  { code: 'account_disabled', status: 401, message: 'This account has been disabled. Contact support.', at: 'middleware/auth/appAuth.js:111' },
  // ⚠️ 这一条的 message 是**透传**的（`_mapError:227` 直接用 `error.message`），
  //   服务端那边是 `模型不可用：${ref || '(未指定)'}`。这里固定一个 ref ——
  //   分类靠的是 `code`，不靠这句文案（⑤ 就是证明这一点的那条）。
  { code: 'model_not_found', status: 404, message: '模型不可用：(未指定)', at: 'service/platform/openaiCompat.js:618' },
  // ⚠️ `at` 指向 **ddn-hub** 的 `server/app/controller/ai/openaiCompat.js`（行号随该文件变动）。
  //   2026-10-02（plan 065 Δ284）由 `middleware/ddnSecurity.js:77` 改为 `:154`
  //   —— `_failRateLimited()` 里 `this._fail(429, 'rate_limit_exceeded', …)`，
  //   是这个码**唯一**真正拼进 429 报文的的地方。
  //   ⚠️ 旧出处**从加进来起就是错的**：`git log --all -S` 显示 `ddnSecurity.js`
  //   在任何分支的任何提交里都**没出现过** `rate_limit_exceeded`。
  //   旧注释写的「Δ267 在该文件补了 9 行把它顶下去、当场被逮到」与代码史不符，已删。
  //   为什么它一直没红：这条守卫在**读不到 ddn-hub 时静默 return**（fail-open），
  //   而跨仓软链 `clawdao-worktrees/ddn-hub` 是后来才建好的 ⇒ 守卫一直在空转。
  //   软链到位后它当场逮到了这一条 ⇒ **「闸门没有牙」与「出处本身是错的」是两件事，
  //   前者恰好掩盖了后者** —— 修好闸门不等于它守的东西是对的。
  { code: 'rate_limit_exceeded', status: 429, message: '请求过于频繁，请稍后再试', at: 'controller/platform/openaiCompat.js:196' },
  { code: 'dao_access_denied', status: 403, message: 'You are not a member of "Acme". Ask an owner of that DAO to add you, or switch to another DAO.', at: 'middleware/auth/appAuth.js:180' },
  { code: 'upstream_error', status: 502, message: 'AI 对话失败', at: 'controller/platform/openaiCompat.js:258' },
  // Δ171 补进来的那条。它此前不在本文件、也不在账本任何一侧。
  { code: 'internal_error', status: 500, message: 'AI 对话失败', at: 'controller/platform/openaiCompat.js:245' },
];

describe('Δ171 网关错误码：按真实 wire 形状分类', () => {
  it('① 防空抽：这张表真的覆盖了码表里的每一个键', () => {
    const known = new Set(Object.keys(GATEWAY_ERROR_REASONS));
    const covered = new Set(REAL.map(r => r.code));
    const missing = [...known].filter(k => !covered.has(k));
    expect(
      missing,
      `码表里有 ${missing.length} 个键没被本文件用真实形状验过：${JSON.stringify(missing)} —— `
      + '新增码时必须在这里加一行，否则它的 wire 形状没人验',
    ).toEqual([]);
  });

  it('② ⭐ 每一个码都必须从真实 wire 形状里分类到它登记的 reason', () => {
    const wrong: string[] = [];
    const unguided: string[] = [];
    for (const r of REAL) {
      const s = wire(r.status, r.message, r.code);
      expect(classifyGatewayError(s), `${r.code}(${r.at}) 连码表都没进`).not.toBeNull();
      const got = classifyGatewayError(s);
      if (got !== GATEWAY_ERROR_REASONS[r.code]) {
        wrong.push(`${r.code} → 实得 ${got}，登记 ${GATEWAY_ERROR_REASONS[r.code]}（${r.at}）`);
      }
      if (!resolveGatewayFailure(s).isGuided) unguided.push(`${r.code} → isGuided=false`);
    }
    expect(wrong, `分类与登记不一致：\n  ${wrong.join('\n  ')}`).toEqual([]);
    // ⭐ 这条才是要害：`isGuided=false` 在三个调用点都被读成
    // 「sidecar 不可达」⇒ 会**静默重跑一次请求**（见 SessionPanel catch 分支）。
    expect(unguided, `这些码会让客户端重跑请求：\n  ${unguided.join('\n  ')}`).toEqual([]);
  });

  it('③ 5xx 快捷分支必须认 wire 的**冒号**形状（Δ171 的真缺陷）', () => {
    // 这条独立于 ②：即使 ② 因为 code 命中而绿，这条分支本身仍要能工作 ——
    // 因为它兜的是「码不在表里但状态是 5xx」的那种将来。
    const fivexx = wire(500, 'AI 对话失败', 'some_code_nobody_registered_yet');
    expect(
      /^\s*5\d\d[:\s]/.test(fivexx),
      `wire 形状是「冒号」，正则却要求空白 —— 该分支对官方网关一次都没成立过：${fivexx.slice(0, 24)}…`,
    ).toBe(true);
    expect(resolveGatewayFailure(fivexx).isGuided).toBe(true);
  });

  it('④ 反向对照：wire 里**没有**码时，不得凭空判成额度问题', () => {
    // ⭐ 没有这条，② 可能是一条「只要 message 含任意已知码就绿」的断言 ——
    //   而它证明不了「分类靠的是码而不是碰巧的文案」。
    const noCode = `${402}: ${JSON.stringify({ message: '算力额度不足', type: 'invalid_request_error', param: null, status: 402 })}`;
    // 文案兜底仍会命中 `balance-exhausted`（这是**刻意**的：Δ29 之后
    // 服务端改文案也要有中文兜底）⇒ 所以这里只断言它**不是** unknown，
    // 并明确记下「这条不构成反向证明」，真正的反向证明在 ⑤。
    expect(resolveGatewayFailure(noCode).reason).toBe('balance-exhausted');
  });

  it('⑤ ⭐ 反向对照：塞一个**未知**码 + 与额度无关的文案 ⇒ 不得判成额度问题', () => {
    const unknownCode = 'totally_unknown_code_xyz';
    const s = wire(418, '上游返回了一个没人登记过的形状', unknownCode);
    const r = resolveGatewayFailure(s);
    // 418 不是 5xx ⇒ 不该被 5xx 分支捞走；文案里没有额度/白名单/限流词
    // ⇒ 只能落到 unknown（诚实），绝不能是 balance-exhausted。
    expect(
      ['balance-exhausted', 'daily-cap'],
      `未知码被判成了额度问题：${r.reason} —— 那会让用户去充值`,
    ).not.toContain(r.reason);
    expect(r.reason).toBe('unknown');
  });
});
