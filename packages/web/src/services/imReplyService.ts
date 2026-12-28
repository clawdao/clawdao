/**
 * IM Reply Service — Decoupled bridge for sending task results back to IM platforms.
 *
 * Problem: taskQueue.slice.ts needs to send replies back to WeChat when tasks complete,
 * but importing agentRouter directly would create a circular dependency.
 *
 * Solution: This tiny module provides a callback registration pattern.
 * - agentRouterService.ts registers the handler (which calls sendEvent on the module bus)
 * - taskQueue.slice.ts / ceoChatRouter.ts / imSessionService.ts call send() when needed
 *
 * v1.0.29 plan 043 W8 — UNIFIED API:
 *   - Single `send(opts: IMSendOptions)` function replaces the legacy
 *     `sendImReply` (1-shot) and `sendImStream` (stream frame) pair.
 *   - Single `registerImSendHandler(handler: IMSendHandler)` replaces
 *     `registerImReplyHandler` + `registerImStreamHandler`.
 *   - Stream path is opt-in: omit `opts.stream` to get the 1-shot
 *     behavior, provide it to send a single frame of an in-place
 *     stream upgrade.
 *   - Errors are reported via `imGatewaySlice.updateOutboundStatus`
 *     (status='failed') instead of `console.error` swallowing —
 *     matches `IMGatewayCore`'s status event pattern.
 *
 * Migration example:
 *   // OLD — 1-shot
 *   sendImReply(conversationId, platform, content);
 *   // NEW
 *   await send({ conversationId, platform, content });
 *
 *   // OLD — stream start
 *   sendImStream(conversationId, platform, streamId, 'start', '🤔 让我想想…');
 *   // NEW
 *   await send({ conversationId, platform, content: '🤔 让我想想…',
 *                stream: { streamId, op: 'start' } });
 *
 *   // OLD — stream finish
 *   sendImStream(conversationId, platform, streamId, 'finish', result.reply);
 *   // NEW
 *   await send({ conversationId, platform, content: result.reply,
 *                stream: { streamId, op: 'finish' } });
 */

import { store } from '../store';
import { addOutboundMessage, updateOutboundStatus } from '../store/imGatewaySlice';

export interface IMSendOptions {
  /** 目标会话 ID。imGatewaySlice 用它定位 outbound bubble。 */
  conversationId: string;
  /** 目标平台 (wechat-work / discord / telegram / ...). */
  platform: string;
  /** 消息文本 — 已是最终 markdown 字符串，adapter 决定如何渲染。 */
  content: string;
  /**
   * 发送方（员工/账号）ID。多账号同平台时，sidecar 用它只让**对应的**
   * 网关实例发送（plan 098 W3）。单账号场景可省略。
   */
  accountId?: string;
  /**
   * 流式消息上下文。提供时：
   *   - 'start'   → sidecar 发 stream start 帧（adapter 支持时升级同条消息）
   *   - 'update'  → 发 update 帧（替换消息体）
   *   - 'finish'  → 发 finish 帧（锁定消息，不再 update）
   *   - 'cancel'  → 丢弃 in-flight 消息
   * 不提供：1-shot 普通消息
   */
  stream?: {
    streamId: string;
    op: 'start' | 'update' | 'finish' | 'cancel';
  };
  /** 紧急消息（错误提示）走快路径，影响 sidecar 调度优先级 */
  priority?: 'normal' | 'high';
  /** 内容格式 — adapter 决定如何渲染。markdown 是默认。 */
  format?: 'markdown' | 'plain';
}

export interface IMSendResult {
  /** true = 提交到 module bus 成功；false = sidecar 拒收 / 协议错误 */
  ok: boolean;
  /** 业务级错误（adapter 通信失败、限流等）—— ok=false 时填 */
  error?: { code: string; message: string; retryable?: boolean };
  /** stream 路径下：sidecar 返回的 stream frame ack 元信息 */
  stream?: { streamId: string; op: string; messageId?: string };
}

export type IMSendHandler = (opts: IMSendOptions) => Promise<IMSendResult>;

let _handler: IMSendHandler | null = null;

export function registerImSendHandler(handler: IMSendHandler): void {
  _handler = handler;
}

/**
 * Send a message (1-shot) or a single stream frame to an IM platform.
 *
 * Behavior:
 *   - opts.stream absent → 1-shot, fires `output:gen-ai:chat:message`
 *   - opts.stream present → stream frame, fires `output:gen-ai:chat:stream`
 *
 * On handler error: dispatches `imGatewaySlice.updateOutboundStatus`
 * with status='failed' (visible in UI as a red failed bubble) and
 * returns `{ ok: false, error }`. Does NOT swallow.
 */
export async function send(opts: IMSendOptions): Promise<IMSendResult> {
  if (!opts?.conversationId || !opts.platform) {
    return { ok: false, error: { code: 'invalid_args', message: 'conversationId and platform are required' } };
  }
  if (!_handler) {
    return { ok: false, error: { code: 'no_handler', message: 'registerImSendHandler has not been called' } };
  }
  try {
    const result = await _handler(opts);
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // 错误处理按用户 2026-09-04 决策 #4：status event 而非 swallow。
    // 调 imGatewaySlice.updateOutboundStatus，让 UI 端的 sending
    // bubble 立刻翻成 failed（红字），与 sidecar 的 im:reply:status
    // 通道行为一致。
    try {
      store.dispatch(
        updateOutboundStatus({
          platform: opts.platform,
          conversationId: opts.conversationId,
          status: 'failed',
          error: message,
        }),
      );
    } catch (dispatchErr) {
      // imGatewaySlice 没装好（测试环境 mock 没覆盖）—— 至少 console.error
      console.error('[IM Reply] Failed to dispatch updateOutboundStatus:', dispatchErr);
    }
    return { ok: false, error: { code: 'handler_threw', message, retryable: true } };
  }
}

/**
 * ⭐ plan 098 W2 —— 发送 + 乐观气泡（**先插气泡，再发**）。
 *
 * 旧实现把 `addOutboundMessage` 放在 `await runCeoChatResponse()` 之后，
 * 而 sidecar 的 `im:reply:status=sent` 早就到了 ⇒ `updateOutboundStatus`
 * 找不到 `sending` 条目 ⇒ 面板永远「⏳发送中 / 0 已发出」。
 *
 * 规则：
 *   - 1-shot                 → 插一条 outbound（sending）
 *   - stream `finish`        → 插一条 outbound（sending）
 *   - stream `start/update/cancel` → 不插（同一条消息升级，不重复）
 *   - 发送失败               → 补一条 failed（handler 自己抛的已经补过，这里是幂等的）
 *
 * ⚠️ 只给**需要出现在「最近消息」**的路径用。taskQueue 的批量通知继续用
 * 裸 `send()`，避免把面板刷成任务日志。
 */
export async function sendTracked(opts: IMSendOptions): Promise<IMSendResult> {
  const shouldTrack = !opts.stream || opts.stream.op === 'finish';
  if (
    shouldTrack &&
    opts.conversationId &&
    opts.platform &&
    opts.content
  ) {
    store.dispatch(
      addOutboundMessage({
        id: `im-out-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        platform: opts.platform,
        conversationId: opts.conversationId,
        content: opts.content,
        status: 'sending',
        timestamp: Date.now(),
        accountId: opts.accountId,
      }),
    );
  }

  const result = await send(opts);

  // `send()` 已在 handler throw 时补过 failed；这里再补一次是幂等的
  // （updateOutboundStatus 只改仍然 `sending` 的条目），但能覆盖
  // `no_handler` / handler 返回 ok=false 两种静默失败。
  if (!result.ok) {
    try {
      store.dispatch(
        updateOutboundStatus({
          platform: opts.platform,
          conversationId: opts.conversationId,
          status: 'failed',
          error: result.error?.message ?? '发送失败',
        }),
      );
    } catch (dispatchErr) {
      console.error('[IM Reply] Failed to dispatch failed status:', dispatchErr);
    }
  }

  return result;
}
