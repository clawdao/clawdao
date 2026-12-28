/**
 * plan 065 Δ180 —— **「码从服务端到得了要做决定的那一层吗？」**
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────
 * `callWithAdaptiveRetry` 的 G-4 闸门是
 *   `if (res.code && NON_RETRYABLE_CODES.has(res.code)) break;`
 * 而 `res.code` 来自 `extractErrorCode(bodyText)`，它原来**只**认 OpenAI 形状
 * 的 `error.code`。可是 `callGatewayOnce` 唯一的服务端是 **sidecar**
 * （`fetchWithAuth` 永远打 `http://127.0.0.1:<port>`，从不直连 ddn-hub），
 * 它的 `/api/llm/chat` 三个失败出口产出的全是 `{success:false, error:"<串>"}`：
 *
 *   ① `launcher.ts:1173` 400 —— 缺 provider/model/messages
 *   ② `pi-chat.ts:399` 失败**不抛** → `pi-runtime.chat()` 原样返回 →
 *      `launcher.ts:1211` `c.json(result)` ⇒ **HTTP 200** + `{success:false,error}`
 *      —— 这才是网关错误到达客户端的**主通道**
 *   ③ `launcher.ts:1214` catch 500 —— pi-ai 真的抛了
 *
 * 一个都没有 `error.code`（`error` 是字符串）⇒ `code` 恒 `undefined`
 * ⇒ 这道闸**从建立到 Δ180 一次都没被查过**。
 *
 * ⭐ 为什么藏了这么久：**真实文案全都不命中任何 `CHAT_PARAM_ERROR_PATTERNS`**，
 * 于是「pattern 兜底」给出了与闸门**完全相同**的答案（都只发 1 次），
 * 两条路径互相掩护。要让两者分叉，正文必须命中 pattern ——
 * 那正是本文件 ① 与 ② 互为反向对照的原因。
 *
 * ── 为什么既有测试没抓到 ────────────────────────────────────────────
 * `client.retryAbort.test.ts` 的 G-4 那条用的是
 * `{error:{code}}` + 403 —— **sidecar 产不出来的形状**（Δ153/Δ171 同族：
 * 夹具合理，但产不出来）。`gatewayErrorWireShape.test.ts` 钉「码→分类器」，
 * `gatewayErrorContractLedger.test.ts` 钉「码→可重试性表」，**两边都绿**，
 * 而「码→重试层」这一跳没人守。
 *
 * ⚠️ 诚实标注严重性：今天**官方网关**发的是中文文案，不命中任何 pattern，
 * ⇒ 这条缺陷在官方网关上**尚不可达**，是**潜伏**的 P1 而不是活的 P0。
 * 但它是用户自有 Key 那条一等通路上**唯一**的护栏（那里的正文是厂商原文），
 * 且任何一次文案改动 / 新增 pattern 都会立刻击穿。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ProviderConfig } from '../catalog';
import { stripSourceComments as stripComments } from '../../../test-utils/stripSourceComments';

const fetchWithAuthMock = vi.fn();
vi.mock('../../http/gatewayService', () => ({
  fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args),
}));

import { llmClient } from '../client';
import {
  NON_RETRYABLE_CODES,
  extractErrorCode,
  composeAttemptSignal,
} from '../retry';
import { GATEWAY_ERROR_REASONS } from '../llmSetupPrompt';
import { CHAT_PARAM_ERROR_PATTERNS } from '../chatParams';

// ⚠️ 用 `__dirname` 而不是 `new URL(…, import.meta.url)`：本仓 vitest 下
//   `import.meta.url` 不是 file URL（`readFileSync` 抛 ERR_INVALID_URL_SCHEME）。
//   与 `gatewayBubbleCopyCoverage.test.ts` 同一个写法。
const RETRY_SRC = path.resolve(__dirname, '..', 'retry.ts');

const provider: ProviderConfig = {
  id: 'row-id-not-wire-id',
  name: 'MiniMax (CN)',
  category: 'llm',
  baseUrl: 'https://api.minimaxi.com/v1',
  apiKey: 'sk-test',
  models: ['MiniMax-M3'],
  enabled: true,
};

const base = () => ({
  provider,
  model: 'MiniMax-M3',
  messages: [{ role: 'user' as const, content: '嗨' }],
});

/**
 * pi-ai `utils/error-body.js::formatProviderError` 的真实产物：
 * `` `${norm.status}: ${norm.body}` ``，而 `body = JSON.stringify(error.error)`。
 * 形状由 `gatewayErrorWireShape.test.ts` 用**同一个构造函数**独立重建
 * （跨仓不 import 对方源码，Δ153 的做法）。
 */
const piAiMessage = (status: number, code: string, message: string): string =>
  `${status}: ${JSON.stringify({
    message,
    type: 'invalid_request_error',
    param: null,
    code,
    status,
  })}`;

/** 形状 ②：**HTTP 200** + `{success:false, error}`（网关错误的主通道）。 */
const wire200 = (code: string, message: string) => {
  const body = { success: false, error: piAiMessage(402, code, message) };
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
};

/** 形状 ③：HTTP 500 + `{success:false, error}`（launcher 的 catch）。 */
const wire500 = (code: string, message: string) => {
  const body = { success: false, error: piAiMessage(402, code, message) };
  return {
    ok: false,
    status: 500,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
};

/** 形状 ①：OpenAI 形状 + 403 —— **sidecar 产不出来**（留给 `client.retryAbort`）。 */
const wireOpenAi = (code: string, message: string) => ({
  ok: false,
  status: 403,
  headers: { get: () => 'application/json' },
  json: async () => ({ error: { code } }),
  text: async () =>
    JSON.stringify({ error: { message, type: 'invalid_request_error', param: null, code } }),
}) as unknown as Response;

/** 正文命中 `CHAT_PARAM_ERROR_PATTERNS` —— 让「闸门」与「pattern 兜底」分叉。 */
const PATTERN_BODY = 'max_tokens is too large: 999999';

const attemptsFor = async (resp: Response) => {
  fetchWithAuthMock.mockReset();
  fetchWithAuthMock.mockResolvedValue(resp);
  try {
    await llmClient.chat(base());
  } catch {
    /* 失败正是预期 */
  }
  return fetchWithAuthMock.mock.calls.length;
};

beforeEach(() => fetchWithAuthMock.mockReset());
afterEach(() => vi.restoreAllMocks());

describe('Δ180 真实 wire 形状', () => {
  it('① ⭐ 防空抽：夹具必须**真的**命中参数 pattern，否则下面全是「碰巧 1 次」', () => {
    // ⭐ 这是本文件最要紧的一条。缺陷版之所以能长期存活，正是因为
    //   「pattern 兜底」和「闸门」给出了同一个答案（都 1 次）——
    //   而那**不代表闸门被查过**。所以先把「两者会分叉」这件事证出来。
    const text = JSON.stringify({
      success: false,
      error: piAiMessage(402, 'account_disabled', PATTERN_BODY),
    });
    const hit = CHAT_PARAM_ERROR_PATTERNS.filter(p => p.match.test(text));
    expect(
      hit.length,
      '夹具正文没命中任何 CHAT_PARAM_ERROR_PATTERNS ⇒ 「不重试」会由 pattern '
        + '兜底给出，闸门坏掉也测不出来。换个正文。',
    ).toBeGreaterThan(0);
    // 且必须真的改得了参数（adjust 产不出新参数 ⇒ 同样不会重发）
    expect(
      hit.some(p => p.adjust({ max_tokens: 999999 }) !== null),
      '命中的 pattern 没能改出参数 ⇒ 重试循环不会发第二次。换个 pattern 或正文。',
    ).toBe(true);
  });

  it('② ⭐⭐ 判别格：不可重试的码在**真实形状**上必须只发 1 次', async () => {
    for (const code of ['account_disabled', 'insufficient_balance', 'internal_error', 'daily_cap_reached']) {
      const via200 = await attemptsFor(wire200(code, PATTERN_BODY));
      const via500 = await attemptsFor(wire500(code, PATTERN_BODY));
      expect(
        via200,
        `${code} 走 HTTP 200（网关错误的主通道）被重发了 ${via200} 次 ⇒ `
        + 'NON_RETRYABLE_CODES 闸门没被查到 —— extractErrorCode 没认出真实 wire 形状',
      ).toBe(1);
      expect(
        via500,
        `${code} 走 HTTP 500 被重发了 ${via500} 次 ⇒ 同上`,
      ).toBe(1);
    }
  });

  it('③ ⭐ 反向对照：不在表里的码**必须仍然重发**（不得把自适应重试堵死）', async () => {
    // ⭐ ② 的镜像。没这条，② 可能只是「把所有重试都关了」也照样绿。
    for (const code of ['upstream_error', 'model_not_found', 'a_code_nobody_registered']) {
      const n = await attemptsFor(wire200(code, PATTERN_BODY));
      expect(
        n,
        `${code} 不在 NON_RETRYABLE_CODES 里，正文也命中 pattern ⇒ 本该重发，却只发了 ${n} 次`,
      ).toBeGreaterThan(1);
    }
  });

  it('④ ⭐ 整张表逐码验：NON_RETRYABLE_CODES 的每一个码都得拦得住', async () => {
    for (const code of NON_RETRYABLE_CODES) {
      const n = await attemptsFor(wire200(code, PATTERN_BODY));
      expect(n, `${code} 明明在永不重试表里，却被重发了 ${n} 次`).toBe(1);
    }
  });

  it('⑤ ⭐ 逐码可达：每个登记的服务端码都能从真实 wire 里被取出来', async () => {
    const known = Object.keys(GATEWAY_ERROR_REASONS);
    // 防空抽：这张表本身不能是空的（否则 ⑤ 是一条恒真断言）
    expect(known.length, 'GATEWAY_ERROR_REASONS 变空了，先确认再改这条').toBeGreaterThan(10);

    const missed: string[] = [];
    for (const code of known) {
      const bare = piAiMessage(402, code, '算力额度不足');
      // ⚠️ 两种**不同**的投递形状（Δ171 配套④：两条通道取错误不是同一段代码）：
      //   包裹串 —— `!res.ok` 分支喂进来的整个响应体
      //   裸串   —— `!data.success` 分支直接把 `data.error` 当 body
      const viaWrapped = extractErrorCode(JSON.stringify({ success: false, error: bare }));
      const viaBare = extractErrorCode(bare);
      if (viaWrapped !== code || viaBare !== code) {
        missed.push(`${code}（包裹 ${String(viaWrapped)} / 裸串 ${String(viaBare)}）`);
      }
    }
    expect(
      missed,
      `这些服务端码到不了重试层，它们的不重试性只是「碰巧正确」：\n  ${missed.join('\n  ')}`,
    ).toEqual([]);
  });

  it('⑥ 回归钉：OpenAI 形状（既有夹具用的那条分支）不得被改坏', () => {
    expect(extractErrorCode('{"error":{"code":"account_disabled"}}')).toBe('account_disabled');
    expect(extractErrorCode('{"code":"flat_shape","status":402}')).toBe('flat_shape');
  });

  it('⑦ 两条通道取错误不是同一段代码：包裹串与裸串都必须能取到码', () => {
    // Δ171 配套④。sidecar 把 pi-ai 的错误拍扁成字符串后有两种投递方式：
    const bare = piAiMessage(402, 'insufficient_balance', '算力额度不足');
    expect(
      extractErrorCode(bare),
      '裸串（`!data.success` 分支直接把 data.error 当 body）取不到码',
    ).toBe('insufficient_balance');
    expect(
      extractErrorCode(JSON.stringify({ success: false, error: bare })),
      '包裹串（`!res.ok` 分支的 500 出口）取不到码',
    ).toBe('insufficient_balance');
  });

  it('⑧ 防下溢：取不到码时返回 undefined，且**不抛**', () => {
    for (const input of [
      '',
      undefined,
      null,
      'AI 对话失败',
      '{}',
      '{"error":"纯字符串没有 JSON"}',
      '{"error":{}}',
      '{"code":123}',
      '{"code":""}',
      '{"success":false,"error":"Stream ended without a done/error event"}',
      'not json at all { broken',
    ]) {
      expect(() => extractErrorCode(input as string), `输入 ${String(input)} 把提取函数抛了`).not.toThrow();
      expect(
        extractErrorCode(input as string),
        `输入 ${String(input)} 居然取出了码`,
      ).toBeUndefined();
    }
  });
});

/**
 * ── 接线守卫：符号「被用到」与「用对方向」是两条独立断言 ──────────────
 * Δ179 配套⑤：只查 `toContain('isSidecarUnreachable(')` 时，把它取反成
 * `if (isSidecarUnreachable(…))` 照样全绿，而行为正好相反。
 */
const GATE_LINE = 'if (res.code && NON_RETRYABLE_CODES.has(res.code)) break;';
/** 「取反」的样子：判据前多了个 `!`。 */
const NEGATED_GATE = /!\s*res\.code/;

describe('Δ180 接线：闸门在两条通道上都被查，且方向正确', () => {
  const code = stripComments(readFileSync(RETRY_SRC, 'utf-8'));

  it('⚠️ 防空抽：方向守卫得靠**合成样本**自证，不拿源码当前内容当前提', () => {
    // Δ170 规则一：拿「某个源文件的当前内容」当自证前提，缺陷一修完，
    // 痕迹就消失、自证跟着作废。所以这里造一份**取反的**合成闸门行，
    // 断言方向守卫对它敏感、对真实写法不敏感。
    expect(
      NEGATED_GATE.test(GATE_LINE.replace('res.code', '!res.code')),
      '方向守卫对「取反」不敏感 ⇒ 「用对方向」那条是空断言',
    ).toBe(true);
    expect(
      NEGATED_GATE.test(GATE_LINE),
      '方向守卫把真实写法也判成取反 ⇒ 锚点已漂，先确认再改这条测试',
    ).toBe(false);
    expect(code.length, '读不到 retry.ts 源码').toBeGreaterThan(1000);
  });

  it('① 符号「被用到」：闸门在重试循环里，且写法是上面那份', () => {
    expect(
      code,
      '闸门行不见了（改名 / 改写 / 挪走）—— 先确认再改这条测试',
    ).toContain(GATE_LINE);
  });

  it('② ⭐ 符号「用对方向」：闸门不得被取反', () => {
    expect(
      NEGATED_GATE.test(code),
      '闸门判据被取反了（`!res.code`）⇒ 行为与意图正好相反',
    ).toBe(false);
  });

  it('③ 闸门在 `!res.ok` 通道上被查（形状 ③）', () => {
    expect(code, '`!res.ok` 分支不再提取码 ⇒ 500 出口的闸门失效').toMatch(
      /const code = extractErrorCode\(text\);/,
    );
  });

  it('④ ⭐ 闸门在 `!data.success` 通道上也被查（形状 ②，主通道）', () => {
    // 缺陷版这里**根本没有** `extractErrorCode` —— 而这条正是主通道。
    expect(
      code,
      '`!data.success` 分支没有填 code ⇒ 官方网关错误走的那条路上闸门从未生效',
    ).toMatch(/code: extractErrorCode\(data\.error\)/);
  });

  it('⑤ composeAttemptSignal 仍是本文件唯一造 signal 的地方（别新造第二条）', () => {
    expect(code, 'composeAttemptSignal 被移走了 —— 先确认再改这条').toMatch(
      /composeAttemptSignal\(timeoutMs, callerSignal\)/,
    );
  });
});
