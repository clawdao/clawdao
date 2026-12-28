/**
 * plan 065 W3.5 / D8 — `llm-sse.ts` 的帧协议。
 *
 * 这个文件能存在的前提是：**协议编解码被抽成了纯模块**。
 * 在抽出来之前，这段逻辑住在 `launcher.ts` 里，而那个文件「导入即启动服务」，
 * 于是帧格式**一次都没被测过**（见 `idempotencyHeaderSeam.test.ts` 顶部
 * 关于「为什么故意不给 launcher 加 import.meta.main 守卫」的说明）。
 *
 * 这里钉的是**跨两端的那份约定**：
 *   · 每个增量一帧，且顺序不乱；
 *   · `usage` 必须在 `finish` 之前（渲染层要拿它计费，G-10）；
 *   · 失败走 `error` 帧而不是静默断流（消费方要能区分「正常结束」）；
 *   · abort 之后不再产出（用户点了停止，token 不该继续烧）。
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { findRouteSource } from './helpers/find-route-source';
import {
  chatSseFrames,
  createSseResponse,
  encodeSseFrame,
  isStreamRequest,
  parseSseFrame,
  type StreamChatLike,
} from '../llm-sse';

/** 造一个只带 `req.raw.signal` 的假 Hono 上下文 —— 本模块不 import Hono。 */
const fakeCtx = () => ({ req: { raw: { signal: new AbortController().signal } } });

async function readAll(res: Response): Promise<string> {
  return await new Response(res.body).text();
}

/** 把一串帧文本还原成事件序列。 */
function events(frames: string[]): Array<{ event: string; data: unknown; incremental: boolean }> {
  return frames
    .flatMap((f) => f.split('\n\n'))
    .filter((l) => l.length > 0)
    .map((line) => {
      const p = parseSseFrame(line);
      if (!p) throw new Error(`帧解析失败: ${line}`);
      return p;
    });
}

async function collect(gen: AsyncGenerator<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const f of gen) out.push(f);
  return out;
}

describe('llm-sse 帧协议', () => {
  test('每个增量一帧，顺序不乱，末尾是 finish', async () => {
    const run: StreamChatLike = async (_opts, onChunk) => {
      onChunk('你');
      onChunk('好');
      onChunk('，世界');
      return { success: true, text: '你好，世界' };
    };

    const evs = events(await collect(chatSseFrames({ model: 'm' }, run)));

    expect(evs.map((e) => e.event)).toEqual(['chat', 'chat', 'chat', 'finish']);
    expect(evs.slice(0, 3).map((e) => e.data)).toEqual(['你', '好', '，世界']);
    expect(evs.every((e) => typeof e.incremental === 'boolean')).toBe(true);
  });

  test('⭐ usage 帧在 finish 之前（渲染层要拿它计费）', async () => {
    const usage = { promptTokens: 11, completionTokens: 7, totalTokens: 18 };
    const run: StreamChatLike = async (_opts, onChunk) => {
      onChunk('答');
      return { success: true, text: '答', usage };
    };

    const evs = events(await collect(chatSseFrames({ model: 'm' }, run)));
    const order = evs.map((e) => e.event);

    expect(order).toEqual(['chat', 'usage', 'finish']);
    expect(order.indexOf('usage')).toBeLessThan(order.indexOf('finish'));
    expect(evs.find((e) => e.event === 'usage')!.data).toEqual(usage);
  });

  test('失败走 error 帧，不是静默断流', async () => {
    const run: StreamChatLike = async () => ({ success: false, error: '上游炸了' });

    const evs = events(await collect(chatSseFrames({ model: 'm' }, run)));

    expect(evs.map((e) => e.event)).toEqual(['error']);
    expect(evs[0].data).toBe('上游炸了');
  });

  test('抛异常时向上传播（由调用方决定怎么落帧）', async () => {
    const run: StreamChatLike = async () => {
      throw new Error('provider 崩了');
    };

    await expect(collect(chatSseFrames({ model: 'm' }, run))).rejects.toThrow('provider 崩了');
  });

  test('abort 之后不再产出增量（停止按钮）', async () => {
    const ac = new AbortController();
    const run: StreamChatLike = async (_opts, onChunk) => {
      onChunk('第一句');
      ac.abort();
      onChunk('不该被送到');
      return { success: true, text: '第一句' };
    };

    const evs = events(await collect(chatSseFrames({ model: 'm' }, run, ac.signal)));

    expect(evs.map((e) => e.data)).not.toContain('不该被送到');
    expect(evs[0].event).toBe('chat');
  });

  test('空增量不入帧（避免产生一堆空 delta 打乱渲染）', async () => {
    const run: StreamChatLike = async (_opts, onChunk) => {
      onChunk('');
      onChunk('有内容');
      return { success: true, text: '有内容' };
    };

    const evs = events(await collect(chatSseFrames({ model: 'm' }, run)));

    expect(evs.map((e) => e.event)).toEqual(['chat', 'finish']);
  });

  test('encodeSseFrame / parseSseFrame 互为逆运算', () => {
    const payload = { event: 'usage' as const, data: { a: 1 }, incremental: false };
    const text = encodeSseFrame(payload);
    expect(text.endsWith('\n\n')).toBe(true);
    expect(parseSseFrame(text.trim())).toEqual(payload);
  });

  test('非 JSON 帧被跳过而不是炸掉整条流', () => {
    expect(parseSseFrame('data: 不是json')).toBeNull();
    expect(parseSseFrame(': 注释行')).toBeNull();
  });
});

/**
 * ── createSseResponse：launcher 那一跳的行为 ──────────────────────────
 * 上面测的是「帧长什么样」，这里测的是「launcher 真的能把帧变成一个
 * text/event-stream 响应」。这一跳此前**完全没有覆盖**：
 * 逻辑住在 `launcher.ts`，而那个文件导入即启动服务。
 */
describe('createSseResponse 接线', () => {

  test('返回的是 SSE 响应，且头齐全', async () => {
    const run: StreamChatLike = async (_o, onChunk) => {
      onChunk('hi');
      return { success: true, text: 'hi' };
    };

    const res = createSseResponse(fakeCtx(), { model: 'm' }, run);

    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    // 少了这条，反向代理会把增量攒成一大坨，逐字就没了
    expect(res.headers.get('x-accel-buffering')).toBe('no');
  });

  test('把增量、usage、finish 依次写进响应体', async () => {
    const usage = { promptTokens: 1, completionTokens: 2, totalTokens: 3 };
    const run: StreamChatLike = async (_o, onChunk) => {
      onChunk('A');
      onChunk('B');
      return { success: true, text: 'AB', usage };
    };

    const body = await readAll(createSseResponse(fakeCtx(), { model: 'm' }, run));
    const evs = events(body.split('\n\n').filter(Boolean));

    expect(evs.map((e) => e.event)).toEqual(['chat', 'chat', 'usage', 'finish']);
    expect(evs.find((e) => e.event === 'usage')!.data).toEqual(usage);
  });

  test('流式调用抛异常：响应体里是 error 帧（消费方才分得出失败）', async () => {
    const run: StreamChatLike = async () => {
      throw new Error('provider 崩了');
    };

    const body = await readAll(createSseResponse(fakeCtx(), { model: 'm' }, run));
    const evs = events(body.split('\n\n').filter(Boolean));

    expect(evs.map((e) => e.event)).toEqual(['error']);
    expect(evs[0].data).toBe('provider 崩了');
  });

  test('业务字段原样透传给流式调用（provider/model/幂等键都不能被吃掉）', async () => {
    // `!` 确定赋值断言：值是在回调里赋的，TS 的控制流看不到，
    // 不加的话会把它收窄成「此刻必为 null」。
    let seen!: Record<string, unknown>;
    const run: StreamChatLike = async (o) => {
      seen = o;
      return { success: true, text: '' };
    };
    const opts = { provider: 'kimi-coding', model: 'k2', idempotencyKey: 'call-1' };

    await readAll(createSseResponse(fakeCtx(), opts, run));

    // ⚠️ 这里**不是** `toEqual(opts)`：SSE 层会额外注入 `signal`
    // （见下面 ⭐⭐ 那条）。所以断言收成「业务字段一个不少」。
    // 写成 `toEqual` 的话，这条会在**正确**实现上红 —— 那是测试写错。
    expect(seen).toMatchObject(opts);
  });

  test('客户端断连 ⇒ abort 之后的增量不再写进响应体', async () => {
    const ac = new AbortController();
    const run: StreamChatLike = async (_o, onChunk) => {
      onChunk('第一段');
      ac.abort();               // 模拟用户点停止
      onChunk('不该被送到');
      return { success: true, text: 'x' };
    };

    const body = await readAll(
      createSseResponse({ req: { raw: { signal: ac.signal } } }, { model: 'm' }, run),
    );

    expect(body).toContain('第一段');
    expect(body).not.toContain('不该被送到');
  });

  /**
   * ⚠️ 上一条曾经叫「中止信号传到上游」，**但它一条也没验这件事** ——
   * 它只验了 sidecar 自己不再往响应体里塞增量（本地重发闸门）。
   *
   * 而「上游那次 fetch 会不会停」是**另一件事**，也才是花钱的那件事：
   * 断连后如果上游还在生成，token 照烧，用户只是看不到结果。
   * 名字比实现强就是在埋雷（Δ102 那次注释造假是同一类），所以下面这条
   * 直接盯住真正要保证的东西。
   */
  test('⭐⭐ 客户端断连 ⇒ 传给上游的 opts.signal 必须真的会中止（否则 token 继续烧）', async () => {
    const ac = new AbortController();
    let upstreamSignal: AbortSignal | undefined;
    let upstreamObservedAbort = false;

    const run: StreamChatLike = async (o) => {
      upstreamSignal = o.signal as AbortSignal | undefined;
      // 模拟真实 provider fetch：一直生成，直到自己被中止才停。
      // 上界 200 次纯粹是防挂死 —— 修好之后第一次循环就退出。
      for (let i = 0; i < 200 && !upstreamSignal?.aborted; i += 1) {
        await new Promise((r) => setTimeout(r, 1));
      }
      upstreamObservedAbort = upstreamSignal?.aborted === true;
      return { success: false, error: 'aborted' };
    };

    const drained = readAll(
      createSseResponse({ req: { raw: { signal: ac.signal } } }, { model: 'm' }, run),
    );
    await new Promise((r) => setTimeout(r, 5));
    ac.abort();                                  // 用户点了停止
    await drained;

    expect(upstreamSignal, '上游那次调用压根没拿到 signal ⇒ 断连后它会一直烧 token').toBeDefined();
    expect(upstreamSignal?.aborted, '拿到了 signal 却没中止 ⇒ 同上').toBe(true);
    expect(upstreamObservedAbort).toBe(true);
  });

  test('abort 之后连 usage/finish 终态帧也不吐（本文件头写的是「停止产出」）', async () => {
    const ac = new AbortController();
    const run: StreamChatLike = async (_o, onChunk) => {
      ac.abort();
      return { success: true, text: 'x', usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 } };
    };

    const body = await readAll(
      createSseResponse({ req: { raw: { signal: ac.signal } } }, { model: 'm' }, run),
    );

    // 客户端已经走了，再往队列里塞终态帧没有消费方。
    // 注意这只影响**本地吐帧**；账单由网关侧结算，与这里无关。
    expect(body).not.toContain('usage');
    expect(body).not.toContain('finish');
  });
});

/**
 * ── ⭐ 跨层锚点：sidecar 产出 / 渲染端消费 用的**同一份字节** ────────────
 *
 * 分层测试的老问题（`idempotencyHeaderSeam.test.ts` 顶部写得很清楚）：
 * 每一层都测了「我收到的参数」，没人测「参数真的变成了对端读的那个形状」。
 *
 * 准确说清保证范围（别把它当集成测试）：
 *   · **这一条**钉住「生产端逐字节产出这份字面量」⇒ 本仓帧格式漂移会红；
 *   · 渲染端那份（`client.streamSse.test.ts` 的 `SIDECAR_SSE_BYTES`）
 *     钉住「消费端能处理这份字面量」⇒ 解析逻辑漂移会在那边红；
 *   · 两处是**同一个字面量** ⇒ 要改帧格式**必须同时改两个文件**，
 *     改漏一边就会看到对侧变红。**这才是它的实际作用。**
 *
 * ⚠️ 它**不**保证「生产端一改消费端自动红」——那需要真的起服务跑一遍。
 */
export const ANCHOR_SSE_BYTES =
  'data: {"event":"chat","data":"你","incremental":true}\n\n' +
  'data: {"event":"chat","data":"好","incremental":true}\n\n' +
  'data: {"event":"usage","data":{"promptTokens":1,"completionTokens":2,"totalTokens":3},"incremental":false}\n\n' +
  'data: {"event":"finish","data":"","incremental":false}\n\n';

describe('⭐ 跨层锚点：产出字节', () => {
  test('createSseResponse 逐字节产出锚点字面量', async () => {
    const run: StreamChatLike = async (_o, onChunk) => {
      onChunk('你');
      onChunk('好');
      return {
        success: true,
        text: '你好',
        usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
      };
    };

    const body = await readAll(createSseResponse(fakeCtx(), { model: 'm' }, run));

    expect(body).toBe(ANCHOR_SSE_BYTES);
  });
});

/**
 * ── 判据本身：哪些请求该走流式 ────────────────────────────────────
 * 抽成纯函数就是为了这段能真测（`launcher.ts` 导不进来）。
 */
describe('isStreamRequest 判据', () => {
  test('只有严格 true 才走流式', () => {
    expect(isStreamRequest({ stream: true })).toBe(true);
  });

  test('false / 不传 / 空 body 都走非流式', () => {
    expect(isStreamRequest({ stream: false })).toBe(false);
    expect(isStreamRequest({})).toBe(false);
    expect(isStreamRequest({ stream: undefined })).toBe(false);
    expect(isStreamRequest(null)).toBe(false);
    expect(isStreamRequest(undefined)).toBe(false);
  });

  test('⭐ JSON 里手滑写成字符串的 "true" 不走流式', () => {
    // 宽松的真值判断会让它意外走流式；而真值判断在这里看着完全合理，
    // 是那种「review 时看不出问题、出事时极难查」的写法。
    expect(isStreamRequest({ stream: 'true' })).toBe(false);
    expect(isStreamRequest({ stream: 1 })).toBe(false);
  });
});

/**
 * ── ⚠️ 静态守卫：路由必须真的调那个判据 ────────────────────────────
 *
 * ── 能力边界（Δ105 的教训：先说清这条**不能**做什么）──────────────
 * 这是**静态文本守卫**，不是行为测试：它读 `launcher.ts` 源码，不启动服务。
 *   · 能抓：整条流式分支被删掉 / 判据被换回真值判断 / 改调别的函数
 *   · 抓不到：运行时真的返回了 SSE（那由上面 `createSseResponse` 的行为测试负责）
 * 单独任何一条都不够 —— 上面那些测「函数对不对」，这条测「路由有没有调它」。
 *
 * 为什么非要它：删掉路由里那行 `if`，**上面 17 条 + 渲染端 9 条全绿**，
 * 而用户只是悄悄退回非流式，**零错误信号**。
 * 本仓有前科 —— `pi-chat.streamChat` 当了几个月死代码就是这么来的。
 */
describe('Δ112 静态守卫：/api/llm/chat 的流式分支仍在', () => {
  // ⭐⭐ 按**契约**找实现（不认文件位置）
  const SRC = findRouteSource("app.post('/api/llm/chat'").src;

  /** 只取 /api/llm/chat 这一个路由，别让文件里别处的同名标识符干扰判断。 */
  function chatRoute(): string {
    const start = SRC.indexOf("app.post('/api/llm/chat'");
    expect(start, '没找到 /api/llm/chat 路由 —— 路由被改名或移动了，先确认再改这条测试')
      .toBeGreaterThan(-1);
    const next = SRC.indexOf('app.get(', start);
    return SRC.slice(start, next > -1 ? next : SRC.length);
  }

  test('路由仍然读 body.stream（不是从别处拿）', () => {
    expect(chatRoute()).toMatch(/isStreamRequest\s*\(\s*body\s*\)/);
  });

  test('⭐ 流式分支仍然把 createSseResponse 接进返回值', () => {
    // 破坏点：把整个 if 分支删掉 → 本条会红，而**其余所有测试照样全绿**。
    const route = chatRoute();
    expect(route, '流式分支被删了？渲染层会静默退回非流式且无任何报错')
      .toMatch(/return\s+createSseResponse\s*\(/);
  });

  test('接口仍声明 stream 字段（渲染层就是按这个名字发 body 的）', () => {
    expect(SRC).toMatch(/stream\?\s*:\s*boolean;/);
  });
});
