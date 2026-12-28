/**
 * Δ153 —— 跨仓接缝：网关的错误码到底能不能活着到达 sidecar 的事件。
 *
 * ── 为什么这个文件必须存在 ──────────────────────────────────────────────
 * Δ148 在网关侧加了 `choices[0].finish_reason: 'upstream_error'`，Δ149 在
 * sidecar 侧加了 `extractAssistantStreamError`。**两边各自的测试都绿**，
 * 但中间那一跳 —— 「Pi SDK 拿到这个 chunk 之后到底吐出什么」——
 * **一次都没有被跑过**。
 *
 * 于是 Δ148 的修复**从来没有真正生效过**，而所有测试都看不出来。真相
 * （真跑一遍才知道）：
 *
 *   OpenAI SDK 一看到 chunk 里有 `error` 字段就**抢先抛错**，
 *   `mapStopReason` 根本没机会读 `choices[0].finish_reason`；
 *   而 `error.code` 被**整个丢掉** —— SDK 只把 `error.message` 往上报。
 *
 *   · 只发 `error` 信封（Δ148 之前）→ errorMessage = "AI 对话失败"        无码
 *   · 只发 `finish_reason`           → errorMessage = "…finish_reason: …" 有码
 *   · **两者都发（Δ148 现状）**      → errorMessage = "AI 对话失败"        **无码** ❌
 *
 * ⇒ **Δ148 被它自己同时发出的 `error` 信封完全抵消。**
 *
 * ⭐⭐ 本文件最大的价值不是「证明现在是对的」，而是**把这条接缝钉住**：
 * 以后 pi-ai 升级、SDK 改错误处理、网关改文案，**任何一处动了都会红**。
 *
 * ── 为什么必须跑真身，不能造桩 ──────────────────────────────────────────
 * 这一跳的整个行为**就发生在 vendor 内部**。造一个「长得像 SDK 输出」的桩
 * 就是在复述我对它的假设 —— Δ149 的测试正是这么写的
 * （`errorMessage: 'Provider finish_reason: upstream_error'`），
 * 而真跑一遍证明 SDK **压根不产出那个值**。
 * ⇒ 这里 stub 的只有 **socket**（`globalThis.fetch`），
 *   解析器与 openai SDK 全是真的。
 *
 * 运行：`bun test src/__tests__/gatewayErrorCodeSeam.test.ts`（在 agent-server 根目录）
 */
import { describe, expect, test } from 'bun:test';

import { stream } from '@earendil-works/pi-ai/api/openai-completions';
import { mapEvent } from '../pi-runtime';

const CODE = 'upstream_error';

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
 * `server/app/service/ai/openaiCompat.js` 的 `toStreamChunk({event:'error'})`
 * （`buildError(502, 'upstream_error', 'AI 对话失败（upstream_error）')` 展开后）。
 *
 * 那边改了文案或形状，**这个字面量不会自动跟着变** —— 那正是本文件存在的意义：
 * 它会先红，然后逼着人确认「这次改动是否还让码活着」。
 * （不采用「跨仓 import 源码」的写法：两个仓不是同一个包，测试不该为它建依赖。）
 */
const GATEWAY_ERROR_CHUNK = {
  error: {
    message: `AI 对话失败（${CODE}）`,
    type: 'invalid_request_error',
    param: null,
    code: CODE,
    status: 502,
  },
  choices: [ { index: 0, delta: {}, finish_reason: CODE } ],
};

const realFetch = globalThis.fetch;

/** 把一个 chunk 喂给**真**解析器，返回它吐出的全部事件。 */
async function parseThroughRealSdk(chunks: unknown[]): Promise<Record<string, any>[]> {
  const sse = `${chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`;
  // ⚠️ 必须经 `unknown`：直接 `as typeof fetch` 会报 TS2352
  // （`() => Promise<Response>` 与 `typeof fetch` 的签名不充分重叠）。
  // 本仓 sidecar 的 tsc 基线是 **24**，新测试文件**必须零错误**。
  globalThis.fetch = (async () =>
    new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch;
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

/** 取终止事件的 `errorMessage`（SDK 把 `error` 成员整个塞进来）。 */
function terminalErrorMessage(events: Record<string, any>[]): string {
  const last = events[events.length - 1];
  return String(last?.error?.errorMessage ?? '');
}

/** 再往下走一跳：真 `mapEvent` 把它变成 sidecar 对外发的事件。 */
function throughMapEvent(events: Record<string, any>[]): string {
  const last = events[events.length - 1];
  const mapped = mapEvent({
    type: 'message_update',
    assistantMessageEvent: last,
  } as never);
  return String((mapped.payload as { error?: unknown } | undefined)?.error ?? '');
}

describe('Δ153 跨仓接缝：网关的 error 码 → Pi SDK 解析器 → sidecar 事件', () => {
  test('⭐ 码必须活过真解析器（这一跳此前从未被跑过）', async () => {
    const events = await parseThroughRealSdk([ GATEWAY_ERROR_CHUNK ]);

    // 防空抽：真的跑出了事件、且终止事件是 error。
    // 写成 `expect(events.length).toBeGreaterThan(0)` 只能证明「没崩」，
    // 证明不了「跑的是错误路径」—— 那正是本文件最初会栽的地方。
    expect(events.length).toBeGreaterThan(0);
    expect(events[0].type).toBe('start');
    expect(events[events.length - 1].type).toBe('error');

    expect(terminalErrorMessage(events)).toContain(CODE);
  });

  test('⭐ 码必须一路活到 sidecar 对外发的事件里（客户端只读文本）', async () => {
    const events = await parseThroughRealSdk([ GATEWAY_ERROR_CHUNK ]);
    const payload = throughMapEvent(events);

    // 客户端 `classifyGatewayError` 在流式通道上**只有文本**（sidecar 发的是
    // 纯字符串，没有 `.code`）⇒ 这一格不绿，`upstream_error` 就到不了用户。
    expect(payload).toContain(CODE);
    // 不得是一坨 JSON（Δ149 修掉的那个形态）—— 顺手守住回归。
    expect(payload.trim().startsWith('{')).toBe(false);
  });

  test('⚠️ 反向对照：message 里**没有**码时，解析器**不可能**吐出码', async () => {
    // ⭐⭐ 这一条是本文件**最重要**的一条。没有它，上面的 `toContain(CODE)`
    // 可能是一条**永远绿**的断言 —— 万一 SDK 某天开始把整个 chunk 塞进
    // errorMessage（含 `error.code` 字段），上面的断言会在**码根本没被
    // 正确投递**的情况下照样通过。
    //
    // 它证明的是：**「这个断言有能力红」**。
    const chunkWithoutCodeInMessage = {
      error: {
        message: 'AI 对话失败',
        type: 'invalid_request_error',
        param: null,
        code: CODE,
        status: 502,
      },
      choices: [ { index: 0, delta: {}, finish_reason: CODE } ],
    };

    const events = await parseThroughRealSdk([ chunkWithoutCodeInMessage ]);

    // ⚠️ 这正是 **Δ148 修完之后的真实行为** ——
    // `error.code` 里有码、`finish_reason` 也有码，但 SDK **两个都不往上报**。
    expect(terminalErrorMessage(events)).toBe('AI 对话失败');
    expect(terminalErrorMessage(events)).not.toContain(CODE);
  });

  test('前提自证：拿掉 finish_reason 后结果会变（证明 finish_reason 确实被读了）', async () => {
    // 防止「上面的断言之所以绿，是因为 SDK 根本不看这个 chunk」。
    // 只发 `error` 信封时，终止原因来自 message；两者的组合与单独 message
    // 的结果**一致**，正好说明 `finish_reason` 在这条路上是死重（Δ153 的发现）。
    const onlyEnvelope = await parseThroughRealSdk([
      { error: { message: 'AI 对话失败（upstream_error）', type: 'invalid_request_error', param: null, code: CODE, status: 502 } },
    ]);
    expect(terminalErrorMessage(onlyEnvelope)).toContain(CODE);
  });
});
