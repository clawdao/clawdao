/**
 * `src/server/http-keepalive.ts` —— **长任务响应的保活**（v1.0.33 fix-23）。
 *
 * ## ⭐⭐⭐ 为什么需要它：Bun 的 `fetch` 超时是「**空闲**超时」
 *
 * Bun 1.4.2 的客户端 `fetch` 有**两条互相独立**的超时机制：
 *
 * | 机制 | 写法 | 管什么 | 默认 |
 * |---|---|---|---|
 * | **空闲超时**（idle） | `fetch(url, { timeout: ms })` | socket 多久没收到字节就砍 | **360 秒**（实测） |
 * | **整体截止**（whole-request） | `fetch(url, { signal: AbortSignal.timeout(ms) })` | 从发起到响应体读完 | 无 |
 *
 * ⚠️⚠️ **两条机制互不干涉** —— 实测（Bun 1.4.2）：
 *
 * ```
 * 服务端 20s 不发任何字节 + timeout: 5s  ⇒ ❌ TimeoutError
 * 服务端每 2s 发 1 个字节（共 20s）+ timeout: 5s ⇒ ✅ 20s 全程正常返回
 * ```
 *
 * ⇒ ⭐⭐⭐ **只要响应体持续有字节，空闲预算就永远用不掉**。
 *
 * ## ⭐ 本次事故（fix-23）
 *
 * `POST /api/employee/:id/prompt` 要**等整个 AI 回合跑完**才返回，
 * 而它的响应体是 `c.json(result)` —— **回合期间一个字节都不写**
 * ⇒ 调用方（sidecar 的 `postSelf`）的 socket **必然全程空闲**
 * ⇒ 必然在 `postSelf` 配的 `timeout` 处被砍。
 *
 * fix-21 把那个 `timeout` 从 360s 抬到 30min ⇒ **只是把悬崖从 6 分钟挪到 30 分钟**
 * ⇒ 用户实测 33 分钟的回合照样全丢（前端报
 * 「`gateway_prompt: request failed: The operation timed out.`」）。
 *
 * ## 修法
 *
 * 回合进行中**持续往响应体写字节**（一个空格）⇒ socket 永不空闲
 * ⇒ 空闲超时永不触发 ⇒ **回合时长不再被任何魔法数字限制**。
 *
 * 心跳字节选**空格**：`JSON.parse()` 对前后空白宽容
 * ⇒ 现有消费方（渲染层 `JSON.parse(raw)` / CLI `JSON.parse(text)`）**零改动**。
 */

/** 心跳间隔：15 秒（远小于任何合理的空闲预算，又不至于太吵）。 */
export const KEEPALIVE_INTERVAL_MS = 15_000;

/**
 * ⭐ 心跳间隔的**运行时覆盖**（环境变量）。
 *
 * 存在的理由不是「让用户能调」⇒ 是为了让守卫能在**秒级**复现机制
 * （否则每次验证都要等 15 秒窗口 ⇒ 守卫会慢到没人愿意跑）。
 *
 * ⚠️ 只在**测试**里用 ⇒ 默认值不变（15s）。
 */
export function keepaliveIntervalMs(): number {
  const raw = process.env.CLAWDAO_KEEPALIVE_INTERVAL_MS;
  const parsed = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : KEEPALIVE_INTERVAL_MS;
}

export type KeepaliveOutcome<T> =
  /** 任务在第一个心跳窗口内就结束了 ⇒ 调用方按**原契约**返回（状态码语义不变）。 */
  | { kind: 'settled'; value: T }
  /** 已经过了心跳窗口 ⇒ 调用方返回这个流（`200` + chunked），失败信息只能进 body。 */
  | { kind: 'streaming'; stream: ReadableStream<Uint8Array> };

export interface KeepaliveOptions<T> {
  /** 心跳间隔（测试可调小）。 */
  intervalMs?: number;
  /** 慢通道的最终 body 序列化（默认 `JSON.stringify`）。 */
  toBody?: (value: T) => string;
  /** 慢通道里任务**抛错**时的 body（默认 `{ success:false, error }`）。 */
  onError?: (err: unknown) => string;
}

/**
 * 跑一个长任务，并在它超过心跳窗口时给出**保活流**。
 *
 * - 任务在窗口内结束 ⇒ `{ kind:'settled', value }`
 *   ⇒ 调用方走原路径（状态码契约不变：失败仍 500）。
 * - 任务超过窗口 ⇒ `{ kind:'streaming', stream }`
 *   ⇒ 流里每 `intervalMs` 写 1 个空格保活，任务结束后写最终 body。
 *
 * ⚠️ **调用方必须自己处理 `run` 的 rejection**：
 *   本函数**不会**吞掉异常（快速通道下 rejection 会直接冒泡）。
 */
export async function withKeepalive<T>(
  run: Promise<T>,
  opts: KeepaliveOptions<T> = {},
): Promise<KeepaliveOutcome<T>> {
  const intervalMs = opts.intervalMs ?? keepaliveIntervalMs();
  const toBody = opts.toBody ?? ((value: T) => JSON.stringify(value));
  const onError =
    opts.onError ??
    ((err: unknown) =>
      JSON.stringify({
        success: false,
        error: err instanceof Error ? err.message : String(err),
      }));

  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<'expired'>((resolve) => {
    timer = setTimeout(() => resolve('expired'), intervalMs);
  });

  try {
    const winner = await Promise.race([
      run.then((value) => ({ kind: 'settled' as const, value })),
      expired,
    ]);
    if (winner !== 'expired') return winner;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  // ── 慢通道：心跳流 ────────────────────────────────────────────────
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(' '));
        } catch {
          // 客户端已断开 ⇒ 心跳写不进去（不抛，交给上层处理断连）。
        }
      }, intervalMs);
      try {
        const value = await run;
        controller.enqueue(encoder.encode(toBody(value)));
      } catch (err) {
        try {
          controller.enqueue(encoder.encode(onError(err)));
        } catch {
          // 同上：客户端已断开。
        }
      } finally {
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          // 已关闭。
        }
      }
    },
  });
  return { kind: 'streaming', stream };
}
