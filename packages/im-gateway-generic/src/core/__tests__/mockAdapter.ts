/**
 * v1.0.29 — MockAdapter for IMGatewayCore unit tests.
 *
 * Implements the PlatformAdapter v2 interface (see core/adapter.ts)
 * with hooks the test can use to:
 *   - queue messages to be picked up by `onMessage` (simulate
 *     inbound traffic without a real WebSocket / webhook)
 *   - script `sendOneShot` and `sendStreamFrame` responses
 *     (success / failure / delay / throw)
 *   - inspect every call the runtime made
 *
 * The shape mirrors a "well-behaved" WeChat Work / DingTalk adapter
 * so the runtime's tests cover the realistic case, not just
 * success-path-only.
 */

import type {
  PlatformAdapter,
  AdapterStartOptions,
  AdapterCapabilities,
} from '../adapter.js';
import type {
  NormalizedMessage,
  NormalizedReply,
  StreamFrame,
  SendResult,
} from '../types.js';

export type SendScript = (reply: NormalizedReply) => Promise<SendResult> | SendResult;
export type StreamScript = (frame: StreamFrame) => Promise<SendResult> | SendResult;

export interface MockAdapterOptions {
  /** Override capabilities — defaults to { streamUpgrade: true, ... }. */
  capabilities?: Partial<AdapterCapabilities>;
  /** Scripted responses for sendOneShot. Default: always return
   *  `{ ok: true, accepted: true }`. The script is called once
   *  per call so the test can vary behavior across attempts. */
  oneShot?: SendScript;
  /** Scripted responses for sendStreamFrame. Default: success. */
  stream?: StreamScript;
  /** If true, `parseInbound` will return the `unknown` raw value
   *  wrapped in a NormalizedMessage. Useful for verifying the
   *  runtime passes through `raw` without reading it. */
  echoRawAsMessage?: boolean;
}

export class MockAdapter implements PlatformAdapter {
  readonly name = 'mock';
  readonly capabilities: AdapterCapabilities;

  /** Inbound queue — tests push NormalizedMessage to this, and
   *  the adapter yields them to `onMessage` synchronously. */
  readonly inboundQueue: NormalizedMessage[] = [];

  /** Recorded sendOneShot calls. Tests assert on length / args. */
  readonly oneShotCalls: NormalizedReply[] = [];
  /** Recorded sendStreamFrame calls. */
  readonly streamCalls: StreamFrame[] = [];

  /** Lifecycle trace — for start/stop order assertions. */
  readonly lifecycle: string[] = [];

  /** Errors observed by the runtime (via onError callback). */
  readonly observedErrors: Array<{ errcode?: number; errmsg: string; phase: 'auth' | 'protocol' }> = [];

  private startOpts: AdapterStartOptions | null = null;
  private started = false;
  private stopped = false;

  constructor(private readonly opts: MockAdapterOptions = {}) {
    // Build capabilities in the constructor (not in a field
    // initializer) so we can safely read `this.opts` — TypeScript
    // class field initializers are evaluated in declaration order,
    // and `this.opts` is not guaranteed to be set when an earlier
    // initializer runs.
    this.capabilities = {
      streamUpgrade: true,
      inlineResponseUrl: false,
      richText: true,
      groupChat: true,
      ...(opts.capabilities ?? {}),
    };
  }

  validate(_config: Record<string, unknown>): boolean {
    return true;
  }

  async init(_config: Record<string, unknown>): Promise<{ success: boolean; error?: string }> {
    this.lifecycle.push('init');
    return { success: true };
  }

  parseInbound(raw: unknown): NormalizedMessage | null {
    if (this.opts.echoRawAsMessage && raw && typeof raw === 'object') {
      const r = raw as Record<string, unknown>;
      return {
        id: String(r.id ?? `mock-${Math.random()}`),
        conversationId: String(r.conversationId ?? 'mock-conv'),
        senderId: String(r.senderId ?? 'mock-sender'),
        content: String(r.content ?? ''),
        chatType: (r.chatType as 'direct' | 'group') ?? 'direct',
        timestamp: Number(r.timestamp ?? Date.now()),
        platform: 'mock',
        raw: r,
      };
    }
    return null;
  }

  async sendOneShot(reply: NormalizedReply): Promise<SendResult> {
    this.oneShotCalls.push(reply);
    if (this.opts.oneShot) {
      return this.opts.oneShot(reply);
    }
    return { ok: true, accepted: true };
  }

  async sendStreamFrame(frame: StreamFrame): Promise<SendResult> {
    this.streamCalls.push(frame);
    if (this.opts.stream) {
      return this.opts.stream(frame);
    }
    return { ok: true, accepted: true };
  }

  async start(options: AdapterStartOptions): Promise<void> {
    this.startOpts = options;
    this.started = true;
    this.lifecycle.push('start');
  }

  async stop(): Promise<void> {
    // Real adapters (wechat-work, feishu, etc.) close their
    // WebSocket / HTTP listener in stop() — after that, they
    // can't deliver any more inbound messages. Mirror that by
    // clearing the startOpts so pushInbound() throws. Tests use
    // this to verify the runtime's own "drops inbound post-stop"
    // path.
    this.startOpts = null;
    this.stopped = true;
    this.lifecycle.push('stop');
  }

  // ── Test helpers ───────────────────────────────────────────

  /** Simulate a platform pushing an inbound message to the
   *  runtime. The mock's onMessage is invoked synchronously. */
  pushInbound(msg: NormalizedMessage): void {
    if (!this.startOpts) {
      throw new Error('MockAdapter.pushInbound: start() not called or already stopped');
    }
    this.startOpts.onMessage(msg);
  }

  /** Simulate the platform reporting an auth / protocol error. */
  pushError(err: { errcode?: number; errmsg: string; phase: 'auth' | 'protocol' }): void {
    if (!this.startOpts) {
      throw new Error('MockAdapter.pushError: start() not called');
    }
    this.startOpts.onError(err);
    this.observedErrors.push(err);
  }

  isStarted(): boolean {
    return this.started;
  }

  isStopped(): boolean {
    return this.stopped;
  }

  /** Reset the adapter for reuse between tests. */
  reset(): void {
    this.inboundQueue.length = 0;
    this.oneShotCalls.length = 0;
    this.streamCalls.length = 0;
    this.lifecycle.length = 0;
    this.observedErrors.length = 0;
    this.startOpts = null;
    this.started = false;
    this.stopped = false;
  }
}
