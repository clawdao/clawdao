/**
 * `server/context-overflow-retry.ts` —— v1.0.39 / plan 171 D3：
 * **超窗 400 的确定性兜底**（裁剪 + 只重试一次）。
 *
 * ## 为什么不能只靠 SDK 的兜底（plan 171 §0 / §2 D3）
 *
 * SDK 识别到超窗后会做一次 **LLM 压缩 + 重试**
 * （`agent-session.js:2416` 附近的 `_runAutoCompaction("overflow", …)`）。
 *
 * ⚠️ **但那条兜底本身要过同一个窗口**：压缩请求要把**整段历史**发给模型
 * ⇒ 本地模型「真实窗口 < 声明窗口」时**压缩请求本身也 400**
 * ⇒ 兜底链断在第一环 ⇒ 仍然**永久卡死**（170 §3 的现场）。
 *
 * ⇒ 我们补的是**不调 LLM 的确定性裁剪**（丢老回合）+ **只重试一次**。
 *
 * ## 三条硬约束（守卫钉住）
 *
 * 1. **只对「已确认超窗」重试** —— 非超窗错误一次都不重试；
 * 2. **只重试一次** —— 重试仍失败就如实上报（用**计数**钉住，不靠时间）；
 * 3. **重试前必须真的缩短了请求** —— 缩短量为 0 就别重试（白打一次 400）。
 *
 * ## 纯策略（可单测）
 *
 * 本模块**不引 SDK 依赖**：裁剪是纯函数，重试由调用方通过 `attempt` 回调注入
 * ⇒ 守卫可以用一个「恒返超窗」的假 provider 把它跑完。
 *
 * @module server/context-overflow-retry
 */

import { isContextOverflowText } from '../shared/context-overflow';
import {
  pickContextForHeadroom,
  estimateSdkContextTokens,
  estimateSdkMessagesPureSize,
  MIN_OUTPUT_BUDGET_TOKENS,
} from './sdk-context-budget';

/** 一次裁剪的结果。 */
export interface OverflowRetryPlan {
  /** 裁剪后的消息（交给调用方写回 SDK 的会话状态）。 */
  messages: unknown[];
  /**
   * 裁剪前的**纯消息体积**（tokens）—— 「这次到底要发多少」。
   *
   * ⚠️ 不用 `estimateSdkContextTokens` 的 `tokens`：那个数的基线是**上一条
   *    assistant 的 provider 权威用量** ⇒ 它描述的是「上一轮」，不能用来判
   *    「本次有没有真的变短」。
   */
  beforeSize: number;
  /** 裁剪后的纯消息体积（tokens）。 */
  afterSize: number;
  /** 裁剪前的估算（tokens，SDK 口径；诊断用）。 */
  beforeTokens: number;
  /** 裁剪后的估算（tokens，SDK 口径；诊断用）。 */
  afterTokens: number;
  /** 丢了几条消息（0 ⇒ 裁不动）。 */
  dropped: number;
  /**
   * ⭐ **请求真的变短了吗**（纯体积**严格**变小）。
   *
   * 这是「要不要重试」的**唯一**判据（R3：白打一次 400 不值）。
   * ⚠️ 光看「消息条数变少」**不够** —— 丢掉的那条失败 assistant 可能是 0 字节
   *    ⇒ 纯体积没变 ⇒ prompt 还是一样大 ⇒ 重试必然再 400。
   */
  shortened: boolean;
}

/** 兜底没跑起来 / 跑起来的原因。 */
export type OverflowRetryReason =
  /** 不是超窗错误 ⇒ 一次都不重试。 */
  | 'not-overflow'
  /** 不知道窗口 ⇒ 算不出裁剪目标 ⇒ 不重试。 */
  | 'no-context-window'
  /** 裁不动（缩短量为 0）⇒ 不重试。 */
  | 'nothing-to-trim'
  /** 已重试一次（成功与否由调用方判）。 */
  | 'attempted'
  /** 重试本身抛了（SDK 状态被拒绝等）⇒ 如实上报。 */
  | 'attempt-failed';

export interface OverflowRetryOutcome {
  /** **是否发起过重试**（`attempt` 被调用过）。 */
  retried: boolean;
  reason: OverflowRetryReason;
  plan?: OverflowRetryPlan;
  /** 重试抛出的错误（`attempt-failed` 时有值）。 */
  error?: unknown;
}

/**
 * 丢掉**末尾的失败 assistant 消息**（provider 400 的那一条）。
 *
 * ## 为什么必须先丢它
 *
 * SDK 的 `agent.continue()` 明确拒绝从 assistant 消息继续
 * （`pi-agent-core/dist/agent.js`：`throw new Error("Cannot continue from
 * message role: assistant")`）⇒ 重试前必须把这条失败消息摘掉。
 *
 * ⚠️ 只丢 `stopReason === 'error'` 的（超窗 400 属于这一类）；
 *    `stopReason === 'length'`（输出被截断）是**正常结果**，不能丢。
 */
export function dropFailedAssistantTail(messages: unknown[]): unknown[] {
  const out = Array.isArray(messages) ? messages.slice() : [];
  while (out.length > 0) {
    const last = out[out.length - 1] as { role?: string; stopReason?: string } | undefined;
    if (last?.role !== 'assistant') break;
    if (last.stopReason !== 'error') break;
    out.pop();
  }
  return out;
}

/**
 * ⭐ **确定性裁剪**（**不调 LLM**）：丢最老的回合组，直到留出足够空间。
 *
 * ## 裁剪口径
 *
 * - 先丢末尾的失败 assistant（见 {@link dropFailedAssistantTail}）；
 * - 再按「回合组」丢老消息（一个 user 消息 + 其后所有 assistant / toolResult
 *   直到下一个 user 消息）⇒ 不会出现孤儿 toolResult
 *   （provider 会报 `tool result's tool id(...) not found`）；
 * - 保留**当前回合**与 system 消息 ⇒ 重试时模型仍看得见用户这次要它做什么。
 *
 * @param contextWindow  模型上下文窗口（tokens）。
 * @param minOutputTokens 裁剪后至少要留出的输出预算（tokens）。
 */
export function trimForOverflowRetry(
  messages: unknown[],
  contextWindow: number,
  minOutputTokens: number = MIN_OUTPUT_BUDGET_TOKENS,
): OverflowRetryPlan {
  const before = estimateSdkContextTokens(messages);
  const beforeSize = estimateSdkMessagesPureSize(messages);
  const withoutFailed = dropFailedAssistantTail(messages);
  const picked = pickContextForHeadroom(withoutFailed, contextWindow, minOutputTokens);
  const kept = picked.messages;
  const after = estimateSdkContextTokens(kept);
  const afterSize = estimateSdkMessagesPureSize(kept);
  return {
    messages: kept,
    beforeSize,
    afterSize,
    beforeTokens: before.tokens,
    afterTokens: after.tokens,
    dropped: (Array.isArray(messages) ? messages.length : 0) - (Array.isArray(kept) ? kept.length : 0),
    shortened: afterSize < beforeSize,
  };
}

export interface OverflowRetryParams {
  /** 本轮失败原文（provider 错误 / SDK 的恢复失败信息）。 */
  failureText: string;
  /** 会话当前消息（SDK agent state）。 */
  messages: unknown[];
  /** 模型上下文窗口（tokens）；未知 ⇒ 不重试。 */
  contextWindow?: number;
  /** 裁剪后至少要留出的输出预算（tokens）。 */
  minOutputTokens?: number;
  /**
   * 发起重试（由调用方负责把裁剪后的消息写回 SDK 会话状态并驱动继续）。
   */
  attempt: (messages: unknown[]) => Promise<void>;
}

/**
 * ⭐ **跑一次「超窗 ⇒ 确定性裁剪 ⇒ 重试一次」**。
 *
 * ## 语义（守卫钉住）
 *
 * | 输入 | 行为 |
 * |---|---|
 * | 不是超窗 | `attempt` **一次都不调用**（`reason: 'not-overflow'`） |
 * | 不知道窗口 | 不重试（`reason: 'no-context-window'`） |
 * | 裁不动（`dropped <= 0`） | 不重试（`reason: 'nothing-to-trim'`） |
 * | 其它 | **恰好调用 `attempt` 一次**（`reason: 'attempted'`） |
 *
 * ⚠️ 「只重试一次」由**本函数的结构**保证（`attempt` 只被调用一次）
 *    ⇒ 守卫用**计数**钉住，不靠时间。
 */
export async function runOverflowRetryOnce(
  params: OverflowRetryParams,
): Promise<OverflowRetryOutcome> {
  const { failureText, messages, contextWindow } = params;

  // ① 只对「已确认超窗」重试。
  if (!isContextOverflowText(failureText)) {
    return { retried: false, reason: 'not-overflow' };
  }

  // ② 不知道窗口 ⇒ 算不出裁剪目标 ⇒ 不重试。
  if (!contextWindow || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return { retried: false, reason: 'no-context-window' };
  }

  // ③ 裁剪（确定性，不调 LLM）。
  const plan = trimForOverflowRetry(messages, contextWindow, params.minOutputTokens);

  // ④ 缩短量为 0 ⇒ 别重试（白打一次 400）。
  //    ⚠️ 判据是**纯体积严格变小**，不是「消息条数变少」——
  //    丢掉的那条失败 assistant 可能是 0 字节 ⇒ prompt 还是一样大。
  if (!plan.shortened) {
    return { retried: false, reason: 'nothing-to-trim', plan };
  }

  // ⑤ 恰好一次。
  try {
    await params.attempt(plan.messages);
    return { retried: true, reason: 'attempted', plan };
  } catch (error) {
    return { retried: true, reason: 'attempt-failed', plan, error };
  }
}
