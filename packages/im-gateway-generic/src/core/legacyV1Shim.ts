/**
 * v1.0.29 — LegacyV1Adapter.
 *
 * Wraps a v1 `PlatformAdapter` (parseWebhook / sendReply / startPolling /
 * sendStreamReply — the pre-v1.0.29 shape) into the v2 `PlatformAdapter`
 * (parseInbound / sendOneShot / sendStreamFrame / start). The shim is
 * temporary: as we migrate each adapter to v2 (plan 042, W4-7) we
 * delete the shim use for that adapter, and after W7 the shim itself
 * goes away.
 *
 * The shim is the **only** place that knows v1's HTTP /webhook path
 * still exists. From the runtime's point of view, every adapter
 * speaks v2 — the shim handles HTTP `parseWebhook` internally
 * (`handleWebhook(req, res)`) and re-emits parsed messages as
 * NormalizedMessage via `options.onMessage`.
 *
 * Why the shim is the right move (vs. rewriting all 8 v1 adapters in
 * one go): the 3 v1.0.29 IM bugs (body shape / 5s timeout / reqId)
 * were all wechat-work specific. The other 8 adapters use HTTP
 * webhooks with platform-side retries; they don't share those bugs.
 * Migrating them one at a time (W4-7) is safer than a big-bang
 * rewrite.
 */

import type { Request, Response } from 'express';
import type {
  PlatformAdapter,
  AdapterStartOptions,
  AdapterCapabilities,
  AdapterInit,
} from './adapter.js';
import type {
  NormalizedMessage,
  NormalizedReply,
  StreamFrame,
  SendResult,
} from './types.js';

// ── v1 contract (kept narrow — only fields the shim reads) ──

/** Shape v1 parseWebhook returns when it's a real inbound message. */
export interface V1Message {
  messageId: string;
  conversationId: string;
  senderId: string;
  senderName?: string;
  content: string;
  chatType: 'direct' | 'group';
  timestamp: number;
  groupName?: string;
  isMentioned?: boolean;
  metadata?: Record<string, unknown>;
}

/** The pre-v1.0.29 v1 `PlatformAdapter` contract. The 8 adapters
 *  in this package that haven't been migrated to v2 yet
 *  (dingtalk / discord / feishu / onebot / qq / telegram / twitter /
 *   wechat) still implement this shape. They import the type from
 *  this file (or re-export via index.ts) so that when the v1→v2
 *  migration lands (plan 042, W4-7), the only change is to flip
 *  their import. */
export interface V1PlatformAdapter {
  name: string;
  validate(config: Record<string, unknown>): boolean;
  init(config: Record<string, unknown>): Promise<{ success: boolean; error?: string; webhookPath?: string }>;
  parseWebhook(req: Request): Promise<V1Message | { challenge: string } | null>;
  sendReply(
    config: Record<string, unknown>,
    conversationId: string,
    content: string,
    options?: Record<string, unknown>,
  ): Promise<boolean>;
  sendStreamReply?(
    config: Record<string, unknown>,
    conversationId: string,
    streamId: string,
    content: string,
    finish: boolean,
  ): Promise<boolean>;
  startPolling?(
    config: Record<string, unknown>,
    onMessage: (msg: V1Message) => void,
    onError?: (err: { errcode: number; errmsg: string; phase: 'auth' | 'protocol' }) => void,
  ): Promise<() => void>;
}

/** Internal alias — what the shim's constructor takes. Same shape
 *  as `V1PlatformAdapter` but private to the shim's logic. */
interface V1Adapter extends V1PlatformAdapter {}

// ── Shim ───────────────────────────────────────────────

/** Convert a v1 `V1Message` into the v2 `NormalizedMessage`. The
 *  shape is nearly 1:1 — the main changes:
 *  - v1 `messageId`      → v2 `id`
 *  - v1 `isMentioned`    → v2 `mentionedSelf`
 *  - v1 `groupName`      → v2 `metadata.groupName`
 *  - v1 `metadata`       → v2 `metadata`
 *  - v2 adds `platform`   (taken from `v1.name`)
 *  - v2 adds `accountId`  (carried via `raw.accountId` if the v1
 *                         adapter set it; for v1 adapters that
 *                         don't, we leave undefined) */
function v1ToNormalized(v1: V1Message, platform: string): NormalizedMessage {
  const metadata: Record<string, unknown> = { ...(v1.metadata ?? {}) };
  if (v1.groupName) metadata.groupName = v1.groupName;
  return {
    id: v1.messageId,
    conversationId: v1.conversationId,
    senderId: v1.senderId,
    senderName: v1.senderName,
    content: v1.content,
    chatType: v1.chatType,
    timestamp: v1.timestamp,
    platform,
    mentionedSelf: v1.isMentioned,
    metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
  };
}

/**
 * Wraps a v1 adapter and exposes the v2 `PlatformAdapter` interface.
 * The shim stores the v1 config in `init()` (v1 adapters had config
 * passed per-call; the v2 contract is "config is stashed in init and
 * adapter.start uses it via `this.config`").
 */
export class LegacyV1Adapter implements PlatformAdapter {
  readonly name: string;
  readonly capabilities: AdapterCapabilities;
  /** The mount path returned by v1 init (e.g. '/webhook/dingtalk').
   *  `null` until `init()` runs. The sidecar reads this to mount
   *  the express route on the right path. */
  webhookPath: string | null = null;

  private readonly v1: V1Adapter;
  private config: Record<string, unknown> = {};
  private hooks: AdapterStartOptions | null = null;
  private stopPolling: (() => void) | null = null;
  private started = false;

  constructor(v1: V1Adapter) {
    this.v1 = v1;
    this.name = v1.name;
    this.capabilities = {
      streamUpgrade: typeof v1.sendStreamReply === 'function',
      // v1 adapters that have a `response_url` (wechat-work v1 had it)
      // can't be detected from the v1 shape — the v1 shim can't tell.
      // Set to false by default; the sidecar can override after
      // construction if the platform has this capability.
      inlineResponseUrl: false,
      richText: false,
      groupChat: true,
    };
  }

  // ── v2 lifecycle ──

  validate(config: Record<string, unknown>): boolean {
    return this.v1.validate(config);
  }

  async init(config: Record<string, unknown>): Promise<AdapterInit> {
    const result = await this.v1.init(config);
    if (result.success) {
      this.config = config;
      this.webhookPath = result.webhookPath ?? null;
    }
    // Only include keys that are present — TypeScript's deep-equal
    // compares `undefined` values strictly, so a `{ error: undefined }`
    // is not the same as `{}`. The runtime + tests do deep-equal
    // checks, so we mirror the AdapterInit type exactly.
    const init: AdapterInit = { success: result.success };
    if (result.error !== undefined) init.error = result.error;
    if (result.webhookPath !== undefined) init.webhookPath = result.webhookPath;
    return init;
  }

  async start(options: AdapterStartOptions): Promise<void> {
    if (this.started) return;
    this.hooks = options;
    if (this.v1.startPolling) {
      this.stopPolling = await this.v1.startPolling(
        this.config,
        (msg) => this._handleV1Message(msg),
        (err) => options.onError({ errcode: err.errcode, errmsg: err.errmsg, phase: err.phase }),
      );
    }
    this.started = true;
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    if (this.stopPolling) {
      try {
        this.stopPolling();
      } catch (err) {
        // The shim's job is to clean up gracefully; an exception in
        // the v1 polling stop should not block the runtime from
        // finishing its own shutdown sequence.
        // eslint-disable-next-line no-console
        console.warn(`[LegacyV1Adapter] v1.stopPolling threw: ${(err as Error).message}`);
      }
      this.stopPolling = null;
    }
    this.hooks = null;
    this.started = false;
  }

  // ── v2 inbound ──
  // (v1 doesn't use parseInbound — inbound comes via /webhook or
  //  startPolling. The shim returns null so a misconfigured caller
  //  that invokes parseInbound sees a clear "not supported" signal
  //  rather than confusing it with a real parse path.)

  parseInbound(_raw: unknown): NormalizedMessage | null {
    return null;
  }

  /** Sidecar calls this from its express /webhook handler. The
   *  shim forwards the request to v1.parseWebhook, converts the
   *  result to a NormalizedMessage, and emits it via the v2
   *  options.onMessage callback that was stashed in `start()`. */
  async handleWebhook(req: Request, res: Response): Promise<void> {
    if (!this.hooks) {
      res.status(500).json({ ok: false, error: 'adapter not started' });
      return;
    }
    let result: V1Message | { challenge: string } | null;
    try {
      result = await this.v1.parseWebhook(req);
    } catch (err) {
      res.status(500).json({ ok: false, error: (err as Error).message });
      return;
    }
    if (result && 'challenge' in result) {
      res.status(200).json({ challenge: result.challenge });
      return;
    }
    if (!result) {
      res.status(200).json({ ok: true });
      return;
    }
    this._handleV1Message(result);
    res.status(200).json({ ok: true });
  }

  // ── v2 outbound ──

  async sendOneShot(reply: NormalizedReply): Promise<SendResult> {
    try {
      const ok = await this.v1.sendReply(this.config, reply.conversationId, reply.content);
      return { ok, accepted: ok };
    } catch (err) {
      return { ok: false, accepted: false, reason: (err as Error).message };
    }
  }

  async sendStreamFrame(frame: StreamFrame): Promise<SendResult> {
    // v1 → v2 behavior parity — when the v1 adapter has no
    // `sendStreamReply`, the v1 sidecar's _handleAgentStream
    // fell back to `sendReply` on the finish frame so the user
    // still saw the message (start/update frames were skipped).
    // The runtime's v2 sendStreamFrame has no 1-shot fallback
    // (it's platform-agnostic), so the shim owns the fallback.
    if (!this.v1.sendStreamReply) {
      if (frame.finish) {
        // Final frame — deliver the message as a 1-shot.
        console.log(
          `[LegacyV1Adapter] [${this.name}] no sendStreamReply; falling back to sendReply for finish frame (streamId=${frame.streamId})`,
        );
        try {
          const ok = await this.v1.sendReply(
            this.config,
            frame.conversationId,
            frame.content,
          );
          return { ok, accepted: ok };
        } catch (err) {
          return { ok: false, accepted: false, reason: (err as Error).message };
        }
      }
      // start / update / cancel on a non-streaming platform: no
      // surface to upgrade. Returning ok: true (with a hint) so
      // the runtime doesn't emit a misleading "failed" status
      // for the placeholder frames — the finish frame's sendReply
      // is what actually delivers the user-visible message.
      console.log(
        `[LegacyV1Adapter] [${this.name}] no sendStreamReply; skipping non-final stream frame (finish=${frame.finish}, streamId=${frame.streamId})`,
      );
      return {
        ok: true,
        accepted: true,
        reason: 'non-final stream frame on non-streaming platform (will send 1-shot on finish)',
      };
    }
    try {
      const ok = await this.v1.sendStreamReply(
        this.config,
        frame.conversationId,
        frame.streamId,
        frame.content,
        frame.finish,
      );
      return { ok, accepted: ok };
    } catch (err) {
      return { ok: false, accepted: false, reason: (err as Error).message };
    }
  }

  // ── internals ──

  private _handleV1Message(msg: V1Message): void {
    if (!this.hooks) return;
    this.hooks.onMessage(v1ToNormalized(msg, this.name));
  }
}
