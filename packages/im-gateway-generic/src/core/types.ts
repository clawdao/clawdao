/**
 * v1.0.29 — Normalized message / reply / stream types for the
 * IM Gateway Core runtime.
 *
 * The whole point of the runtime: every platform adapter speaks
 * these types in and out, and the runtime handles the cross-platform
 * concerns (retry, dedup, status events, ACK correlation) in one
 * place. No platform-specific fields leak through; if an adapter
 * needs a platform-specific field at runtime, it goes in
 * `NormalizedMessage.raw` / `AdapterStartOptions.onError` payload.
 *
 * See plan 041 (docs/plans/v1/v1.0.29/41-im-gateway-core.md) §3 for
 * the design rationale.
 */

/**
 * A message arriving from an IM platform, after the platform's
 * `parseInbound` has normalized it. The runtime emits this on the
 * module bus as `im:incoming:message`.
 */
export interface NormalizedMessage {
  /** Platform message id — used for dedup across retries / replays. */
  id: string;
  /** IM-side conversation identifier (userid / chatid / openid / etc). */
  conversationId: string;
  /** Sender's IM-side user id. */
  senderId: string;
  /** Display name if the platform exposes one; undefined otherwise. */
  senderName?: string;
  /** Plain text content (already expanded — adapter extracts from
   *  platform's typed message structure). Empty string is allowed. */
  content: string;
  /** 'direct' = 1:1 chat, 'group' = group / room. */
  chatType: 'direct' | 'group';
  /** ms-since-epoch; the runtime uses this to log lag, nothing else. */
  timestamp: number;
  /** Platform id, e.g. 'wechat-work'. The runtime uses it for routing
   *  replies back to the right adapter — adapter-side filter. */
  platform: string;
  /** Multi-account support (e.g. CEO vs Tutu bot on the same platform). */
  accountId?: string;
  /** Group chat: was the bot explicitly @-mentioned? */
  mentionedSelf?: boolean;
  /** Platform-specific message id that this message quotes / replies to. */
  quoteMessageId?: string;
  /** Adapter-extracted structured metadata (e.g. groupName, threadId).
   *  Distinct from `raw`: `metadata` is for fields the frontend /
   *  runtime may read; `raw` is the platform-original payload and
   *  must not be read by the runtime / frontend. */
  metadata?: Record<string, unknown>;
  /** Platform-original payload. Adapter-only; runtime / frontend
   *  must NOT read it. Useful for adapters that need to peek at
   *  fields not on the normalized shape. */
  raw?: Record<string, unknown>;
}

/**
 * A reply the agent wants to send back to an IM conversation.
 * Adapters transform this into the platform's specific message
 * structure (markdown, plain text, at-mention list, etc.) and POST /
 * send-frame it.
 */
export interface NormalizedReply {
  /** Target conversation — must match an `incoming` `conversationId`. */
  conversationId: string;
  /** The reply text. Adapter decides how to render (markdown → markdown,
   *  plain → strip formatting, etc.). */
  content: string;
  /** Hint to the adapter: 'markdown' for rich text, 'plain' for
   *  strip-formatting. Adapter may down-grade silently. */
  format: 'markdown' | 'plain';
  /** Group chat: explicit @-mention list (userid), if the adapter
   *  supports it. Empty / undefined = no explicit @-mention. */
  atUserIds?: string[];
  /** Quote a specific message (reply / 引用). */
  quoteMessageId?: string;
  /** Multi-account routing hint — pairs with `NormalizedMessage.accountId`. */
  accountId?: string;
}

/**
 * One frame of a streamed reply. The runtime calls
 * `adapter.sendStreamFrame` once per frame. The adapter writes
 * whatever shape the platform needs (e.g. WeChat Work's
 * `msgtype: 'stream'`, DingTalk's stream frame, etc.).
 *
 * The runtime owns the `streamId` lifecycle — the adapter never mints
 * one. The adapter just uses the value as the platform's message id.
 */
export interface StreamFrame {
  conversationId: string;
  streamId: string;
  content: string;
  /** true = this is the last frame. The platform should lock the
   *  message so no more updates are accepted. */
  finish: boolean;
}

/**
 * Result of an adapter send. The runtime interprets this:
 *   - `ok` + `accepted=true` → success, status event `sent`
 *   - `ok` + `accepted=false` → adapter deferred (e.g. queued for
 *     later delivery), status event `sending`
 *   - `!ok` → failed, runtime decides retry / give up
 */
export interface SendResult {
  ok: boolean;
  /** Whether the platform's protocol-level ack has been received
   *  (true for sync HTTP POST, true for WebSocket frames that got
   *  an ack from the server, false for fire-and-forget modes). */
  accepted: boolean;
  reason?: string;
  /** Platform-specific numeric error code if the platform returned
   *  one. Runtime forwards it to status events. */
  errcode?: number;
}

/**
 * module bus event payload: a 1-shot reply to send. Runtime converts
 * this into a `NormalizedReply` and routes it to the adapter.
 */
export interface OutboundMessageEvent {
  conversationId: string;
  platform: string;
  content: string;
  accountId?: string;
}

/**
 * module bus event payload: one frame of a streamed reply.
 */
export interface OutboundStreamEvent {
  conversationId: string;
  platform: string;
  streamId: string;
  /** 'start' | 'update' | 'finish' | 'cancel' — see plan 041 §3.3. */
  op: 'start' | 'update' | 'finish' | 'cancel';
  content: string;
  accountId?: string;
}

/**
 * Status event payload — the runtime emits this to the module bus
 * for the Rust gateway (and from there to the frontend
 * `imGatewaySlice`) to render a sending / sent / failed / skipped
 * badge next to each outbound message in the IM settings panel.
 */
export interface ImReplyStatus {
  platform: string;
  conversationId: string;
  status: 'sending' | 'sent' | 'failed' | 'skipped';
  /** Reason for failed / skipped. */
  reason?: string;
  /** Platform-specific numeric error code if available. */
  errcode?: number;
  /** Length of the reply content — informational, no behavior. */
  contentLength: number;
  /** Stream metadata, when the event relates to a stream frame. */
  streamId?: string;
  op?: 'start' | 'update' | 'finish' | 'cancel';
  /** Retry attempt counter, 1-based (1 = first try, 2 = first retry, ...). */
  attempt?: number;
  /** Total attempts including retries. */
  maxRetries?: number;
}

/** Parsed module bus envelope: a { type, data } event from the Rust
 *  gateway. The runtime checks `type` to decide which handler to
 *  invoke. We don't import the bus server's own types here to keep the runtime
 *  package self-contained. */
export interface BusEvent {
  type?: string;
  data?: Record<string, unknown>;
}
