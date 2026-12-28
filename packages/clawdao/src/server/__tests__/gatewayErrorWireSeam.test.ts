/**
 * Δ171 —— 跨仓接缝（**非流式**）：额度拒绝的 402 走真 SDK 后，
 * 客户端究竟收到什么字符串。
 *
 * ── 为什么已有那个 seam 测试还不够 ─────────────────────────────────────
 * `gatewayErrorCodeSeam.test.ts`（Δ153）验的是**流式**通道：
 * 网关在 SSE 帧里塞 `error` 信封。而**额度拒绝根本走不到流式** ——
 * `service/ai/openaiCompat.js` 的 `precheckQuota` 在开流**之前**就抛，
 * 于是失败以「非流式 HTTP 402 + JSON body」的形式到达 pi-ai。
 * 两条通道的取错误路径**不是同一段代码**：
 *   · 流式   → 解析器在 chunk 里撞到 `error` 字段（SDK 抢先抛）
 *   · 非流式 → SDK 拿到 4xx，按 `APIError` 抛，`utils/error-body.js` 归一化
 * ⇒ 「额度用完」这条**最常见、最该被正确归因**的路径，
 *   此前**一次都没有被跑过**。
 *
 * ── 本文件钉住的那个「承重巧合」 ──────────────────────────────────────
 * 客户端 `classifyGatewayError` 的 code 快路径是
 * `message.includes('daily_cap_reached')` 这类**字面量包含**。
 * 它能命中，**只因为** `formatProviderError` 在无 prefix 时产出
 * `` `${norm.status}: ${norm.body}` `` 而 `norm.body = JSON.stringify(error.error)`
 * —— 也就是**整个 body 被 JSON 化进了 message**，码字面量顺带在里面。
 *
 * 同一函数的另一条分支明写着 `if (messageCarriesBody …) return norm.message`
 * —— **只要 SDK 哪天走了那条，13 个码的快路径同时失效，客户端一个都不会红。**
 * ⇒ 这就是本文件存在的理由：把「巧合」变成「一旦不成立就红」。
 *
 * ── 为什么必须跑真身 ──────────────────────────────────────────────────
 * 整段行为发生在 vendor 内部。造一个「长得像 SDK 输出」的桩就是在复述假设
 * —— Δ149 正是那么写的（`errorMessage: 'Provider finish_reason: upstream_error'`），
 * 而真跑一遍证明 SDK 压根不产出那个值。
 * ⇒ 这里只 stub socket（`globalThis.fetch`），解析器与 openai SDK 全真。
 *
 * 运行：`bun test src/__tests__/gatewayErrorWireSeam.test.ts`（在 agent-server 根目录）
 */
import { describe, expect, test } from 'bun:test';

import { stream } from '@earendil-works/pi-ai/api/openai-completions';
import { mapEvent } from '../pi-runtime';

const MODEL = {
  id: 'gpt-4o',
  api: 'openai-completions',
  provider: 'ddn-official',
  baseUrl: 'https://ddn.test/v1',
  name: 'gpt-4o',
  input: [ 'text' ],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128000,
  maxTokens: 8192,
};

/**
 * ⭐ 跨仓字节锚点：**逐字**取自 ddn-hub
 * `server/app/service/ai/openaiCompat.js` 的 `buildError()` /
 * `controller/ai/openaiCompat.js` 的 `buildError(status, code, message, param)`。
 *
 * 那边改了文案、状态码或**信封形状**，本文件会先红 ——
 * 而它红的时候，正是「客户端那份码表可能已经对不上」的那一刻。
 * （不采用跨仓 import 源码：两个仓不是同一个包，测试不该为它建依赖。）
 */
const CASES = [
  {
    code: 'insufficient_balance',
    status: 402,
    message: '算力额度不足',
    at: 'controller/ai/openaiCompat.js:222',
  },
  {
    code: 'daily_cap_reached',
    status: 402,
    message: '今日算力消耗已达上限，请明日再试或升级套餐',
    at: 'service/ai/openaiCompat.js:541',
  },
  {
    code: 'invalid_api_key',
    status: 401,
    message: '缺少有效身份凭证',
    at: 'controller/ai/openaiCompat.js:393',
  },
  {
    code: 'internal_error',
    status: 500,
    message: 'AI 对话失败',
    at: 'controller/ai/openaiCompat.js:203',
  },
] as const;

const realFetch = globalThis.fetch;

/** 把一个 HTTP 错误响应喂给**真**解析器，返回它吐出的全部事件。 */
async function runThroughRealSdk(status: number, body: unknown): Promise<Record<string, any>[]> {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;
  try {
    const out: Record<string, any>[] = [];
    for await (const ev of stream(
      MODEL as never,
      { messages: [ { role: 'user', content: 'hi' } ] } as never,
      { apiKey: 'test-key' } as never,
    )) {
      out.push(ev as Record<string, any>);
    }
    return out;
  } finally {
    globalThis.fetch = realFetch;
  }
}

/** 真 `mapEvent` 把它变成 sidecar 对外发的事件载荷（客户端只读这一段文本）。 */
function throughMapEvent(events: Record<string, any>[]): string {
  const last = events[events.length - 1];
  const mapped = mapEvent({
    type: 'message_update',
    assistantMessageEvent: last,
  } as never);
  return String((mapped.payload as { error?: unknown } | undefined)?.error ?? '');
}

describe('Δ171 跨仓接缝（非流式 402/401/500）：网关 error 码 → Pi SDK → sidecar 事件', () => {
  for (const c of CASES) {
    test(`⭐ ${c.code} 的码必须活过真解析器，出现在客户端读到的那一串里`, async () => {
      const events = await runThroughRealSdk(c.status, {
        error: {
          message: c.message,
          type: 'invalid_request_error',
          param: null,
          code: c.code,
          status: c.status,
        },
      });

      // 防空抽：真的跑出了事件、且终止事件是 error。
      // 写成 `toBeGreaterThan(0)` 只能证明「没崩」，
      // 证明不了「跑的是错误路径」—— 那正是本文件最初会栽的地方。
      //
      // ⚠️ 这里**不能**照抄流式那侧的 `expect(events[0].type).toBe('start')`：
      //   非流式 4xx 在**开流之前**就失败了，解析器压根没机会发 `start`
      //   （第一版就这么写的，4 条用例一起红在 `Expected "start"`）。
      //   ⇒ 只断言「至少一个事件」+「终止事件是 error」——
      //   后者才是「跑的是错误路径」的证据。
      expect(events.length).toBeGreaterThan(0);
      expect(events[events.length - 1].type).toBe('error');

      const payload = throughMapEvent(events);
      expect(payload.length).toBeGreaterThan(0);
      expect(
        payload.includes(c.code),
        `客户端会读到 ${JSON.stringify(payload.slice(0, 120))} —— 里面没有 ${c.code}，`
        + `客户端的 classifyGatewayError 就只能靠中文文案碰运气（${c.at}）`,
      ).toBe(true);
    });
  }

  test('⭐ 反向对照：body 里**没有**码时，客户端那串里就不该凭空出现码', async () => {
    // ⭐⭐ 没有这条，上面那些 `toContain(code)` 可能是**永远绿**的断言 ——
    //   万一 SDK 哪天把「网关发过的所有码」硬编码进去，它们照样通过。
    //   它证明的是「**这个断言有能力红**」。
    const events = await runThroughRealSdk(402, {
      error: {
        message: '算力额度不足',
        type: 'invalid_request_error',
        param: null,
        status: 402,
      },
    });
    const payload = throughMapEvent(events);
    expect(payload.includes('insufficient_balance')).toBe(false);
    // 但中文文案必须在 —— 客户端的中文兜底分支靠它。
    expect(payload).toContain('算力额度不足');
  });

  test('⚠️ 客户端看到的必须是**一串文本**，不是一个 JSON 对象字面量', async () => {
    // Δ149 修掉过「整个 chunk 被塞进 errorMessage」的形态。
    // 客户端 `extractGatewayErrorText` 读的是文本；这里守住那条边界。
    const events = await runThroughRealSdk(402, {
      error: {
        message: '算力额度不足',
        type: 'invalid_request_error',
        param: null,
        code: 'insufficient_balance',
        status: 402,
      },
    });
    const payload = throughMapEvent(events);
    expect(typeof payload).toBe('string');
    expect(payload.trim().startsWith('{')).toBe(false);
    // 状态码必须在前头 —— 客户端 `resolveGatewayFailure` 的 5xx 快捷分支
    // 靠行首匹配（Δ171 修好了它要求空白而不认冒号的问题）。
    expect(payload.startsWith('402:')).toBe(true);
  });
});
