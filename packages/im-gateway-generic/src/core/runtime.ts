/**
 * v1.0.29 — IMGatewayCore.
 *
 * Single-instance per sidecar process. Owns:
 *   - adapter lifecycle (start / stop)
 *   - inbound message dispatch (adapter → bus)
 *   - outbound 1-shot reply (bus → adapter → status events)
 *   - outbound stream frame (bus → adapter → status events)
 *   - retry with exponential backoff
 *   - 30 s dedup window for 1-shot replies
 *   - im:reply:status event emission
 *
 * The runtime is the only place these things are implemented.
 * Adapters are dumb: parse inbound, send one frame, report what
 * happened. Plan 041 §3.3 is the design contract.
 *
 * The class is intentionally framework-agnostic — no WebSocket
 * transport, no module bus, no logging. The sidecar's index.ts
 * constructs one with the platform's `PlatformAdapter` + a
 * `StatusSink` + a callback for inbound bus dispatch. Tests do
 * the same with `MockAdapter` + `MemoryStatusSink` + an array
 * push.
 */

import { OutboundDedup } from './dedup.js';
import { withRetry, defaultRetryPolicy, type RetryPolicy } from './retry.js';
import {
  sendingStatus,
  sentStatus,
  failedStatus,
  skippedStatus,
  type StatusSink,
} from './status.js';
import type {
  PlatformAdapter,
  AdapterStartOptions,
  AdapterInit,
} from './adapter.js';
import type {
  NormalizedMessage,
  NormalizedReply,
  StreamFrame,
  SendResult,
  OutboundMessageEvent,
  OutboundStreamEvent,
} from './types.js';

// Re-export the inbound / outbound types for tests + downstream
// consumers that import from `runtime.js` for the type surface.
export type {
  NormalizedMessage,
  NormalizedReply,
  StreamFrame,
  SendResult,
  OutboundMessageEvent,
  OutboundStreamEvent,
};

/** Hooks the runtime calls back into the surrounding world.
 *  The sidecar wires these to the module bus; tests use an
 *  in-memory implementation. */
export interface RuntimeHooks {
  /** Push an inbound message onto the module bus as
   *  `im:incoming:message`. */
  publishInbound(msg: NormalizedMessage): void;
  /** Optional logger. */
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
  /**
   * plan 098 W3 — 把适配器的鉴权/协议错误**结构化成事件**发给 Rust。
   * 旧实现只 log ⇒ 面板只能等 30s「启动超时」，看不到真实原因。
   */
  publishAuthError?: (err: {
    errcode?: number;
    errmsg: string;
    phase: 'auth' | 'protocol';
  }) => void;
}

const defaultLog: RuntimeHooks['log'] = (level, msg) => {
  const ts = new Date().toISOString();
  // eslint-disable-next-line no-console
  console[level](`[${ts}] [${level.toUpperCase()}] [IMGatewayCore] ${msg}`);
};

/** Logger prefix — used in sidecar to keep log lines identifiable. */
const logPrefix = '[IMGatewayCore]';

export class IMGatewayCore {
  private running = false;
  /** Bound adapter callbacks. Stored so we can drop the adapter's
   *  references on stop (avoids leaking WebSocket handles). */
  private adapterHooks: AdapterStartOptions | null = null;

  constructor(
    private readonly adapter: PlatformAdapter,
    private readonly config: Record<string, unknown>,
    private readonly hooks: RuntimeHooks,
    private readonly status: StatusSink,
    private readonly dedup: OutboundDedup = new OutboundDedup(),
    private readonly retry: RetryPolicy = defaultRetryPolicy,
  ) {}

  // ── Lifecycle ────────────────────────────────────────────────

  async start(): Promise<void> {
    if (this.running) {
      this.log('warn', 'start() called but already running');
      return;
    }

    if (!this.adapter.validate(this.config)) {
      throw new Error(
        `${logPrefix} adapter ${this.adapter.name}: validate() returned false for config`,
      );
    }

    const init: AdapterInit = await this.adapter.init(this.config);
    if (!init.success) {
      throw new Error(
        `${logPrefix} adapter ${this.adapter.name}: init() failed: ${init.error ?? 'no error message'}`,
      );
    }

    // Bind hooks to the adapter. The adapter will call
    // onMessage / onError when it has data.
    const adapterHooks: AdapterStartOptions = {
      onMessage: (msg) => this._handleInbound(msg),
      onError: (err) => this._handleAdapterError(err),
    };
    this.adapterHooks = adapterHooks;

    try {
      await this.adapter.start(adapterHooks);
    } catch (err) {
      // ⭐ plan 098 追补 —— start() 失败（典型：Feishu onReady 超时 /
      //   启动瞬间多连接被拒）**不能永久关闭入站**：SDK 可能稍后自己
      //   重连成功，而 `_handleInbound` 的闸门是 `this.running`。旧实现
      //   在 throw 时 running 仍是 false ⇒ 即使 WS 后来恢复，消息也会
      //   全部被静默丢弃（用户看到「收不到客户端的消息」）。
      //   ⇒ 已经绑好 adapterHooks 就把 running 置真，错误照常抛给上层
      //   （Rust 仍能展示 error / 让用户重试），但重连后的消息能进来。
      this.running = true;
      throw err;
    }
    this.running = true;
    this.log('info', `started adapter=${this.adapter.name}`);
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    try {
      await this.adapter.stop();
    } catch (err) {
      this.log('warn', `adapter.stop() threw: ${(err as Error).message}`);
    }
    this.adapterHooks = null;
    this.running = false;
    this.log('info', `stopped adapter=${this.adapter.name}`);
  }

  isRunning(): boolean {
    return this.running;
  }

  // ── Inbound: adapter → hooks.publishInbound ──────────────────

  private _handleInbound(msg: NormalizedMessage): void {
    if (!this.running || !this.adapterHooks) {
      this.log('warn', `dropping inbound (core not running): ${msg.id}`);
      return;
    }
    this.hooks.publishInbound(msg);
  }

  private _handleAdapterError(err: {
    errcode?: number;
    errmsg: string;
    phase: 'auth' | 'protocol';
  }): void {
    this.log(
      'warn',
      `adapter error phase=${err.phase} errcode=${err.errcode ?? '-'} errmsg=${err.errmsg}`,
    );
    // plan 098 W3 — 结构化上报给 Rust（它会翻成 status=error + lastError）。
    // 桥接失败（测试 / 没有 hook）不影响运行时。
    try {
      this.hooks.publishAuthError?.(err);
    } catch (bridgeErr) {
      this.log(
        'warn',
        `publishAuthError threw: ${(bridgeErr as Error).message}`,
      );
    }
  }

  // ── Outbound 1-shot: hooks → adapter.sendOneShot ──────────────

  /** Send a 1-shot reply. Public entry point — the sidecar's
   *  index.ts calls this when it sees an
   *  `output:gen-ai:chat:message` event. */
  async sendOneShot(event: OutboundMessageEvent): Promise<SendResult> {
    if (!event.conversationId || !event.content) {
      const reason = `missing conversationId=${event.conversationId ?? ''} or content (length=${event.content?.length ?? 0})`;
      this.log('warn', `skipping outbound: ${reason}`);
      this.status.emit(
        skippedStatus(event.platform, event.conversationId ?? '', reason, 0),
      );
      return { ok: false, accepted: false, reason };
    }

    const reply: NormalizedReply = {
      conversationId: event.conversationId,
      content: event.content,
      format: 'markdown',
      accountId: event.accountId,
    };

    // Dedup
    if (!this.dedup.consider(reply)) {
      const reason = `duplicate of last send ${Math.round((Date.now() - (this.dedup.lastSent(reply.conversationId, reply.content) ?? Date.now())) / 1000)}s ago — skipped to avoid IM-side repeat`;
      this.log('warn', `dedup hit for ${reply.conversationId}: ${reason}`);
      this.status.emit(skippedStatus(event.platform, reply.conversationId, reason, reply.content.length));
      return { ok: false, accepted: false, reason };
    }

    // Retry with backoff
    return withRetry(
      async (attempt) => {
        this.status.emit(
          sendingStatus(event.platform, reply.conversationId, reply.content.length, attempt, this.retry.maxAttempts),
        );
        const result = await this.adapter.sendOneShot(reply);
        if (result.ok) {
          this.status.emit(sentStatus(event.platform, reply.conversationId, reply.content.length));
        } else {
          this.status.emit(
            failedStatus(
              event.platform,
              reply.conversationId,
              reply.content.length,
              result.reason ?? `sendOneShot returned ok=false (attempt ${attempt})`,
              result.errcode,
            ),
          );
        }
        return result;
      },
      this.retry,
    );
  }

  // ── Outbound stream: hooks → adapter.sendStreamFrame ──────────

  /** Send one frame of a streamed reply. Public entry point — the
   *  sidecar calls this on `output:gen-ai:chat:stream` events. */
  async sendStreamFrame(event: OutboundStreamEvent): Promise<SendResult> {
    if (!event.conversationId || !event.streamId) {
      const reason = `missing conversationId=${event.conversationId ?? ''} or streamId=${event.streamId ?? ''}`;
      this.log('warn', `skipping stream frame: ${reason}`);
      this.status.emit(
        skippedStatus(event.platform, event.conversationId ?? '', reason, 0),
      );
      return { ok: false, accepted: false, reason };
    }
    if (!event.content && event.op !== 'cancel') {
      const reason = `empty content for op=${event.op} (streamId=${event.streamId})`;
      this.log('warn', `skipping stream frame: ${reason}`);
      this.status.emit(
        skippedStatus(event.platform, event.conversationId, reason, 0),
      );
      return { ok: false, accepted: false, reason };
    }

    const finish = event.op === 'finish' || event.op === 'cancel';
    const frame: StreamFrame = {
      conversationId: event.conversationId,
      streamId: event.streamId,
      content: event.content,
      finish,
    };

    this.log(
      'info',
      `stream ${event.op} for ${event.conversationId} (streamId=${event.streamId}, ${event.content.length} chars)`,
    );

    // Stream frames bypass dedup — a stream naturally generates
    // N frames in seconds, and the fingerprinting would falsely
    // skip later updates if the content repeats a prefix.

    // No retry on stream frames — stream is time-sensitive and a
    // delayed retry is worse than a clean failure. If the
    // adapter fails, the caller (router side) sees the failure
    // and can decide whether to retry the whole stream.

    this.status.emit({
      platform: event.platform,
      conversationId: event.conversationId,
      status: 'sending',
      contentLength: event.content.length,
      streamId: event.streamId,
      op: event.op,
    });

    let result: SendResult;
    try {
      result = await this.adapter.sendStreamFrame(frame);
    } catch (err) {
      const message = (err as Error).message;
      this.log('warn', `stream ${event.op} threw for ${event.conversationId} (streamId=${event.streamId}): ${message}`);
      this.status.emit(
        failedStatus(
          event.platform,
          event.conversationId,
          event.content.length,
          `sendStreamFrame threw: ${message} (op=${event.op})`,
        ),
      );
      return { ok: false, accepted: false, reason: message };
    }

    if (result.ok) {
      this.log('info', `stream ${event.op} delivered to ${event.conversationId} (streamId=${event.streamId})`);
      this.status.emit({
        platform: event.platform,
        conversationId: event.conversationId,
        status: finish ? 'sent' : 'sending',
        contentLength: event.content.length,
        streamId: event.streamId,
        op: event.op,
      });
    } else {
      this.log('warn', `stream ${event.op} failed for ${event.conversationId} (streamId=${event.streamId})`);
      this.status.emit(
        failedStatus(
          event.platform,
          event.conversationId,
          event.content.length,
          result.reason ?? `sendStreamFrame returned ok=false (op=${event.op})`,
        ),
      );
    }
    return result;
  }

  // ── Internals ────────────────────────────────────────────────

  private log(level: 'info' | 'warn' | 'error', msg: string): void {
    const fn = this.hooks.log ?? defaultLog;
    if (fn) fn(level, msg);
  }
}
