/**
 * v1.0.29 — PlatformAdapter v2 interface.
 *
 * Every IM platform (wechat-work / dingtalk / feishu / telegram / ...)
 * implements this interface. The runtime in `core/runtime.ts` owns
 * the platform-agnostic lifecycle (connection management, ACK
 * correlation, 5s timeout, retry loop, dedup, status events); each
 * adapter only does the platform-specific work:
 *
 *   1. parseInbound   — platform's raw event → NormalizedMessage
 *   2. sendOneShot    — NormalizedReply → 1 platform message
 *   3. sendStreamFrame — StreamFrame → 1 platform frame
 *   4. start / stop   — adapter-owned lifecycle (HTTP server listen,
 *                       WebSocket connect / heartbeat / reconnect, etc.)
 *
 * Adapters MUST NOT implement retry / 5s ACK timeout / pendingReplies
 * — those live in the runtime. v1.0.29 caught 3 bugs (commits
 * 308a85d5 / 0967f7a9 / 26938d96) where this rule was violated; the
 * new interface makes it structurally impossible.
 *
 * See plan 041 (docs/plans/v1/v1.0.29/41-im-gateway-core.md) §3.2
 * for the design rationale.
 */

import type {
  NormalizedMessage,
  NormalizedReply,
  StreamFrame,
  SendResult,
} from './types.js';

/**
 * Capability declaration. Adapters that support a feature set
 * `capabilities.streamUpgrade=true` etc. — the runtime uses these
 * to pick the right path (1-shot / stream / fallback). An adapter
 * that doesn't support a feature should either omit the
 * implementation (runtime falls back to 1-shot) or throw on the
 * call — the runtime catches and treats as failure.
 */
export interface AdapterCapabilities {
  /** Streamed message upgrade (in-place body update on the same
   *  visible bubble). Set true for platforms whose stream protocol
   *  is implemented in this adapter. WeChat Work (msgtype: 'stream')
   *  and DingTalk are the v1.0.29 callers. */
  streamUpgrade: boolean;
  /** `response_url`-style 1-shot async reply (HTTP POST to a
   *  per-message URL the platform hands us in the inbound). WeChat
   *  Work has this; most others don't. */
  inlineResponseUrl: boolean;
  /** Whether the platform renders markdown / rich text. If false,
   *  the adapter should down-grade to plain text on its own. */
  richText: boolean;
  /** Group chat support. If false, group messages are filtered out
   *  by the adapter (or the runtime, on platforms that share the
   *  same code path for direct and group). */
  groupChat: boolean;
}

/** Returned by `validate` and `init`. Adapters can populate
 *  `webhookPath` to tell the sidecar which HTTP path to mount the
 *  webhook handler on (when the platform is webhook-based). */
export interface AdapterInit {
  success: boolean;
  error?: string;
  /** Webhook mount path, e.g. '/webhook/wechat-work'. The sidecar
   *  HTTP server exposes POST on this path. */
  webhookPath?: string;
}

/** Options the runtime passes to `adapter.start`. Adapters use the
 *  callbacks to surface messages / errors to the runtime. */
export interface AdapterStartOptions {
  /** Invoked for every parsed incoming message. Runtime emits the
   *  NormalizedMessage on the module bus as `im:incoming:message`. */
  onMessage: (msg: NormalizedMessage) => void;
  /** Invoked when the platform signals an auth / protocol error
   *  (e.g. WeChat Work errcode=853000 "invalid bot_id or secret").
   *  The runtime forwards this to the Rust gateway which surfaces
   *  it in the IM settings panel instead of just "启动超时". */
  onError: (err: {
    errcode?: number;
    errmsg: string;
    /** 'auth' = credentials wrong / IP not whitelisted; 'protocol'
     *  = bad message shape / rate limit. */
    phase: 'auth' | 'protocol';
  }) => void;
}

/**
 * The PlatformAdapter contract.
 *
 * Adapters should be stateless on the class itself — all state
 * (WebSocket handle, pending ACKs, etc.) lives inside a single
 * `WechatWorkAdapter` instance created by the runtime. The runtime
 * creates one adapter per sidecar process (one per
 * `DAOCALW_PLATFORM` + `DAOCALW_ACCOUNT_ID`).
 */
export interface PlatformAdapter {
  /** Stable, kebab-case-lowercase name. e.g. 'wechat-work', 'dingtalk'. */
  readonly name: string;
  /** Capability declaration — see AdapterCapabilities. */
  readonly capabilities: AdapterCapabilities;

  /** Validate the config before starting. Should be cheap and
   *  synchronous — just a shape check. The runtime calls this
   *  before `init`. */
  validate(config: Record<string, unknown>): boolean;

  /** Initialize. Adapter may fetch access tokens, set up
   *  shared-secret verification, etc. The runtime calls this once
   *  before `start`. */
  init(config: Record<string, unknown>): Promise<AdapterInit>;

  /** Parse a platform-original event (HTTP webhook body, WebSocket
   *  frame, or polling result) into a NormalizedMessage. Return
   *  null if the event isn't a user message (e.g. a typing
   *  indicator, a reaction, an echo of our own reply). */
  parseInbound(raw: unknown): NormalizedMessage | null;

  /**
   * 1-shot send. Returns the platform's immediate ack. The runtime
   * owns retry / timeout / dedup / status events — the adapter
   * just sends one frame and reports what happened.
   */
  sendOneShot(reply: NormalizedReply): Promise<SendResult>;

  /**
   * Stream-frame send. Required if `capabilities.streamUpgrade` is
   * true; if false, the runtime never calls this. If the platform
   *  is in transition (this call lands before `capabilities` was
   *  set), the adapter may throw — the runtime catches and
   *  reports as a failed frame. */
  sendStreamFrame(frame: StreamFrame): Promise<SendResult>;

  /**
   * Start the adapter's platform-side lifecycle. The runtime calls
   * this once after `init`. The adapter should:
   *   - open a webhook HTTP listener (if webhook-based), OR
   *   - open a long connection (WebSocket / polling), OR
   *   - register a 3rd-party SDK (wechaty etc.)
   * It must call `options.onMessage(parsed)` for every inbound
   * message and `options.onError(err)` for any platform-side error.
   * The adapter may also push messages to `options.onMessage` from
   * any internal trigger (polling, server-push, etc.) — it's not
   * limited to HTTP webhook events.
   */
  start(options: AdapterStartOptions): Promise<void>;

  /**
   * Stop the adapter's lifecycle. The runtime calls this on
   * sidecar shutdown. After `stop`, `start` may be called again
   * (the adapter should be reusable across restarts).
   */
  stop(): Promise<void>;
}

/** No-op adapter used for tests + as the fallback when the
 *  platform-specific adapter module fails to load. */
export const stubAdapter: PlatformAdapter = {
  name: 'stub',
  capabilities: {
    streamUpgrade: false,
    inlineResponseUrl: false,
    richText: false,
    groupChat: false,
  },
  validate: () => true,
  init: async () => ({ success: true }),
  parseInbound: () => null,
  sendOneShot: async () => ({
    ok: false,
    accepted: false,
    reason: 'stub adapter does not send',
  }),
  sendStreamFrame: async () => ({
    ok: false,
    accepted: false,
    reason: 'stub adapter does not stream',
  }),
  start: async () => undefined,
  stop: async () => undefined,
};
