/**
 * Δ215 — SessionPanel 接缝重建的**行为**验证。
 *
 * ── 为什么静态守卫不够 ─────────────────────────────────────────────────
 * `sidecarUnreachableContract.test.ts` 钉的是**字面量**
 * （`!isSidecarUnreachable(` 必须在源码里出现）。这能挡住「判据被取反」，
 * 挡不住**分支结构本身写错**：比如把 `return` 漏掉，于是「认不出来的失败」
 * 照样落进下面的 `streamChat` 重发整个 prompt —— 字面量还在，行为已经反了。
 *
 * ⭐ 这正是 Δ153/Δ155 的老教训：「两侧测试各自成立 ≠ 中间那一跳被覆盖」。
 * 本文件把中间那一跳（catch → 判定 → 回落/返回）单独验一遍。
 *
 * ── 为什么能测 ─────────────────────────────────────────────────────────
 * `chatWithCharacter` 是组件内闭包，**不能 import**。但它依赖的三个纯函数
 * （`resolveChatFailure` / `isSidecarUnreachable` / `isOfficialGatewayEntry`）
 * 都是真相源导出 ⇒ 这里**照搬 SessionPanel 的分支结构**，
 * 用真实 wire 形状跑一遍，证明「这个结构」的重发面为零。
 *
 * ⚠️ 能力边界（必须先读）：
 *   本文件**不渲染** SessionPanel，也**不能**证明组件真的调用了这段结构
 *   （那半边由 `sidecarUnreachableContract.test.ts` 的字面量守卫负责）。
 *   它证明的是：**按这个结构接线，重发面为零**。
 *   两半合起来才是完整保证 —— 与 `llmChatFieldForwarding.test.ts`
 *   顶部「能力边界写明」的同一条纪律。
 */
import { describe, expect, it } from 'vitest';
import {
  resolveChatFailure,
} from '../llmSetupPrompt';
import { isSidecarUnreachable } from '../sidecarUnreachable';

/** Rust `gateway.rs` 的五种错误信封（逐条抄自 `sidecarUnreachableContract.test.ts`）。 */
const RUST_ERRORS = {
  requestFailed:
    'gateway_prompt: request failed: error sending request for url (http://127.0.0.1:52341/api/employee/ceo/prompt)',
  readBodyFailed: 'gateway_prompt: read body failed: stream did not contain valid UTF-8',
  clientBuildFailed: 'gateway_prompt: client build failed: builder error',
  pathNotAllowed: 'gateway_prompt: path not allowed: /api/other',
  answered: 'Gateway error: 402 Payment Required — {"code":"insufficient_balance"}',
};

const wire = (status: number, body: Record<string, unknown>): string =>
  `Gateway error: ${status} ${statusText(status)} — ${JSON.stringify(body)}`;

function statusText(status: number): string {
  return { 401: 'Unauthorized', 402: 'Payment Required', 429: 'Too Many Requests', 500: 'Internal Server Error' }[
    String(status)
  ] ?? 'Error';
}

/** Δ177/Δ178 用过的每一种真实失败形状 —— 任何一个重发都是回归。 */
const MUST_NOT_RESEND = [
  wire(402, { message: 'quota', code: 'insufficient_balance', status: 402 }),
  wire(429, { message: 'slow down', code: 'rate_limit_exceeded', status: 429 }),
  wire(401, { message: 'bad key', code: 'invalid_api_key', status: 401 }),
  RUST_ERRORS.readBodyFailed,
  RUST_ERRORS.clientBuildFailed,
  RUST_ERRORS.pathNotAllowed,
  RUST_ERRORS.answered,
];

/** 唯一允许重发的：sidecar 根本没收到请求。 */
const MAY_RESEND = [RUST_ERRORS.requestFailed];

/**
 * SessionPanel 重建后的分支结构（`index.tsx` 的 `catch (gatewayErr)`）。
 * 写成独立函数是为了能直接跑 —— 结构与源码逐行对应。
 */
function classify(gatewayErr: string, attribution: 'official-gateway' | 'other-provider'):
  | { action: 'guide'; copy: string }
  | { action: 'report' }
  | { action: 'resend' } {
  const failure = resolveChatFailure(gatewayErr, attribution);
  if (failure.isGuided) return { action: 'guide', copy: failure.copy };
  // 下面是 Δ179 的把门：认不出来 ≠ 可以重试。
  if (!isSidecarUnreachable(gatewayErr)) return { action: 'report' };
  return { action: 'resend' };
}

describe('Δ215: SessionPanel 接缝重建的行为验证（不重发的 wire 形状）', () => {
  it('防空抽：这套分类器真的会分出不同动作', () => {
    // 若三个动作永远相同，下面所有「不得重发」都是恒真 —— 先证明它在分类。
    const actions = new Set(
      [
        classify(wire(402, { code: 'insufficient_balance', status: 402 }), 'official-gateway'),
        classify(RUST_ERRORS.readBodyFailed, 'other-provider'),
        classify(RUST_ERRORS.requestFailed, 'other-provider'),
      ].map((r) => r.action),
    );
    expect(actions.size, `分类器只产出了 ${[...actions].join(',')} —— 下面会全是恒真`).toBe(3);
  });

  it('两种归因下，每一种「不得重发」的真实 wire 形状都不重发', () => {
    for (const attribution of ['official-gateway', 'other-provider'] as const) {
      for (const shape of MUST_NOT_RESEND) {
        expect(
          classify(shape, attribution).action,
          `${attribution}：${shape.slice(0, 60)} 被判成重发了`,
        ).not.toBe('resend');
      }
    }
  });

  it('sidecar 真不可达时仍然重发（回落能力不能被误关）', () => {
    for (const attribution of ['official-gateway', 'other-provider'] as const) {
      expect(classify(RUST_ERRORS.requestFailed, attribution).action).toBe('resend');
    }
  });

  it('归因与传输正交：官方网关开着而 sidecar 没起来，两边都要能到重发', () => {
    // 若有人把 isSidecarUnreachable 接到归因上，这里会红。
    expect(classify(RUST_ERRORS.requestFailed, 'official-gateway').action).toBe('resend');
    expect(classify(RUST_ERRORS.requestFailed, 'other-provider').action).toBe('resend');
  });

  it('读起来像传输失败的那一类（read body failed）绝不重发', () => {
    // 它长得最像，但**证明 sidecar 在线**（状态码已到手）。
    expect(isSidecarUnreachable(RUST_ERRORS.readBodyFailed)).toBe(false);
    expect(classify(RUST_ERRORS.readBodyFailed, 'other-provider').action).not.toBe('resend');
  });
});
