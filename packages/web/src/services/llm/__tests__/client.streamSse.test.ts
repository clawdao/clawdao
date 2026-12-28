/**
 * plan 065 W3.5 / D8 — `llmClient.streamChat` 的真流式消费。
 *
 * 钉住四件事：
 *   1. **逐增量**：每个 `chat` 帧调一次 `onChunk`，`onFinish` 拿全文；
 *   2. **usage 必须在 finish 之前可见**（G-10：Goal 计费、官方网关落账都靠它）；
 *   3. **拿不到可用的流就退回**非流式（sidecar 没起 / 版本旧 / 非 SSE 响应）——
 *      这是唯一允许「重发」的窗口；
 *   4. ⭐ **出了第一个字节就绝不重发**。服务端已按 D6 结算了已产出的 usage，
 *      重发 = 用户看到两遍内容 + 二次扣费。这条是本文件最要紧的断言。
 *
 * ⚠️ 第 3 条在 Δ151 收窄过一次：它原来写的是「拿不到**流**」。
 * 「不是 SSE」有两种**方向相反**的形态 ——
 *   (a) body 是断的 ⇒ sidecar 还在生成 ⇒ 该 cancel + 重发；
 *   (b) body 是一份**完整答案**（老 sidecar 跑完生成才回包）⇒ 已经有了，
 *       再发一次就是**同一个用户回合扣两次算力**。
 * 旧代码把 (a)(b) 当成一种，见下面 Δ151 那组用例。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ProviderConfig } from '../catalog';

const fetchWithAuthMock = vi.fn();
vi.mock('../../http/gatewayService', () => ({
  fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args),
}));

import { llmClient } from '../client';
import type { StreamChatOptions } from '../types';

const provider: ProviderConfig = {
  id: 'row-id-not-wire-id',
  name: 'MiniMax (CN)',
  category: 'llm',
  baseUrl: 'https://api.minimaxi.com/v1',
  apiKey: 'sk-test',
  models: ['MiniMax-M3'],
  enabled: true,
};

/** 造一个逐帧返回的 SSE 响应。 */
function sseResponse(frames: string[], contentType = 'text/event-stream'): Response {
  const encoder = new TextEncoder();
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? contentType : null) },
    body: new ReadableStream({
      start(controller) {
        for (const f of frames) controller.enqueue(encoder.encode(f));
        controller.close();
      },
    }),
  } as unknown as Response;
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

const frame = (event: string, data: unknown, incremental = true) =>
  `data: ${JSON.stringify({ event, data, incremental })}\n\n`;

/** 收集 onChunk / onFinish / onError 的调用记录。 */
function recorder() {
  const chunks: string[] = [];
  const errors: Error[] = [];
  let finishedWith: string | null = null;
  const opts: StreamChatOptions = {
    provider,
    model: 'MiniMax-M3',
    messages: [{ role: 'user', content: '嗨' }],
    onChunk: (t) => chunks.push(t),
    onFinish: (t) => {
      finishedWith = t;
    },
    onError: (e) => errors.push(e),
  };
  return {
    opts,
    chunks,
    errors,
    get finishedWith() {
      return finishedWith;
    },
  };
}

beforeEach(() => {
  fetchWithAuthMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('plan 065 W3.5 streamChat 真流式', () => {
  it('逐增量调 onChunk，onFinish 拿到全文，并返回 usage（G-10）', async () => {
    fetchWithAuthMock.mockResolvedValue(
      sseResponse([
        frame('chat', '你'),
        frame('chat', '好'),
        frame('chat', '，世界'),
        frame('usage', { promptTokens: 11, completionTokens: 7, totalTokens: 18 }, false),
        frame('finish', '', false),
      ]),
    );
    const r = recorder();

    const result = await llmClient.streamChat(r.opts);

    expect(r.chunks).toEqual(['你', '好', '，世界']);
    expect(r.finishedWith).toBe('你好，世界');
    expect(result.text).toBe('你好，世界');
    expect(result.usage).toEqual({ promptTokens: 11, completionTokens: 7, totalTokens: 18 });
    expect(r.errors).toHaveLength(0);
  });

  it('请求体带 stream:true（不带上 sidecar 会静默走非流式）', async () => {
    fetchWithAuthMock.mockResolvedValue(
      sseResponse([frame('chat', 'a'), frame('finish', '', false)]),
    );
    const r = recorder();

    await llmClient.streamChat(r.opts);

    const body = JSON.parse(String(fetchWithAuthMock.mock.calls[0][1].body));
    expect(body.stream).toBe(true);
  });

  it('容忍 \\r\\n 分隔的帧（代理/网关可能改换行）', async () => {
    fetchWithAuthMock.mockResolvedValue(
      sseResponse([
        `data: ${JSON.stringify({ event: 'chat', data: '甲' })}\r\n\r\n`,
        `data: ${JSON.stringify({ event: 'chat', data: '乙' })}\r\n\r\n`,
        `data: ${JSON.stringify({ event: 'finish', data: '' })}\r\n\r\n`,
      ]),
    );
    const r = recorder();

    const result = await llmClient.streamChat(r.opts);

    expect(r.chunks).toEqual(['甲', '乙']);
    expect(result.text).toBe('甲乙');
  });

  it('sidecar 返回非 SSE 时整段作为单个 chunk', async () => {
    // ⚠️ Δ151：这条原来把**两次响应的文本设成同一句**，于是「复用了第一次」
    // 和「重发了第二次」在断言上长得一模一样 —— 是个假绿。
    // 现在把第二次的文本改掉，并钉住调用次数，让它真的能区分这两条路。
    fetchWithAuthMock
      .mockResolvedValueOnce(jsonResponse({ success: true, text: '整段回答' }))
      .mockResolvedValueOnce(jsonResponse({ success: true, text: '不该出现的第二次' }));
    const r = recorder();

    const result = await llmClient.streamChat(r.opts);

    // 关键：onChunk 只被调一次 —— 这正是「非流式」与「流式」的可观测区别
    expect(r.chunks).toEqual(['整段回答']);
    expect(r.finishedWith).toBe('整段回答');
    expect(result.text).toBe('整段回答');
    expect(fetchWithAuthMock, '第一次响应体里就有完整答案，不该重发').toHaveBeenCalledTimes(1);
  });

  it('⭐ error 帧：调 onError 并抛出，且不重发（防二次扣费）', async () => {
    // ⚠️ 第二次调用必须给一个**合法**的非流式响应：否则「错误地重发」这条
    // 路径会拿到 SSE 响应并在 res.json() 上崩掉，测试虽然红了，
    // 红的却是 mock 假象（`res.json is not a function`），而不是本该被抓住的
    // 行为。给了合法响应后，若代码真的重发，断言会干净地失败。
    fetchWithAuthMock
      .mockResolvedValueOnce(sseResponse([frame('chat', '半句'), frame('error', '上游炸了', false)]))
      .mockResolvedValue(jsonResponse({ success: true, text: '不该出现的重发' }));
    const r = recorder();

    await expect(llmClient.streamChat(r.opts)).rejects.toThrow('上游炸了');

    expect(r.errors).toHaveLength(1);
    expect(r.errors[0].message).toBe('上游炸了');
    expect(fetchWithAuthMock, '出了字节之后绝不重发').toHaveBeenCalledTimes(1);
  });

  it('⭐ 流中途断（没有 finish 帧）：报错 + 不重发', async () => {
    // 同上：给重发一个合法响应，否则变异会红在 mock 假象上而不是断言上。
    fetchWithAuthMock
      .mockResolvedValueOnce(sseResponse([frame('chat', '开了个头'), frame('chat', '就没了')]))
      .mockResolvedValue(jsonResponse({ success: true, text: '不该出现的重发' }));
    const r = recorder();

    await expect(llmClient.streamChat(r.opts)).rejects.toThrow(/结束帧/);

    expect(r.errors).toHaveLength(1);
    expect(fetchWithAuthMock, '中途断流绝不重发 —— 服务端已按 D6 结算过').toHaveBeenCalledTimes(1);
  });

  it('拿不到连接时退回非流式（sidecar 没启动）', async () => {
    fetchWithAuthMock
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValueOnce(jsonResponse({ success: true, text: '离线也能用' }));
    const r = recorder();

    const result = await llmClient.streamChat(r.opts);

    expect(result.text).toBe('离线也能用');
    expect(r.chunks).toEqual(['离线也能用']);
  });
});

/**
 * ⭐ **跨层锚点**：下面这段字节**逐字**取自 sidecar `createSseResponse` 的真实产出
 * （sidecar 侧同名锚点见 `agent-server/src/__tests__/llmSse.test.ts` 的
 * `ANCHOR_SSE_BYTES`，那边也钉了同一份字面量）。
 *
 * 准确说清它保证什么（别把它当集成测试）：
 *   · **本文件**钉住「消费端能正确处理这串字节」⇒ 渲染端解析逻辑漂移会红；
 *   · **对端那份**钉住「生产端逐字节产出这串字节」⇒ sidecar 帧格式漂移会在对端红；
 *   · 两处用**同一个字面量**，所以要改帧格式时**必须同时改两个文件**，
 *     改漏一边就会看到对侧变红 —— 这才是它的实际作用。
 *
 * ⚠️ 它**不**保证「生产端一改消费端自动红」：那需要真的起服务跑一遍。
 * 跨仓字节级自动对账本轮做不到（外部依赖，见 plan 065 Δ110.8）。
 */
const SIDECAR_SSE_BYTES =
  'data: {"event":"chat","data":"你","incremental":true}\n\n' +
  'data: {"event":"chat","data":"好","incremental":true}\n\n' +
  'data: {"event":"usage","data":{"promptTokens":1,"completionTokens":2,"totalTokens":3},"incremental":false}\n\n' +
  'data: {"event":"finish","data":"","incremental":false}\n\n';

describe('⭐ 跨层锚点：消费 sidecar 产出的原始字节', () => {
  it('逐字节喂入 sidecar 的真实产出，解析结果完全正确', async () => {
    const encoder = new TextEncoder();
    fetchWithAuthMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'text/event-stream' },
      body: new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode(SIDECAR_SSE_BYTES));
          c.close();
        },
      }),
    } as unknown as Response);
    const r = recorder();

    const result = await llmClient.streamChat(r.opts);

    expect(r.chunks).toEqual(['你', '好']);
    expect(result.text).toBe('你好');
    expect(result.usage).toEqual({ promptTokens: 1, completionTokens: 2, totalTokens: 3 });
    expect(r.finishedWith).toBe('你好');
    expect(r.errors).toHaveLength(0);
  });

  it('锚点里不得出现渲染端不认识的 event（否则会被静默忽略）', () => {
    const known = new Set(['chat', 'usage', 'finish', 'error']);
    for (const line of SIDECAR_SSE_BYTES.split('\n\n').filter(Boolean)) {
      const ev = JSON.parse(line.slice(5).trim()).event;
      expect(known.has(ev), `sidecar 产出了渲染端不处理的 event: ${ev}`).toBe(true);
    }
  });
});

/**
 * plan 065 W3.5 — **中止语义**。
 *
 * 接上真流式后，「停止」必须**真的断连**。断不掉的代价是具体的：
 * 用户点了停止、界面不动了，但**上游还在生成、token 还在烧**。
 *
 * 钉住三件事：
 *   1. `signal` 真的传到了 fetch（断连 ⇒ sidecar 中止上游）；
 *   2. ⭐ 取消时**绝不退回非流式** —— 那等于取消后又跑一遍，白烧一次；
 *   3. 取消**不算错误**：不调 `onError`（由调用方决定「停止」是不是用户点的）。
 */
describe('plan 065 W3.5 streamChat 中止', () => {
  const abortError = () => {
    const e = new Error('This operation was aborted');
    e.name = 'AbortError';
    return e;
  };

  it('把 signal 传给 fetch（不传 = 断不连）', async () => {
    const ac = new AbortController();
    const encoder = new TextEncoder();
    fetchWithAuthMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'text/event-stream' },
      body: new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode('data: {"event":"finish","data":""}\n\n'));
          c.close();
        },
      }),
    } as unknown as Response);
    const r = recorder();

    await llmClient.streamChat({ ...r.opts, signal: ac.signal });

    expect(fetchWithAuthMock.mock.calls[0][1].signal).toBe(ac.signal);
  });

  it('⭐ 取消时抛 AbortError，且**不再发第二次请求**', async () => {
    const ac = new AbortController();
    fetchWithAuthMock.mockRejectedValueOnce(abortError());
    // 第二次调用若发生（退回非流式），这里就会返回它 ⇒ 断言必须失败
    fetchWithAuthMock.mockResolvedValue(
      jsonResponse({ success: true, text: '不该出现的重跑' }),
    );
    const r = recorder();

    await expect(
      llmClient.streamChat({ ...r.opts, signal: ac.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(fetchWithAuthMock, '取消后绝不能退回非流式重跑（= 白烧一次 token）')
      .toHaveBeenCalledTimes(1);
  });

  it('取消不调 onError（那是「故障」的信号，不是「用户按了停止」）', async () => {
    const ac = new AbortController();
    fetchWithAuthMock.mockRejectedValueOnce(abortError());
    const r = recorder();

    await expect(
      llmClient.streamChat({ ...r.opts, signal: ac.signal }),
    ).rejects.toBeDefined();

    expect(r.errors).toHaveLength(0);
  });

  it('读流途中被取消：同样不重跑、不调 onError', async () => {
    // 一个一读就炸的流，模拟「连上了、读到一半被取消」。
    // ⚠️ 必须用 Once：连续两次 `mockResolvedValue` 是**后者覆盖前者**，
    //    那样第一次就拿到了 JSON 响应、压根走不到「读流途中」这条分支
    //    —— 这个坑我第一版就踩了，症状是「promise resolved instead of rejecting」。
    fetchWithAuthMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: { get: () => 'text/event-stream' },
        body: new ReadableStream({
          start(c) {
            c.error(abortError());
          },
        }),
      } as unknown as Response)
      .mockResolvedValue(jsonResponse({ success: true, text: '不该出现的重跑' }));
    const r = recorder();

    await expect(llmClient.streamChat(r.opts)).rejects.toMatchObject({ name: 'AbortError' });

    expect(fetchWithAuthMock, '中途取消同样不重跑').toHaveBeenCalledTimes(1);
    expect(r.errors).toHaveLength(0);
  });

  it('非取消类错误仍走原有语义：退回非流式', async () => {
    fetchWithAuthMock
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValueOnce(jsonResponse({ success: true, text: '兜底成功' }));
    const r = recorder();

    const result = await llmClient.streamChat(r.opts);

    expect(result.text).toBe('兜底成功');
    expect(fetchWithAuthMock).toHaveBeenCalledTimes(2);
  });
});

/**
 * ── ⭐ 首字节前「退回」的那一次，必须先把第一个请求中止掉 ────────────
 *
 * 本文件头部第 3 条写着「拿不到流就退回非流式……这是唯一允许『重发』的窗口」。
 * 那个判断本身没错，**漏掉的是：重发之前，第一次那个请求还活着。**
 *
 * ⚠️ 最要命的是「sidecar 版本旧」这一支：**旧 sidecar 会把 `stream: true`
 * 当空气（那是 `stream` 变量被解构出来打日志然后从不使用的那个年代），
 * 照常跑一次完整的 `chat()` 生成**，最后回一个 `application/json`。
 * 客户端看到「不是 SSE」→ 判定老版本 → 退回非流式 → **再发一次**。
 * ⇒ **两次并发生成、两次落账，而用户只发了一条消息。**
 *
 * 与 Δ115 同一族：Δ115 是「闸门只关了一道」，这次是「门都没关就去开下一扇」。
 */
describe('plan 065 W3.5 退回前必须中止第一次请求', () => {
  /**
   * 造一个「旧 sidecar」的响应：ok + application/json，**且带一个可观测的 body**。
   *
   * ⚠️ Δ151：`json` 的行为**可注入**。旧代码假定「非 SSE ⇒ 还没生成完」，
   * 于是无条件 cancel + 重发。而真实的老 sidecar 恰恰是**跑完了才回包**的
   * —— 它的 `json()` 解析得开、里面是一份完整答案。两种形态必须分开造，
   * 否则测试根本区分不了「该复用」和「该重发」。
   */
  function oldSidecarResponse(
    cancel: () => void,
    json: () => Promise<unknown> = async () => ({ success: true, text: '旧路径自己生成的' }),
  ) {
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      body: { cancel: async () => cancel() },
      json,
    } as unknown as Response;
  }

  it('⭐ Δ151 内容类型不是 SSE、但响应体里**已经是完整答案**：直接用，绝不重发', async () => {
    let cancelled = false;
    // ⚠️ 必须给**第二次**调用配一个合法响应。代码一旦真的重发，第二次
    // 拿到的就是未配置的 mock（undefined），测试会红在
    // `Cannot read properties of undefined (reading 'ok')` ——
    // 那是**夹具**坏掉，不是本该抓住的行为。配了之后，重发会干净地
    // 失败在本用例自己的断言上（同 :160 那条的写法）。
    fetchWithAuthMock
      .mockResolvedValueOnce(oldSidecarResponse(() => { cancelled = true; }))
      .mockResolvedValueOnce(jsonResponse({ success: true, text: '不该出现的第二次' }));

    const r = recorder();
    const result = await llmClient.streamChat(r.opts);

    // 这一条**替换**掉了原来那条 `toHaveBeenCalledTimes(2)`。
    // 原断言写的是「本来就该重发一次」，把缺陷当成了契约：
    // 旧 sidecar 跑完一次生成后回的就是完整 JSON，客户端却把它扔掉再发一次
    // ⇒ 两次生成、**两次落账**，用户只发了一条消息。
    // 现在反过来了：手里有答案就直接用。
    expect(fetchWithAuthMock, '已经有完整答案了还重发 = 同一个回合扣两次算力').toHaveBeenCalledTimes(1);
    expect(result.text).toBe('旧路径自己生成的');
    expect(r.chunks).toEqual(['旧路径自己生成的']);
    expect(r.finishedWith).toBe('旧路径自己生成的');
    expect(cancelled, 'body 已经被读走了，cancel 是空操作 —— 这里不该依赖它').toBe(false);
  });

  it('Δ151 复用已有答案时 usage 照样透传（不能只给 text）', async () => {
    const usage = { promptTokens: 11, completionTokens: 7, totalTokens: 18 };
    fetchWithAuthMock
      .mockResolvedValueOnce(
        oldSidecarResponse(() => {}, async () => ({ success: true, text: '甲', usage })),
      )
      // 同上：给重发配一个合法响应，否则变异红在夹具上而不是断言上。
      .mockResolvedValueOnce(jsonResponse({ success: true, text: '乙', usage: { promptTokens: 99, completionTokens: 99, totalTokens: 198 } }));

    const r = recorder();
    const result = await llmClient.streamChat(r.opts);

    // G-10：Goal 计费与「我的权益」都靠这个 usage。复用路径上丢了它，
    // 就等于「同一个回合在本地显示有消耗、账本里查不到」。
    expect(result.usage).toEqual(usage);
  });

  it('⚠️ Δ151 body **解析不出来**（sidecar 还在生成）才退回：cancel + 重发', async () => {
    let cancelled = false;
    fetchWithAuthMock
      .mockResolvedValueOnce(
        oldSidecarResponse(() => { cancelled = true; }, async () => { throw new SyntaxError('Unexpected end of JSON input'); }),
      )
      .mockResolvedValueOnce(jsonResponse({ success: true, text: '第二次的结果' }));

    const r = recorder();
    const result = await llmClient.streamChat(r.opts);

    // 真正的「还没生成完」长这样：响应体是断的。Δ116 的 cancel 在**这里**
    // 才成立，而且是唯一成立的地方。
    expect(fetchWithAuthMock, '没有答案可用时退回重发才对').toHaveBeenCalledTimes(2);
    expect(cancelled, '第一次那个请求还活着，必须中止').toBe(true);
    expect(result.text).toBe('第二次的结果');
  });

  it('⚠️ Δ151 body 是完整 JSON 但 `success:false` ⇒ 没有答案，退回重发', async () => {
    let cancelled = false;
    fetchWithAuthMock
      .mockResolvedValueOnce(
        oldSidecarResponse(() => { cancelled = true; }, async () => ({ success: false, error: '炸了' })),
      )
      .mockResolvedValueOnce(jsonResponse({ success: true, text: '兜底成功' }));

    const r = recorder();
    const result = await llmClient.streamChat(r.opts);

    // 「解析得开」不等于「有答案」。这一条钉住判据是 `success` 而非
    // 「能不能 parse」—— 只判前者会把失败响应也当成答案直接用。
    expect(fetchWithAuthMock).toHaveBeenCalledTimes(2);
    expect(cancelled).toBe(true);
    expect(result.text).toBe('兜底成功');
  });

  it('sidecar 显式报错（!res.ok）也要 cancel，不留悬空连接', async () => {
    let cancelled = false;
    const bad = {
      ok: false,
      status: 500,
      headers: { get: () => 'application/json' },
      // ⚠️ 这里必须把置位函数**传进去**。写成 `async () => cancel()`
      //    的话 `cancel` 指的就是这个箭头自己 —— 自递归，`cancelled` 永远不变，
      //    测试会红在一个**看着像断言失败**、实则是夹具坏掉的地方。
      body: { cancel: async () => { cancelled = true; } },
      json: async () => ({ error: '炸了' }),
    } as unknown as Response;
    fetchWithAuthMock
      .mockResolvedValueOnce(bad)
      .mockResolvedValueOnce(jsonResponse({ success: true, text: '兜底成功' }));

    const r = recorder();
    await llmClient.streamChat(r.opts);

    expect(cancelled, '错误响应体被丢在地上没人管').toBe(true);
  });

  it('已知的正常流式路径不该被 cancel（别把好路径误伤）', async () => {
    fetchWithAuthMock.mockResolvedValue(sseResponse([frame('chat', '你好'), frame('finish', '')]));

    const r = recorder();
    const result = await llmClient.streamChat(r.opts);

    expect(result.text).toBe('你好');
    expect(r.errors).toHaveLength(0);
  });
});
