/**
 * plan 065 W3.5 / D8 — LLM 流式的**协议层**。
 *
 * 为什么要单独成文件：`launcher.ts` 的 Hono `app` 没有导出，且文件末尾
 * `main()` 是模块加载时无条件执行的 —— **导入即启动服务**。
 * （`idempotencyHeaderSeam.test.ts` 顶部记录了上一轮「故意不做」的理由：
 * 给它加 `import.meta.main` 守卫，判错后果是整个 sidecar 起不来。）
 *
 * 所以「帧长什么样」这件事从前拿不到任何行为测试。把协议编解码抽到这里，
 * launcher 只负责把它接到 `ReadableStream` 上 ——
 * 这样帧格式就能被真正测到，而 sidecar 的启动路径一点没动。
 *
 * 帧格式**与 ddn-hub 服务端 `aihubService.sendStandardChatStream` 刻意一致**
 * （`{event, data, incremental}`）：两端说同一种方言，将来若 sidecar 要直连
 * 官方网关的 SSE，解析器可以原样复用，不会出现两套帧格式。
 */

/** 与 ddn-hub `sendStandardChatStream` 的事件集一一对应。 */
export type SseEvent = 'chat' | 'usage' | 'finish' | 'error';

export interface SsePayload {
  event: SseEvent;
  data: unknown;
  incremental: boolean;
}

/** 单帧编码。SSE 以空行分帧。 */
export function encodeSseFrame(payload: SsePayload): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

/** 流式调用的最小结果形状（不依赖 pi-ai 的类型，便于在测试里造假实现）。 */
export interface StreamChatOutcome {
  success: boolean;
  text?: string;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  error?: string;
}

/**
 * 注入的流式调用。生产传 `pi-runtime.streamChat`，测试传假实现 ——
 * 这是本文件能脱离 sidecar 被测试的唯一原因。
 */
export type StreamChatLike<T = Record<string, unknown>> = (
  opts: T,
  onChunk: (delta: string) => void,
) => Promise<StreamChatOutcome>;

/**
 * 跑一次流式对话，逐帧吐出 SSE 文本。
 *
 * 三条必须成对的约定（改任何一条都要同步改对端）：
 *   1. `usage` 在 `finish` **之前**发 —— 渲染层要拿它计费（G-10）。
 *   2. 失败也走 `error` 帧，而不是静默断流 —— 否则消费方分不清
 *      「正常结束」与「中途挂了」。
 *   3. `signal` 触发后**停止产出** —— 用户点了停止，token 不该继续烧。
 *
 * 用队列 + async generator，而不是在 `onChunk` 里直接 yield：
 * `onChunk` 是同步回调，没法从同步代码里 yield。生产侧与消费侧解耦，
 * 消费侧（ReadableStream）也就不会被一个慢消费者卡住。
 */
export async function* chatSseFrames<T = Record<string, unknown>>(
  opts: T,
  runStreamChat: StreamChatLike<T>,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const queue: string[] = [];
  let wake: (() => void) | null = null;
  // 通过取数函数读回来：直接写 `wake?.()` 会被 TS 的闭包控制流收窄成
  // 「w 此刻必为 null」而报 "This expression is not callable" ——
  // 它看不到外层循环稍后才赋的值。
  const takeWake = (): (() => void) | null => wake;
  let finished = false;
  let failure: Error | null = null;

  const push = (frame: string) => {
    // plan 065 Δ115 — 文件头承诺的是「signal 触发后**停止产出**」，而原实现
    // 只在 `onChunk` 那一道闸拦了一下，usage/finish 这两个**终态帧**照样入队。
    // 客户端已经走了，队列里再堆它们没有消费方。
    // （这只影响本地吐帧；账单由网关侧结算，与这里无关。）
    if (signal?.aborted) return;
    queue.push(frame);
    const w = takeWake();
    wake = null;
    w?.();
  };

  // 不 await：让消费侧先进入下面的循环，再由队列把帧递过去。
  void (async () => {
    try {
      const result = await runStreamChat(opts, (delta) => {
        if (signal?.aborted) return;
        if (delta) {
          push(encodeSseFrame({ event: 'chat', data: delta, incremental: true }));
        }
      });

      if (result.usage) {
        push(encodeSseFrame({ event: 'usage', data: result.usage, incremental: false }));
      }
      push(
        encodeSseFrame(
          result.success
            ? { event: 'finish', data: '', incremental: false }
            : { event: 'error', data: result.error ?? '未知错误', incremental: false },
        ),
      );
    } catch (err) {
      failure = err instanceof Error ? err : new Error(String(err));
    } finally {
      finished = true;
      const w = takeWake();
      wake = null;
      w?.();
    }
  })();

  for (;;) {
    while (queue.length > 0) yield queue.shift()!;
    if (finished) break;
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  }

  if (failure) throw failure;
}

/** 解析一行 `data: ...` 帧；非 JSON 一律返回 null（宁可跳过也不炸掉整条流）。 */
export function parseSseFrame(line: string): SsePayload | null {
  if (!line.startsWith('data:')) return null;
  try {
    return JSON.parse(line.slice(5).trim()) as SsePayload;
  } catch {
    return null;
  }
}

/**
 * 该请求要不要走流式。
 *
 * 刻意用 `=== true` 而不是真值判断：`stream` 是可选布尔，
 * 显式写 `false` 与「不传」都必须走非流式；而 `"false"` 字符串
 * （JSON 里手滑把布尔写成字符串）**不该**意外走流式。
 *
 * 单独抽成函数是为了可测：路由里那行 `if (...)` 住在无法安全 import 的
 * `launcher.ts` 里（导入即启动服务），把判据本身变成纯函数，
 * 至少「判据算错了」这一类缺陷能被真测到。
 */
export function isStreamRequest(body: { stream?: unknown } | null | undefined): boolean {
  return body?.stream === true;
}

/**
 * Hono 上下文里，本函数真正用到的**结构性子集**。
 *
 * 刻意不 import Hono 的 `Context` 类型：`llm-sse.ts` 保持零依赖，
 * 测试才能直接构造一个假上下文，不必拉起 Hono 应用。
 */
export interface SseRequestLike {
  req: { raw: { signal?: AbortSignal } };
}

/**
 * 把 `chatSseFrames` 接成一个真正的 `text/event-stream` 响应。
 *
 * 为什么放在这里而不是留在 `launcher.ts`：那个文件末尾 `main()` 是模块加载时
 * 无条件执行的，**导入即启动服务**，写在那里的逻辑一次都测不到
 * （`idempotencyHeaderSeam.test.ts` 顶部记了上一轮「故意不做」的判断）。
 * ⇒ 协议与接线都收在这里，launcher 只剩一行调用。
 *
 * @param runStreamChat 注入的流式调用；生产传 `pi-runtime.streamChat`
 * @param signalFrom 取出客户端断连信号（拿不到就不做主动中止）
 */
export function createSseResponse<T = Record<string, unknown>>(
  c: SseRequestLike,
  opts: T,
  runStreamChat: StreamChatLike<T>,
  signalFrom?: AbortSignal,
): Response {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  const clientGone = signalFrom ?? c.req.raw.signal;
  const onAbort = () => abort.abort();
  clientGone?.addEventListener('abort', onAbort);

  const stream = new ReadableStream({
    async start(controller) {
      try {
        // ⭐ plan 065 Δ115 — 断连必须真的停到**上游那次调用**，否则 token 继续烧。
        //
        // 坑在哪：`abort.signal` 原本只喂给 `chatSseFrames`，而它拿这个 signal
        // 只关**本地重发闸门**（`onChunk` 之后不再吐帧）。而上游那次调用是经
        // `opts` 读参数的，`opts` 里压根没有 `signal` ⇒ 厂商侧照常生成、照常计费，
        // 用户只是看不到结果。**帧闸门和钱闸门是两件事**，前者绿着不代表后者绿。
        //
        // 为什么注在这里而不是 `chatSseFrames`：`createSseResponse` 才是这个
        // AbortController 的持有者，由持有者注入才不会漏（两处各写一份必然漂移）。
        const upstreamOpts = { ...opts, signal: abort.signal };
        for await (const frame of chatSseFrames(upstreamOpts, runStreamChat, abort.signal)) {
          controller.enqueue(encoder.encode(frame));
        }
      } catch (err) {
        // 流已断也要尽量把错误送达（controller 可能已 close）。
        try {
          controller.enqueue(
            encodeSseFrame({
              event: 'error',
              data: err instanceof Error ? err.message : String(err),
              incremental: false,
            }),
          );
        } catch {
          /* 已关闭，忽略 */
        }
      } finally {
        clientGone?.removeEventListener('abort', onAbort);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      // 关掉反向代理的缓冲，否则增量会被攒成一大坨（本文件 /api/sse 同样设了这条）。
      'X-Accel-Buffering': 'no',
    },
  });
}
