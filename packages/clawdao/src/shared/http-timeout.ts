/**
 * `src/shared/http-timeout.ts` —— HTTP 请求的**超时上限**（单一事实来源）。
 *
 * ## ⭐⭐⭐ 为什么需要这个文件：Bun 的 360 秒硬天花板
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
 * 服务端 20s 不发任何字节 + timeout: 5s          ⇒ ❌ TimeoutError（12.0s 挂）
 * 服务端每 2s 发 1 个字节（共 20s）+ timeout: 5s ⇒ ✅ 20s 全程正常返回
 * ```
 *
 * ⇒ ⭐⭐⭐ **只要响应体持续有字节，空闲预算就永远用不掉**
 *   ⇒ 「任务要多久」与「超时上限」**可以解耦**。
 *
 * ⚠️ **只加 `AbortSignal.timeout()` 是无效修复**（看着像加了保护，实际 360 秒照砍）。
 * ⇒ **要抬掉 360 秒天花板，只能用 `fetch(url, { timeout: ms })`。**
 *
 * （Bun 自己的类型定义也这么说：`node_modules/bun-types/globals.d.ts`
 * ——「`timeout` 控制 socket idle timeout……这不是 whole-request deadline，
 * 用 `AbortSignal.timeout(ms)` 那个」。⇒ 它明确承认这是**两套**机制。）
 *
 * ## ⭐⭐ v1.0.33 fix-23：长回合的真正解法是**心跳**，不是更大的数字
 *
 * `POST /api/employee/:id/prompt` 要**等整个 AI 回合跑完**才返回。
 * 如果响应体在整个回合期间**一个字节都不写**（`c.json(result)` 在回合结束后才发）
 * ⇒ 调用方的 socket **必然全程空闲** ⇒ **必然**在 `timeout` 处被砍。
 *
 * ⇒ fix-21 把 `timeout` 从 360s 抬到 30min，只是**把悬崖从 6 分钟挪到 30 分钟**
 * ⇒ 用户实测 33 分钟的回合照样全丢。
 *
 * ⇒ 真正的解法 = **回合进行中持续往响应体写心跳字节**
 * （见 `src/server/http-keepalive.ts`）⇒ socket 永不空闲 ⇒ 空闲超时永不触发
 * ⇒ **回合时长不再被任何魔法数字限制**。
 *
 * ⇒ 下面的 `CLAWDAO_HTTP_LONG_TIMEOUT_MS` 因此退化为**兜底**
 * （心跳失效时才可能触发），但**不能删** —— 它是「万一心跳没生效」的唯一防线。
 *
 * ## ⭐ 为什么兜底值给到 2 小时
 *
 * 实测真实回合时长：`101s / 217s / 359s / 468s / 566s`（fix-21 记录）
 * ⇒ fix-23 之后又实测到 **33 分钟以上**的回合 ⇒ 30 分钟的兜底**已经被现实打穿**。
 * ⇒ 2 小时 = 现实观测上限的 4 倍余量。
 *
 * ⚠️ **兜底值不是「回合应该多长」的承诺** —— 回合该跑多久由**工作本身**决定，
 * 不由这里的数字决定。
 */

/**
 * 长任务（等整个 AI 回合）的**空闲**上限：2 小时。
 *
 * ⭐ 这是**兜底**，不是主约束 —— 主约束是心跳（`http-keepalive.ts`）。
 * 心跳正常时这个值**永远不会**被触发。
 */
export const CLAWDAO_HTTP_LONG_TIMEOUT_MS = 2 * 60 * 60 * 1000;

/**
 * 长任务的**整体截止**（wall-clock）：2 小时。
 *
 * ⭐ 与上面的**空闲**上限是**两套独立机制**：
 * - 空闲上限 = `fetch` 的 `timeout`（socket 多久没字节就砍）⇒ 心跳可解。
 * - 整体截止 = `AbortController`（从发起到结束，无论有没有数据）⇒ **心跳压不住**。
 *
 * ⇒ CLI 侧的长任务请求**必须**用它，否则 2 小时后照样被砍
 * （CLI 的 `AbortController` 是整体截止，与心跳无关）。
 */
export const CLAWDAO_HTTP_LONG_DEADLINE_MS = 2 * 60 * 60 * 1000;

/** 短请求的默认上限：60 秒。 */
export const CLAWDAO_HTTP_DEFAULT_TIMEOUT_MS = 60_000;
