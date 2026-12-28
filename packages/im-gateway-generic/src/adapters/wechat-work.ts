/**
 * WeChat Work (企业微信) Smart Bot Adapter — PlatformAdapter v2.
 *
 * Bridges WeChat Work to the module bus via WebSocket long connection.
 * Protocol: wss://openws.work.weixin.qq.com (Smart Bot WebSocket).
 *
 * v1.0.29 — rewrite against `core/adapter.ts` PlatformAdapter v2.
 * Pre-fix the adapter owned retry / 5s timeout semantics, and three
 * bugs hit in one week (commits 308a85d5 / 0967f7a9 / 26938d96) because
 * those semantics lived in two places (adapter + index.ts) and drifted
 * apart. Now the runtime owns retry / dedup / status events; this
 * adapter only knows the WeChat Work wire protocol.
 *
 * What this file does (platform-specific):
 *   - WS connect / heartbeat / reconnect with exponential backoff
 *   - aibot_subscribe handshake
 *   - parseInbound: aibot_msg_callback frame → NormalizedMessage
 *   - sendOneShot: response_url 1-shot OR aibot_respond_msg ws frame
 *     (with 5 s ACK timeout + reqId correlation)
 *   - sendStreamFrame: aibot_respond_msg with msgtype: 'stream'
 *     (in-place body upgrade using stable streamId)
 *
 * What this file does NOT do (handled by `core/runtime.ts`):
 *   - retry / exponential backoff
 *   - dedup (30 s same conv + content window)
 *   - im:reply:status event emission
 *   - 9-adapter shared lifecycle
 *
 * Source: https://developer.work.weixin.qq.com/document/path/101463
 */

import WebSocket, { type RawData } from 'ws';
import crypto from 'node:crypto';
import type { PlatformAdapter, AdapterCapabilities, AdapterStartOptions, AdapterInit } from '../core/adapter.js';
import type {
  NormalizedMessage,
  NormalizedReply,
  StreamFrame,
  SendResult,
} from '../core/types.js';

const WECOM_WS_URL = 'wss://openws.work.weixin.qq.com';
/** ACK timeout for a single frame (one send). The runtime owns the
 *  cross-frame retry policy; this is the platform-level sync ack
 *  window per send. */
const ACK_TIMEOUT_MS = 5_000;
/** Reconnect backoff (linear — first retry after 1 s, then 2, 4, 8,
 *  16, capped at 60 s). The runtime's retry policy is for
 *  application-level retry; this is for transport-level recovery. */
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 60_000;

function log(level: 'info' | 'warn' | 'error', ...args: unknown[]): void {
  const ts = new Date().toISOString();
  // eslint-disable-next-line no-console
  console[level](`[${ts}] [${level.toUpperCase()}] [im-wechat-work]`, ...args);
}

/**
 * Generate a fresh WeChat Work aibot req_id.
 *
 * v1.0.29 W3 hotfix — WeChat Work backend REJECTS non-numeric
 * req_id with errcode=846605 "invalid req_id, hint: [...]"
 * where the hint is a pure-numeric ≤32-char string. The
 * previous format `${botId}-${Date.now()}-${++counter.n}`
 * (e.g. "aibSywkvP88FQL65WzwpJVmhAISPP-sk-p5-1788507075546-2")
 * is alphanumeric with dashes and 60+ chars — server rejects.
 *
 * Format: `${Date.now()}${counter}` padded to ≤32 numeric
 * chars. Counter is per-adapter (not per-conversation) so
 * concurrent sends from different streams don't collide.
 * Date.now() in ms gives 13 digits; counter padding 4
 * digits gives 17 total — well under the 32-char limit.
 *
 * **W3 hotfix #2** — fresh ids ALSO get rejected. The server
 * validates the outbound `req_id` against ids it generated for
 * the inbound `aibot_msg_callback` frame. Fresh ids don't match
 * anything the server knows. See `nextReqIdFor()` below — it
 * echoes the inbound `headers.req_id` if we have one, falling
 * back to a fresh id only when no inbound has arrived (e.g. for
 * `aibot_subscribe`, which has no inbound counterpart).
 */
function nextReqId(counter: { n: number }): string {
  return String(Date.now()) + String(++counter.n).padStart(4, '0');
}

/** ACK frame shape. The WeChat server returns either an
 *  `aibot_respond_msg_ack` cmd, or a top-level `{errcode, errmsg}`
 *  with `headers.req_id` set. The runtime parser in
 *  `core/runtime.ts` handles both shapes; the adapter just
 *  stores an `onAck(reqId, ok)` callback per frame. */
type AckCallback = (ok: boolean, errcode?: number, errmsg?: string) => void;

export class WechatWorkAdapter implements PlatformAdapter {
  readonly name = 'wechat-work';
  readonly capabilities: AdapterCapabilities = {
    streamUpgrade: true,
    inlineResponseUrl: true,
    richText: true,
    groupChat: true,
  };

  /** Per-instance state (was module-level in v1; one adapter
   *  per sidecar process so this is effectively singleton). */
  private activeWs: WebSocket | null = null;
  private reqIdCounter = { n: 0 };
  private secret = '';
  /** reqId → ack callback. Each pending sendOneShot / sendStreamFrame
   *  registers a callback here; the WS message handler calls it
   *  when the matching ACK frame arrives. */
  private readonly pendingAcks = new Map<string, AckCallback>();
  /** Per-conversation: response_url from the most recent inbound
   *  message. Used for 1-shot async reply (preferred when present). */
  private readonly conversationResponseUrls = new Map<string, string>();
  /** Per-conversation: the inbound `headers.req_id` from the most
   *  recent `aibot_msg_callback` frame. WeChat Work rejects outbound
   *  frames whose `headers.req_id` doesn't echo a value the server
   *  generated (errcode=846605 "invalid req_id"). The v1.0.29 hotfix
   *  (26938d96) assumed the server would echo whatever fresh id we
   *  sent — that was unverified in production. W3 user testing
   *  (2026-09-04) confirmed the server validates against its own
   *  state and rejects fresh ids, so we capture the inbound
   *  `headers.req_id` here and echo it on every outbound frame
   *  (1-shot WS fallback + all stream frames). */
  private readonly conversationReqIds = new Map<string, string>();
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private startOpts: AdapterStartOptions | null = null;
  private botId = '';

  // ── Lifecycle ────────────────────────────────────────────

  validate(config: Record<string, unknown>): boolean {
    const botId = (config.botId || config.token) as string | undefined;
    const secret = (config.secret || config.apiSecret) as string | undefined;
    return typeof botId === 'string' && botId.length > 0
      && typeof secret === 'string' && secret.length > 0;
  }

  async init(config: Record<string, unknown>): Promise<AdapterInit> {
    this.botId = ((config.botId || config.token) as string) ?? '';
    this.secret = ((config.secret || config.apiSecret) as string) ?? '';
    return { success: true };
  }

  async start(options: AdapterStartOptions): Promise<void> {
    this.startOpts = options;
    this.running = true;
    this._connect();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.activeWs) {
      try {
        this.activeWs.removeAllListeners();
        this.activeWs.close();
      } catch (err) {
        log('warn', `ws.close threw: ${(err as Error).message}`);
      }
      this.activeWs = null;
    }
    // Reject any in-flight ACKs (the runtime will see the failed result).
    for (const [reqId, cb] of this.pendingAcks) {
      cb(false, undefined, 'adapter stopped');
      this.pendingAcks.delete(reqId);
    }
    this.startOpts = null;
    this.conversationResponseUrls.clear();
    this.conversationReqIds.clear();
  }

  // ── WS connect / heartbeat / reconnect ──────────────────

  private _connect(): void {
    if (!this.running) return;
    const botId = this.botId;
    const secret = this.secret;

    log('info', `Connecting to ${WECOM_WS_URL}`);
    const ws = new WebSocket(WECOM_WS_URL);
    this.activeWs = ws;

    ws.on('open', () => {
      log('info', 'WeChat Work WebSocket connected');
      this.reconnectAttempts = 0;
      this._sendSubscribe(ws, botId, secret);
    });

    ws.on('message', (raw: RawData) => this._handleMessage(raw));

    ws.on('close', () => {
      log('warn', 'WeChat Work WebSocket closed');
      this.activeWs = null;
      if (this.running) this._scheduleReconnect();
    });

    ws.on('error', (err) => {
      log('error', `WS error: ${err.message}`);
      // 'close' will fire after error and handle reconnect.
    });
  }

  private _scheduleReconnect(): void {
    this.reconnectAttempts++;
    const delay = Math.min(
      RECONNECT_BASE_MS * Math.pow(2, this.reconnectAttempts - 1),
      RECONNECT_MAX_MS,
    );
    log('info', `Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.running) this._connect();
    }, delay);
  }

  // ── aibot_subscribe handshake ────────────────────────────

  private _sendSubscribe(ws: WebSocket, botId: string, secret: string): void {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = Math.random().toString(36).slice(2, 18);
    const signature = crypto
      .createHash('sha1')
      .update([secret, timestamp, nonce].sort().join(''))
      .digest('hex');

    ws.send(
      JSON.stringify({
        cmd: 'aibot_subscribe',
        headers: { req_id: nextReqId(this.reqIdCounter) },
        body: { bot_id: botId, secret, nonce, signature, timestamp },
      }),
    );
  }

  // ── Inbound: aibot_msg_callback → NormalizedMessage ─────

  parseInbound(raw: unknown): NormalizedMessage | null {
    const frame = raw as {
      cmd?: string;
      body?: Record<string, unknown>;
    };
    if (frame?.cmd !== 'aibot_msg_callback' || !frame.body) return null;
    return this._normalizeMessage(frame.body);
  }

  private _handleMessage(raw: RawData): void {
    let frame: {
      cmd?: string;
      headers?: { req_id?: string };
      body?: Record<string, unknown>;
      errcode?: number;
      errmsg?: string;
    };
    try {
      frame = JSON.parse(raw.toString());
    } catch {
      return;
    }

    // 1) Inbound message
    if (frame.cmd === 'aibot_msg_callback' && frame.body) {
      // W3 hotfix — capture the inbound `headers.req_id` so we can
      // echo it on the outbound frame. WeChat Work rejects outbound
      // frames with fresh `req_id` values (errcode=846605); the
      // server validates against the id it originally assigned to
      // the inbound callback. v1 hotfix (26938d96) assumed the
      // server was permissive and never verified in production.
      const inboundReqId = frame.headers?.req_id;
      if (inboundReqId) {
        const convId =
          (frame.body.room_id as string) ||
          (frame.body.group_openid as string) ||
          ((frame.body.from as { userid?: string })?.userid ?? '');
        if (convId) {
          this.conversationReqIds.set(convId, inboundReqId);
        }
      }
      const msg = this._normalizeMessage(frame.body);
      if (msg) this.startOpts?.onMessage(msg);
      return;
    }

    // 2) ACK for a sendOneShot / sendStreamFrame (reqId match)
    const reqId = frame.headers?.req_id;
    if (reqId) {
      const cb = this.pendingAcks.get(reqId);
      if (cb) {
        this.pendingAcks.delete(reqId);
        if (frame.errcode === 0) {
          cb(true);
        } else {
          cb(false, frame.errcode, frame.errmsg);
        }
        return;
      }
    }

    // 3) Heartbeat / unknown cmd — silent
  }

  private _normalizeMessage(body: Record<string, unknown>): NormalizedMessage | null {
    const fromObj = body.from as { userid?: string } | undefined;
    const textObj = body.text as { content?: string } | undefined;
    const from = fromObj?.userid ?? (body.from_userid as string) ?? '';
    const content = textObj?.content ?? '';
    if (!from) return null;

    const roomId = (body.roomid as string) ?? (body.room_id as string) ?? '';
    const conversationId = roomId || from;
    const responseUrl = body.response_url as string | undefined;
    if (responseUrl && conversationId) {
      this.conversationResponseUrls.set(conversationId, responseUrl);
    }

    const chatType = ((body.chattype as string) ?? '') === 'single' ? 'direct' : 'group';

    return {
      id: (body.msgid as string) ?? `wxwork-${Date.now()}`,
      conversationId,
      senderId: from,
      content,
      chatType,
      timestamp: Number(body.create_time ?? Date.now()) * 1000,
      platform: 'wechat-work',
      mentionedSelf: chatType === 'group' ? (content.includes('@bot') || content.includes('@机器人')) : false,
      raw: body,
    };
  }

  // ── 1-shot send ─────────────────────────────────────────

  async sendOneShot(reply: NormalizedReply): Promise<SendResult> {
    // 1) response_url 1-shot (preferred when present)
    const url = this.conversationResponseUrls.get(reply.conversationId);
    if (url) {
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            msgtype: 'markdown',
            markdown: { content: reply.content },
          }),
        });
        const result = (await resp.json()) as { errcode: number; errmsg: string };
        if (result.errcode === 0) {
          return { ok: true, accepted: true };
        }
        return {
          ok: false,
          accepted: false,
          errcode: result.errcode,
          reason: `response_url ${result.errcode}: ${result.errmsg}`,
        };
      } catch (err) {
        // Fall through to WS — runtime will retry the whole thing.
        return {
          ok: false,
          accepted: false,
          reason: `response_url fetch: ${(err as Error).message}`,
        };
      }
    }

    // 2) WebSocket aibot_respond_msg (1-shot via WS, not stream)
    if (!this.activeWs || this.activeWs.readyState !== WebSocket.OPEN) {
      return { ok: false, accepted: false, reason: 'no active WS connection' };
    }
    return this._sendFrame(
      this.activeWs,
      reply.conversationId,
      {
        cmd: 'aibot_respond_msg',
        // req_id is injected by _sendFrame from
        // this.conversationReqIds (W3 hotfix #2 — echo the
        // inbound `headers.req_id`).
        headers: { req_id: '' },
        body: {
          msgtype: 'markdown',
          markdown: { content: reply.content },
        },
      },
      'reply',
    );
  }

  // ── Stream frame send ──────────────────────────────────

  async sendStreamFrame(frame: StreamFrame): Promise<SendResult> {
    if (!this.activeWs || this.activeWs.readyState !== WebSocket.OPEN) {
      return { ok: false, accepted: false, reason: 'no active WS connection' };
    }
    return this._sendFrame(
      this.activeWs,
      frame.conversationId,
      {
        cmd: 'aibot_respond_msg',
        // req_id is injected by _sendFrame from
        // this.conversationReqIds (W3 hotfix #2 — echo the
        // inbound `headers.req_id`).
        headers: { req_id: '' },
        body: {
          msgtype: 'stream',
          stream: {
            id: frame.streamId,
            finish: frame.finish,
            content: frame.content,
          },
        },
      },
      `stream ${frame.finish ? 'finish' : 'update'}`,
    );
  }

  // ── Shared: send a frame, register ack callback, 5 s timeout ─

  /**
   * Compute the outbound `req_id` for a conversation.
   *
   * WeChat Work validates the outbound `req_id` against ids it
   * generated for inbound `aibot_msg_callback` frames. Fresh
   * req_ids fail with errcode=846605 "invalid req_id". This
   * helper echoes the inbound `headers.req_id` (captured in
   * `_handleMessage`) when we have one; otherwise falls back to
   * a fresh id.
   */
  private _reqIdFor(conversationId: string): string {
    return this.conversationReqIds.get(conversationId) ?? nextReqId(this.reqIdCounter);
  }

  private _sendFrame(
    ws: WebSocket,
    conversationId: string,
    frame: unknown,
    label: string,
  ): Promise<SendResult> {
    // W3 hotfix #2 — overwrite the placeholder req_id with the
    // echoed value. Callers pass a literal `req_id: ''`; the
    // concrete value comes from this.conversationReqIds.
    const reqId = this._reqIdFor(conversationId);
    (frame as { headers: { req_id: string } }).headers.req_id = reqId;
    return new Promise<SendResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingAcks.delete(reqId);
        log('warn', `WS ${label} to ${conversationId} timed out (no ACK within ${ACK_TIMEOUT_MS}ms)`);
        resolve({ ok: false, accepted: false, reason: `ACK timeout after ${ACK_TIMEOUT_MS}ms` });
      }, ACK_TIMEOUT_MS);
      this.pendingAcks.set(reqId, (ok, errcode, errmsg) => {
        clearTimeout(timer);
        if (ok) {
          log('info', `WS ${label} to ${conversationId} delivered (req_id=${reqId})`);
          resolve({ ok: true, accepted: true });
        } else {
          log('warn', `WS ${label} to ${conversationId} failed (errcode=${errcode ?? '-'})`);
          resolve({ ok: false, accepted: false, errcode, reason: errmsg });
        }
      });
      try {
        log('info', `Sending WS ${label} to ${conversationId} (req_id=${reqId})`);
        ws.send(JSON.stringify(frame));
      } catch (err) {
        clearTimeout(timer);
        this.pendingAcks.delete(reqId);
        resolve({ ok: false, accepted: false, reason: `ws.send threw: ${(err as Error).message}` });
      }
    });
  }

}

/** Default export — the v1 sidecar's `index.ts` loader does
 *  `mod.default as PlatformAdapter`, so we expose a pre-constructed
 *  singleton. Per-adapter state (WS, pendingAcks, ...) lives on the
 *  instance, and one sidecar process runs one platform, so a
 *  singleton is the right granularity. */
const defaultAdapter = new WechatWorkAdapter();
export default defaultAdapter;

// Exported for unit tests (W3 regression guard — see
// `src/core/__tests__/wechat-work-reqid.test.ts`).
// Placed after the class declaration because TS2449 forbids
// forward references inside a `const` initializer.
export const __testing = { nextReqId, WechatWorkAdapter };
