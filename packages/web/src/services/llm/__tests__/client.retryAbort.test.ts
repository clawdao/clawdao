/**
 * plan 065 W3.5 / Δ117 — **非流式**路径上的「停止」。
 *
 * ── 这条链是 Δ114 的下一层，缺陷形状完全一样 ────────────────────────
 * Δ114 修的是 `streamChat`：把 `signal` 挂到 fetch 上，点停止真断连。
 * 但 `streamChat` 有一条**降级支**——`streamViaNonStreaming()` ——
 * 它调 `chat()`，而 `chat()` → `callWithAdaptiveRetry` → `callGatewayOnce`
 * **自己造了一个 `AbortSignal.timeout`，把调用方的 signal 整个丢掉了**。
 *
 * ⇒ 用户点「停止」，**在降级模式下依然什么都不会发生**：
 * 连接不断、sidecar 继续生成、**上游继续烧 token**。
 * 而降级模式恰恰是「sidecar 没起来 / 版本旧」时走的**唯一**通路，
 * 也就是最需要「停止」能用的那一种情况。
 *
 * ⭐ 为什么它能躲过 Δ114：`streamChat` 那一层确实把 signal 用上了，
 * 测试也全绿。**断点在它下游一层**，只有把 `chat()` 单独拎出来测才会现形。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ProviderConfig } from '../catalog';

const fetchWithAuthMock = vi.fn();
vi.mock('../../http/gatewayService', () => ({
  fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args),
}));

import { llmClient } from '../client';
import { composeAttemptSignal } from '../retry';
import type { ChatOptions } from '../types';

const reasonName = (s: AbortSignal | undefined) => (s?.reason as { name?: string } | undefined)?.name;

const provider: ProviderConfig = {
  id: 'row-id-not-wire-id',
  name: 'MiniMax (CN)',
  category: 'llm',
  baseUrl: 'https://api.minimaxi.com/v1',
  apiKey: 'sk-test',
  models: ['MiniMax-M3'],
  enabled: true,
};

const base = (): ChatOptions => ({
  provider,
  model: 'MiniMax-M3',
  messages: [{ role: 'user', content: '嗨' }],
});

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

/** 造一个「用户点停止」该有的错误形状。 */
function abortError(): Error {
  const e = new Error('The operation was aborted');
  e.name = 'AbortError';
  return e;
}

beforeEach(() => fetchWithAuthMock.mockReset());
afterEach(() => vi.restoreAllMocks());

describe('Δ117 chat()：用户取消必须真的传下去', () => {
  it('⭐ 取消信号必须挂到 fetch 上（否则点停止在降级模式下无效）', async () => {
    const ac = new AbortController();
    fetchWithAuthMock.mockResolvedValue(jsonResponse({ success: true, text: '好' }));

    await llmClient.chat({ ...base(), signal: ac.signal });

    // 真正被验的是这条：signal 到了 fetch。
    // 缺了它 = 点停止只设了个 flag，上游照烧。
    expect(fetchWithAuthMock.mock.calls[0][1].signal, 'fetch 压根没拿到 signal').toBeDefined();
  });

  it('⭐ 取消后这个 signal 必须真的会 abort（不只是挂了个引用）', async () => {
    const ac = new AbortController();
    // ⚠️ 故意在「没接上 signal」时**正常返回**：缺陷版本下 promise 永不落定，
    // 失败会变成一条看不出原因的挂死超时。有了这条兜底，它会失败成
    // 「promise resolved instead of rejecting」—— 一眼能看出是没接上。
    fetchWithAuthMock.mockImplementation((_url: string, init: { signal?: AbortSignal }) => {
      if (!init?.signal) return Promise.resolve(jsonResponse({ success: true, text: '没被取消' }));
      return new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(abortError()), { once: true });
      });
    });

    const p = llmClient.chat({ ...base(), signal: ac.signal });
    await new Promise((r) => setTimeout(r, 5));
    ac.abort();

    await expect(p).rejects.toBeDefined();
  });

  it('⭐ 用户取消不得被报成「超时」，而且绝不重试（重发 = 白烧一次）', async () => {
    const ac = new AbortController();
    ac.abort();
    fetchWithAuthMock.mockRejectedValue(abortError());

    let caught: unknown;
    try {
      await llmClient.chat({ ...base(), signal: ac.signal });
    } catch (err) {
      caught = err;
    }

    // `isTimeoutError` 把 AbortError 也算成超时（为了兼容 AbortSignal.timeout），
    // 于是「用户主动取消」会被说成「Agent服务未在时限内响应」——
    // 而按那条提示，用户合理地会**再点一次重试**。
    expect((caught as Error)?.message ?? '', '用户取消被误报成超时').not.toMatch(/超时/);
    expect(fetchWithAuthMock, '用户取消后重试 = 白烧一次 token').toHaveBeenCalledTimes(1);
  });

  it('⭐ 参数错误本来要重试时，若此刻用户取消，不得发出第二次请求', async () => {    // 这条是「重试循环里那道 `signal?.aborted` 闸」**是否承重**的判据。
    // 上一条是在第一次调用**之前**就取消 ⇒ 那个分支本来就不会重试，
    // 拿它去验这道闸会得到「删掉也照样绿」的假结论。
    const ac = new AbortController();
    fetchWithAuthMock.mockImplementation(async () => {
      // `mock.calls` 在实现体执行前就已记下，所以这里 length===1 即第一次。
      if (fetchWithAuthMock.mock.calls.length === 1) {
        ac.abort(); // 用户在两次 attempt 之间点了停止
        return {
          ok: false,
          status: 400,
          json: async () => ({}),
          text: async () => 'max_tokens is too large: 999999',
        } as unknown as Response;
      }
      return jsonResponse({ success: true, text: '不该出现的第二次' });
    });

    let caught: unknown;
    try {
      await llmClient.chat({ ...base(), signal: ac.signal });
    } catch (err) {
      caught = err;
    }

    expect(caught, '应当以「已取消」结束，而不是拿到第二次的结果').toBeDefined();
    expect((caught as Error)?.message ?? '').not.toMatch(/不该出现的第二次/);
    expect(fetchWithAuthMock, '取消之后仍然重发了一次').toHaveBeenCalledTimes(1);
  });

  /**
   * ── plan 065 Δ121 / G-4「不无限重试」─────────────────────────────
   *
   * ⚠️ **这条测试的全部价值在 mock 的构造上**：
   * 响应体的 `message` **故意**写成能命中 `CHAT_PARAM_ERROR_PATTERNS` 的样子
   * （`max_tokens is too large`），而 `code` 是 `account_disabled`。
   *
   * 这么构造的原因：删掉 `NON_RETRYABLE_CODES` 那道闸之后，
   * **这个 body 会让重试真的发生**（`adjusted = true`）⇒ 本条变红。
   * 若把 message 写成普通文案，它本来就不匹配任何 pattern，
   * 删掉闸门也照样绿 ⇒ **测试就空跑了**。
   * ⇒ 「不重试」必须由**码**决定，而不是由「文案碰巧不像参数错误」决定。
   *
   * ⭐⭐ Δ180 补记（**本条的形状不是真实 wire**）：
   * 这里的 `{error:{code}}` + 403 是 **sidecar 产不出来的**形状 ——
   * `/api/llm/chat` 的三个失败出口全是 `{success:false, error:"<字符串>"}`。
   * 所以本条验的是 `extractErrorCode` 的 **OpenAI 形状分支**（回归钉，仍有价值），
   * 而**不是**官方网关错误真正会走的那条通道。
   * 真实通道上的同一条不变式由 `retryGateReachesWire.test.ts` 守 ——
   * 判别格实测：同码同正文，在真实形状上发 **3 次**，在这条夹具的形状上发 1 次。
   * ⚠️ 这条「夹具合理但产不出来」的偏差，正是 Δ180 得以藏这么久的原因。
   */
  it('⭐ G-4 account_disabled 不重试 —— 即便响应体看起来像可重试的参数错误', async () => {
    const gatewayError = (code: string, message: string) => ({
      ok: false,
      status: 403,
      headers: { get: () => 'application/json' },
      text: async () =>
        JSON.stringify({ error: { message, type: 'invalid_request_error', param: null, code } }),
      json: async () => ({ error: { code } }),
    });
    fetchWithAuthMock.mockImplementation(() =>
      Promise.resolve(
        gatewayError('account_disabled', 'account disabled: max_tokens is too large: 999999'),
      ),
    );

    let caught: unknown;
    try {
      await llmClient.chat({ ...base() });
    } catch (err) {
      caught = err;
    }

    expect(caught, '应当把 403 抛给调用方而不是吞掉').toBeDefined();
    expect(
      fetchWithAuthMock,
      'account_disabled 仍被重发了一次 ⇒ G-4「不无限重试」不成立',
    ).toHaveBeenCalledTimes(1);
  });

  test('NON_RETRYABLE_CODES 覆盖 G-4 点名的码，且不含任何「参数错误」概念', async () => {
    const { NON_RETRYABLE_CODES } = await import('../retry');
    // G-4 / ADR-045 §2.3 点名的码
    expect(NON_RETRYABLE_CODES.has('account_disabled')).toBe(true);
    // ⚠️ Δ143 删掉 `llm_token_revoked` 的断言并**加上反向断言**：
    //   它在服务端**零命中**（Δ68 把吊销/过期/不存在收敛成 `invalid_api_key`），
    //   留在表里是**死契约**；而只删不加断言的话，下一个人会顺手把它加回来。
    expect(NON_RETRYABLE_CODES.has('llm_token_revoked'),
      '服务端不发这个码（Δ68 已收敛成 invalid_api_key），留在表里是死契约').toBe(false);
    expect(NON_RETRYABLE_CODES.has('invalid_api_key'),
      'Δ68 收敛后的真实码必须在表里 —— 凭证类失败重发一次没有意义').toBe(true);
    // G-14：白名单外模型同样不能靠「发一次试试」解决
    expect(NON_RETRYABLE_CODES.has('model_not_in_allowlist')).toBe(true);
    // ⭐ 反向约束：清单是**码**的名字，不是「文案里像参数错误就算」——
    //   绝不能出现任何 param-pattern 的名字，否则会把「改 max_tokens 再试一次」
    //   这条自适应重试的本职堵死。
    for (const code of NON_RETRYABLE_CODES) {
      expect(
        /invalid_temperature|reasoning_unsupported|max_tokens_too_large|thinking_budget/i.test(
          code as string,
        ),
        `${code} 看起来像「参数错误」，放进来会把自适应重试堵死`,
      ).toBe(false);
    }
  });

  it('不给 signal 时的既有行为不变（走超时，不引入悬空 signal）', async () => {
    fetchWithAuthMock.mockResolvedValue(jsonResponse({ success: true, text: '好' }));

    const result = await llmClient.chat(base());

    expect(result.text).toBe('好');
  });

  it('超时仍然报「超时」（别把超时也一起改成取消）', async () => {
    const e = new Error('timed out');
    e.name = 'TimeoutError';
    fetchWithAuthMock.mockRejectedValue(e);

    let caught: unknown;
    try {
      await llmClient.chat({ ...base(), timeoutMs: 5 });
    } catch (err) {
      caught = err;
    }

    expect((caught as Error)?.message ?? '').toMatch(/超时/);
  });
});

/**
 * ── composeAttemptSignal：错误归因是这个函数存在的全部理由 ──────────────
 *
 * 如果它只是把两个信号「合一下」而不转发 `reason`，
 * 那用户取消就会带着一个说不清来源的 `AbortError`，
 * 而 `isTimeoutError`（故意把 AbortError 也算进去）会把它报成「超时」——
 * 用户按提示再点一次重试，就又是一笔。
 */
describe('Δ117 composeAttemptSignal', () => {
  test('两者都不给 ⇒ 返回 undefined，不制造一个空 signal', () => {
    expect(composeAttemptSignal().signal).toBeUndefined();
    expect(composeAttemptSignal(0).signal).toBeUndefined();
    expect(composeAttemptSignal(undefined, undefined).signal).toBeUndefined();
  });

  test('⭐ 只给取消 ⇒ reason 是 AbortError', () => {
    const ac = new AbortController();
    const { signal, dispose } = composeAttemptSignal(undefined, ac.signal);

    expect(signal?.aborted).toBe(false);
    ac.abort();

    expect(signal?.aborted).toBe(true);
    expect(reasonName(signal)).toBe('AbortError');
    dispose();
  });

  test('⭐ 只给超时 ⇒ reason 是 TimeoutError（与取消分得开）', async () => {
    const { signal, dispose } = composeAttemptSignal(1);

    await new Promise((r) => setTimeout(r, 40));

    expect(signal?.aborted).toBe(true);
    expect(reasonName(signal)).toBe('TimeoutError');
    dispose();
  });

  test('两者都在 ⇒ 先到的那次决定 reason（这里取消先到）', () => {
    const ac = new AbortController();
    const { signal, dispose } = composeAttemptSignal(5, ac.signal);

    ac.abort();

    expect(reasonName(signal)).toBe('AbortError');
    dispose();
  });

  test('⭐⭐ 两者都在时，**超时先到** ⇒ reason 仍是 TimeoutError', async () => {
    // ⚠️ 这条是被变异跑批逼出来的：把 `controller.abort(src.reason)`
    //   改成 `controller.abort()` 时，**其它测试全绿**。
    //   原因有二，两个都得知道：
    //     ① 只给超时时走的是提前 return 那条分支（`AbortSignal.timeout` 原样返回），
    //        压根到不了合成逻辑 ⇒ 那条测试压根测不到这里；
    //     ② 取消先到时 `abort()` 的默认 reason 恰好**也是** `AbortError`，
    //        于是「看起来对」—— 纯巧合，不是保证。
    //   只有「两者都给 + 超时先到」这一格能把 reason 的丢失暴露出来。
    const ac = new AbortController();
    const { signal, dispose } = composeAttemptSignal(1, ac.signal);

    await new Promise((r) => setTimeout(r, 40));
    expect(signal?.aborted, '1ms 的超时没触发').toBe(true);
    expect(reasonName(signal), '超时被说成了取消 ⇒ isTimeoutError / isAbortError 会判错').toBe(
      'TimeoutError',
    );

    // 之后才发生的取消**不得改写**已经定下的 reason。
    ac.abort();
    expect(reasonName(signal)).toBe('TimeoutError');
    dispose();
  });

  test('dispose 之后调用方再 abort 不应再影响已用完的 signal（监听器不泄漏）', () => {
    // attempt 最多 10 次（MAX_RETRY_ATTEMPTS_LIMIT），监听器不清会一路累积。
    const ac = new AbortController();
    const { signal, dispose } = composeAttemptSignal(undefined, ac.signal);

    dispose();
    ac.abort();

    expect(signal?.aborted, 'dispose 之后不该再被调用方的 signal 带动').toBe(false);
  });
});
