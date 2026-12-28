/**
 * Δ179 —— 「认不出来」被读成「sidecar 不可达」，于是**静默重发整个 prompt**。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────────
 * 聊天失败里有两个**互相独立**的问题，此前共用一个 `isGuided` 布尔值：
 *   ① 该不该给用户一句话（分类 / 文案）
 *   ② 该不该**重发**这次请求（传输 / 副作用）
 * `resolveChatFailure` 回答 ①，而 `SessionPanel` 拿 `isGuided=false`
 * 当 ② 的答案 ⇒ 「认不出来」落进「退回普通流式」，**整个 prompt 重发一遍**。
 *
 * ⭐ **这是 Δ177 自己开的口子**：它把自有 Key 的凭证 / 额度 / 限流失败
 *   从 `isGuided=true` 改成 `false`（按归因分流），于是整类失败开始走重发路径。
 *   而**拿到 provider 错误恰恰证明 sidecar 是可达的** ⇒ 重发的前提不成立。
 *
 * 代价不只是多一次请求：第一次若**已流式吐了若干 token** 才断，那一段
 * **已经计费**，重发即**双倍计费**（plan D5/D6：允许重发的窗口 ≠ 重发安全），
 * 且这一轮的工具能力整个丢掉。
 *
 * ── 判据为什么是结构性的 ────────────────────────────────────────────────
 * Rust `commands/gateway.rs` 的**全部**错误出口（逐条查过，不是猜的）：
 *   · `gateway_prompt: request failed: {e}`    ← **唯一**表示没送到
 *   · `gateway_prompt: read body failed: {e}`  ⇒ 连上了、状态码都拿到了
 *   · `gateway_prompt: client build failed: {e}`
 *   · `gateway_prompt: path not allowed: {path}`
 *   · `Gateway error: {status} — {text}`           ⇒ sidecar 明确应答
 *
 * ⭐ `read body failed` 是本文件最要紧的一条负例：它长得最像传输失败，
 *   其实**证明 sidecar 在线**（状态码已到手）。把它算成「不可达」就会重发 ——
 *   「长得像」不是判据。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveChatFailure } from '../llmSetupPrompt';
import { isSidecarUnreachable } from '../sidecarUnreachable';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const wire = (status: number, body: Record<string, unknown>) =>
  `${status}: ${JSON.stringify(body)}`;

/** Rust 侧 `gateway.rs` 逐条抄下来的错误信封。 */
const RUST_ERRORS = {
  requestFailed: 'gateway_prompt: request failed: error sending request for url (http://127.0.0.1:52341/api/employee/ceo/prompt)',
  readBodyFailed: 'gateway_prompt: read body failed: stream did not contain valid UTF-8',
  clientBuildFailed: 'gateway_prompt: client build failed: builder error',
  pathNotAllowed: 'gateway_prompt: path not allowed: /api/other',
  answered: 'Gateway error: 402 Payment Required — {"code":"insufficient_balance"}',
};

/** Δ177/Δ178 用过的每一种真实失败形状 —— 这些**任何一个**重发都是回归。 */
const mustNotResend = [
  wire(402, { message: 'quota', type: 'x', param: null, code: 'insufficient_balance', status: 402 }),
  wire(429, { message: 'slow down', type: 'x', param: null, code: 'rate_limit_exceeded', status: 429 }),
  wire(401, { message: 'bad key', type: 'x', param: null, code: 'invalid_api_key', status: 401 }),
  wire(404, { message: 'no such model', type: 'x', param: null, code: 'model_not_found', status: 404 }),
  'Gateway error: 500 Internal Server Error — No API key found for openai-codex.',
  'Gateway error: 502 — upstream_error',
  '某段完全认不出来的失败',
];

describe('Δ179 isSidecarUnreachable：只有「没送到」才算', () => {
  it('⚠️ 破坏点：唯一的正例是 Rust 的 request failed', () => {
    expect(
      isSidecarUnreachable(RUST_ERRORS.requestFailed),
      'sidecar 没应答时必须判为不可达 —— 否则 dev 回落能力被砍掉',
    ).toBe(true);
  });

  it('⚠️ 破坏点：read body failed 看着像传输失败，其实是「连上了」', () => {
    // ⭐ 这条最容易写错：状态码已经拿到了，说明 sidecar 在线。
    //   把它算成不可达 ⇒ 重发 ⇒ 一次已计费的失败被再发一遍。
    expect(
      isSidecarUnreachable(RUST_ERRORS.readBodyFailed),
      'read body failed 证明 sidecar 在线，不该被判成不可达',
    ).toBe(false);
  });

  it('其余三个 Rust 错误信封都不是「没送到」', () => {
    for (const [name, text] of Object.entries(RUST_ERRORS)) {
      if (name === 'requestFailed') continue;
      expect(isSidecarUnreachable(text), `${name} 被误判成不可达`).toBe(false);
    }
  });

  it('⚠️ 破坏点：Δ177/Δ178 用过的每一种真实失败形状都**不得**重发', () => {
    // ⭐ 这是**回归钉**：Δ179 的存在就是为了让这些形状停在气泡上。
    //   只要有一个被判成不可达，SessionPanel 就会重发整个 prompt。
    for (const text of mustNotResend) {
      expect(isSidecarUnreachable(text), `不该重发：${text.slice(0, 48)}`).toBe(false);
    }
  });

  it('反向对照：自报 sidecar 在线的那几个形状必须判为**在线**', () => {
    // 同一批输入同时喂给两个函数，钉住「它们给的是互补的答案」——
    //   只断言各自为 true/false 的话，两个常量写反了也能一起绿。
    for (const text of mustNotResend.concat(RUST_ERRORS.answered)) {
      expect(isSidecarUnreachable(text), text.slice(0, 32)).toBe(false);
    }
    expect(isSidecarUnreachable(RUST_ERRORS.requestFailed)).toBe(true);
  });
});

describe('Δ179 跨语言契约：Rust 那侧的前缀不能被改掉', () => {
  it('⚠️ 破坏点：gateway.rs 仍产出「request failed」这个前缀', async () => {
    // 与 `extractGatewayErrorText.test.ts` 钉 `Result<String, String>` 同一手法：
    //   两仓独立发版，判据靠一个字面量形状接合，跨仓不 import 对方源码。
    // ⚠️ 能力边界：这条只钉**字面量存在**，不验证 reqwest 实际吐什么。
    // ⭐ plan 076 W6：Rust 的 `commands/gateway.rs` 已**退役**
    //   （sidecar 注册表 100% 覆盖 ⇒ 整族摘掉）⇒ 权威实现搬到 **sidecar**。
    //   ⚠️ 之前这里读 Rust 文件 ⇒ Rust 一退役这条守卫就 ENOENT ⇒ 守卫跟着实现搬家。
    const impl = readFileSync(
      join(__dirname, '..', '..', '..', '..', '..', '..', 'packages', 'clawdao', 'src', 'server', 'commands', 'gateway.ts'),
      'utf-8',
    );
    expect(
      impl,
      '实现侧不再有「request failed」—— 前端 `isSidecarUnreachable` 会永远判 false，dev 回落能力静默消失',
    ).toContain('gateway_prompt: request failed:');
    // 反向对照：sidecar 侧**实际会产出**的信封**必须仍在**（少一个 = 前端少一类判据）。
    for (const lit of [
      'gateway_prompt: path not allowed:',
      'Gateway error: ${resp.status} — ${resp.text}',
    ]) {
      expect(impl, `实现侧少了错误信封：${lit}`).toContain(lit);
    }
    // ⭐⭐ 如实记录：Rust 侧曾有的两个信封在 sidecar 里**没有对应物**
    //   （`read body failed:` / `client build failed:`）——
    //   因为 sidecar 是 **Bun + 内建 fetch**，**没有**「构造 reqwest client 失败」
    //   与「读响应体失败」这两个失败模式。
    //   ⇒ 前端 `RUST_ERRORS` 里保留这两个字面量是**无害的**（永远不会命中），
    //   但**不能**反过来要求 sidecar 产出它们（那是要求它实现不存在的能力）。
  });
});

describe('Δ179 接线：SessionPanel 的回落必须由判据**把门**', () => {
  const read = (rel: string) =>
    stripSourceComments(readFileSync(join(__dirname, '..', '..', '..', rel), 'utf8'));

  it('⚠️ 破坏点：SessionPanel 判「不可达」时必须用 isSidecarUnreachable', () => {
    // 防「把问题挪走」：只在 `llmSetupPrompt` 里写好谓词、调用点不用，
    // 上面所有用例都照样绿 —— 这与 Δ171「能力写好、接线漏了」同族。
    const src = read('components/SessionPanel/index.tsx');
    expect(src, 'SessionPanel 没有用 isSidecarUnreachable 把关 —— 回落仍然是无条件触发')
      .toContain('isSidecarUnreachable(');
    // 自证：needle 对**错误**的写法必须不匹配，否则这条恒绿。
    expect('if (failure.isGuided) { return; }')
      .not.toMatch(/isSidecarUnreachable\([^)]*\)\s*\)?/);
  });

  it('⚠️ 破坏点：必须**取反**使用（正的写法会把回落彻底关掉）', () => {
    // ⭐ 上一条只钉「符号被用到」—— 把它**取反**成 `if (isSidecarUnreachable(…))`
    //   上一条照样全绿，而行为变成了「sidecar 在线时才回落」，正好反了。
    //   ⇒ 「符号被用到」与「用对方向」是两条独立断言。
    const src = read('components/SessionPanel/index.tsx');
    expect(
      src,
      '没有 `!isSidecarUnreachable(` —— 判据被取反了：在线时才回落，正好相反',
    ).toContain('!isSidecarUnreachable(');
  });

  it('不得把「read body failed」当不可达（最长像的那一类）', () => {
    const src = read('components/SessionPanel/index.tsx');
    expect(src, 'SessionPanel 里出现了自己判不可达的分支 —— 判据必须只有一处')
      .not.toMatch(/read body failed/);
  });
});

describe('Δ179 与 Δ177 的关系：归因与传输是两个问题', () => {
  it('⚠️ 破坏点：不可达的失败在**两种归因**下都判为不可达', () => {
    // 归因（provider 身份）与传输（sidecar 通不通）是**正交**的：
    //   官方网关开着而 sidecar 没起来，两边都会遇到。
    //   若有人把 `isSidecarUnreachable` 接到归因上，这条会红。
    expect(resolveChatFailure(RUST_ERRORS.requestFailed, 'official-gateway').isGuided).toBe(false);
    expect(resolveChatFailure(RUST_ERRORS.requestFailed, 'other-provider').isGuided).toBe(false);
    expect(isSidecarUnreachable(RUST_ERRORS.requestFailed)).toBe(true);
  });
});
