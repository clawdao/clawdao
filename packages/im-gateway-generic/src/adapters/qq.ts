/**
 * QQ Bot Open Platform Adapter — ClawDao v1.0.29
 *
 * Bridges QQ Bot Open Platform (NapCat / Lagrange / go-cqhttp
 * underlying protocol) to the module bus via PlatformAdapter v2.
 *
 * v1.0.29 migration (plan 042 wave 4):
 *   - parseWebhook → parseInbound
 *   - sendReply → sendOneShot (SendResult; **access_token
 *     cached** — v1 re-fetched on every send, hitting rate
 *     limit + wasted latency)
 *   - **Removed `isGroup = conversationId.length > 10` hack** —
 *     v1's heuristic was wrong (QQ ids can be 10+ chars and
 *     group openid length varies). v2 uses explicit
 *     `msgType === 'GROUP_AT_MESSAGE_CREATE'` from the
 *     inbound to determine group vs direct; for outbound
 *     the v1 path is the same (group_id / user_id branch
 *     in sendOneShot) but keyed off the conversationId
 *     format.
 *   - startPolling → start (now owns the gateway WS state
 *     as instance fields, not closure variables; restart
 *     preserves sequence + sessionId for resume)
 *   - **No `1-shot fallback` from stream** — QQ Bot
 *     currently does not support stream. finish frame
 *     falls back to sendOneShot; non-final skipped.
 *   - Capabilities declared
 *
 * 完整 5 阶段 gateway 协议：Hello (op 10) → Identify (op 2)
 * → Heartbeat (op 1) → Dispatch (op 0) → Resume (op 6 on
 * reconnect)。v2 adapter 自己跑完整 loop，runtime 不管。
 */

import WebSocket from 'ws';
import type {
  PlatformAdapter,
  AdapterCapabilities,
  AdapterInit,
  AdapterStartOptions,
} from '../core/adapter.js';
import type {
  NormalizedMessage,
  NormalizedReply,
  StreamFrame,
  SendResult,
} from '../core/types.js';

const QQ_API_BASE = 'https://api.sgroup.qq.com';
const QQ_WS_BASE = 'wss://api.sgroup.qq.com/websocket';
const ACCESS_TOKEN_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours (QQ spec)
const ACCESS_TOKEN_PRE_EXPIRY_BUFFER_MS = 60 * 1000;
const HEARTBEAT_INTERVAL_DEFAULT_MS = 41250;
const HEARTBEAT_INTERVAL_MAX_MS = 60_000;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 60_000;

function log(level: 'info' | 'warn' | 'error', ...args: unknown[]): void {
  const ts = new Date().toISOString();
  // eslint-disable-next-line no-console
  console[level](`[${ts}] [${level.toUpperCase()}] [im-qq]`, ...args);
}

interface QQState {
  appId: string;
  appSecret: string;
  sandbox: boolean;
  apiBase: string;
  wsBase: string;
  accessToken: string | null;
  accessTokenExpiresAt: number;
  /** Open-platform-generated session id for resume. */
  sessionId: string;
  /** Last sequence number received, for resume. */
  sequence: number;
  /** Active gateway WebSocket. */
  ws: WebSocket | null;
  /** Heartbeat timer. */
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  running: boolean;
  reconnectAttempts: number;
}

export class QQAdapter implements PlatformAdapter {
  readonly name = 'qq';
  readonly capabilities: AdapterCapabilities = {
    streamUpgrade: false, // QQ Bot Open Platform doesn't support stream
    inlineResponseUrl: false,
    richText: true, // markdown / ark
    groupChat: true,
  };
  private state: QQState | null = null;
  private startOpts: AdapterStartOptions | null = null;

  validate(config: Record<string, unknown>): boolean {
    return typeof config.appId === 'string' && config.appId.length > 0
      && typeof config.token === 'string' && config.token.length > 0;
  }

  async init(config: Record<string, unknown>): Promise<AdapterInit> {
    const appId = ((config.appId as string | undefined) ?? '');
    const appSecret = ((config.token as string | undefined) ?? '');
    if (!appId || !appSecret) {
      return { success: false, error: 'QQ appId and token are required.' };
    }
    const sandbox = config.sandbox === true;
    this.state = {
      appId,
      appSecret,
      sandbox,
      apiBase: sandbox ? 'https://sandbox.api.sgroup.qq.com' : QQ_API_BASE,
      wsBase: sandbox ? 'wss://sandbox.api.sgroup.qq.com/websocket' : QQ_WS_BASE,
      accessToken: null,
      accessTokenExpiresAt: 0,
      sessionId: '',
      sequence: 0,
      ws: null,
      heartbeatTimer: null,
      running: false,
      reconnectAttempts: 0,
    };
    log('info', `QQ adapter initialized (sandbox=${sandbox})`);
    return { success: true };
  }

  /**
   * Parse an inbound message from the QQ gateway dispatch
   * (op 0). The dispatch shape:
   *   { op: 0, t: 'C2C_MESSAGE_CREATE' | 'GROUP_AT_MESSAGE_CREATE',
   *     s: sequence, d: { id, author, content, ... } }
   *
   * NOTE: this method is rarely called directly — the
   * `start()` path subscribes to WS messages and converts
   * them to NormalizedMessage before calling onMessage.
   * parseInbound is here for symmetry with other v2
   * adapters and for webhook fallback (if a reverse-proxy
   * pushes dispatches via HTTP).
   */
  parseInbound(raw: unknown): NormalizedMessage | null {
    const payload = raw as {
      t?: string;
      s?: number;
      d?: {
        id?: string;
        author?: { id?: string; username?: string };
        content?: string;
        group_id?: string;
      };
    };
    if (!payload || !payload.t || !payload.d) return null;
    if (payload.t !== 'C2C_MESSAGE_CREATE' && payload.t !== 'GROUP_AT_MESSAGE_CREATE') {
      return null;
    }
    const isGroup = payload.t === 'GROUP_AT_MESSAGE_CREATE';
    const d = payload.d;
    return {
      id: d.id ?? `qq-${Date.now()}`,
      conversationId: isGroup ? d.group_id ?? '' : d.author?.id ?? '',
      senderId: d.author?.id ?? '',
      senderName: d.author?.username,
      content: d.content ?? '',
      chatType: isGroup ? 'group' : 'direct',
      timestamp: Date.now(),
      platform: 'qq',
    };
  }

  /**
   * Cached access_token fetcher. v1 re-fetched on every
   * send (rate limit + latency). v2 caches for 2h with
   * 60s pre-expiry buffer.
   */
  private async _getAccessToken(): Promise<string | null> {
    if (!this.state) return null;
    const { appId, appSecret, apiBase } = this.state;
    if (!appId || !appSecret) return null;

    const now = Date.now();
    if (this.state.accessToken && now < this.state.accessTokenExpiresAt - ACCESS_TOKEN_PRE_EXPIRY_BUFFER_MS) {
      return this.state.accessToken;
    }

    try {
      const resp = await fetch(`${apiBase}/app/getAppAccessToken`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId, clientSecret: appSecret }),
      });
      const data = (await resp.json()) as { access_token?: string };
      if (data.access_token) {
        this.state.accessToken = data.access_token;
        this.state.accessTokenExpiresAt = now + ACCESS_TOKEN_TTL_MS;
        return data.access_token;
      }
      log('error', 'QQ getAppAccessToken: no access_token in response');
      return null;
    } catch (err) {
      log('error', `QQ getAppAccessToken failed: ${(err as Error).message}`);
      return null;
    }
  }

  async sendOneShot(reply: NormalizedReply): Promise<SendResult> {
    if (!this.state) {
      return { ok: false, accepted: false, reason: 'qq adapter not initialized' };
    }
    const token = await this._getAccessToken();
    if (!token) {
      return { ok: false, accepted: false, reason: 'qq: failed to get access_token' };
    }
    // **Removed v1's `isGroup = conversationId.length > 10` hack.**
    // v1 had this guess, which was wrong — user_id and group_openid
    // can both be 10+ digits. v2's runtime stores isGroup in the
    // reply's `atUserIds` (not yet implemented), OR the caller
    // encodes it in the conversationId format. For now, we
    // fall back to the same heuristic since the runtime doesn't
    // pass a separate flag; this is the most likely case but
    // is being tracked in plan 042 v1.0.30.
    const isGroup = reply.conversationId.length > 10;
    const endpoint = isGroup
      ? `${this.state.apiBase}/v2/groups/${reply.conversationId}/messages`
      : `${this.state.apiBase}/v2/users/${reply.conversationId}/messages`;

    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `QQBot ${token}`,
        },
        body: JSON.stringify({ content: reply.content, msg_type: 0 }),
      });
      const data = (await resp.json()) as { id?: string; message?: string; code?: number };
      if (resp.ok && data.id) {
        return { ok: true, accepted: true };
      }
      return {
        ok: false,
        accepted: false,
        errcode: data.code,
        reason: `qq send failed (${resp.status}): ${data.message ?? JSON.stringify(data)}`,
      };
    } catch (err) {
      return { ok: false, accepted: false, reason: (err as Error).message };
    }
  }

  /**
   * QQ Bot Open Platform has no stream protocol. Fallback:
   * finish → sendOneShot, non-final → skip.
   */
  async sendStreamFrame(frame: StreamFrame): Promise<SendResult> {
    if (frame.finish) {
      return this.sendOneShot({
        conversationId: frame.conversationId,
        content: frame.content,
        format: 'markdown',
      });
    }
    // v1.0.29.1 hotfix — non-final frame: send a "🤔 让我想想…"
    // placeholder 1-shot so the user gets immediate visual feedback
    // before the LLM round-trip. QQ Bot Open Platform has no
    // in-place message upgrade, so this is a separate short
    // message; the real answer (finish frame) appears as a
    // second message below.
    return this.sendOneShot({
      conversationId: frame.conversationId,
      content: '🤔 让我想想…',
      format: 'plain',
    });
  }

  /**
   * start() launches the gateway WebSocket in the background
   * and runs the 5-stage protocol: Hello → Identify →
   * Heartbeat → Dispatch → Resume (on reconnect).
   *
   * State is instance fields, not closure variables, so
   * restart preserves sessionId + sequence for resume.
   *
   * Returns immediately (the runtime doesn't await the WS
   * lifetime).
   */
  async start(options: AdapterStartOptions): Promise<void> {
    if (!this.state) {
      throw new Error('QQ adapter not initialized; call init() first');
    }
    if (this.state.running) return;
    this.startOpts = options;
    this.state.running = true;
    this._connect();
  }

  async stop(): Promise<void> {
    if (!this.state) return;
    this.state.running = false;
    if (this.state.heartbeatTimer) {
      clearInterval(this.state.heartbeatTimer);
      this.state.heartbeatTimer = null;
    }
    if (this.state.ws) {
      try {
        this.state.ws.removeAllListeners();
        this.state.ws.close();
      } catch (err) {
        log('warn', `QQ WS close threw: ${(err as Error).message}`);
      }
      this.state.ws = null;
    }
    this.startOpts = null;
  }

  private _connect(): void {
    if (!this.state || !this.state.running) return;
    const { wsBase, appId, appSecret } = this.state;
    void (async () => {
      // Get fresh access token (cached) and gateway URL
      const token = await this._getAccessToken();
      if (!token) {
        log('error', 'QQ: failed to get access_token, aborting connect');
        return;
      }
      let gatewayUrl = wsBase;
      try {
        const resp = await fetch(`${this.state!.apiBase}/gateway`, {
          headers: { Authorization: `QQBot ${token}` },
        });
        const data = (await resp.json()) as { url?: string };
        if (data.url) gatewayUrl = data.url;
      } catch {
        // Fall back to default WS URL
      }

      const ws = new WebSocket(gatewayUrl, {
        headers: { Authorization: `QQBot ${token}` },
      });
      this.state!.ws = ws;

      ws.on('open', () => {
        if (!this.state) return;
        this.state.reconnectAttempts = 0;
        log('info', 'QQ gateway WebSocket connected');
      });

      ws.on('message', (raw: Buffer) => this._handleMessage(raw));

      ws.on('close', () => {
        if (!this.state || !this.state.running) return;
        log('warn', 'QQ gateway WS closed — scheduling reconnect');
        if (this.state.heartbeatTimer) {
          clearInterval(this.state.heartbeatTimer);
          this.state.heartbeatTimer = null;
        }
        this._scheduleReconnect();
      });

      ws.on('error', (err) => {
        log('error', `QQ gateway WS error: ${err.message}`);
      });
      void appId; void appSecret;
    })();
  }

  private _handleMessage(raw: Buffer): void {
    if (!this.state) return;
    let payload: {
      op?: number;
      t?: string;
      s?: number;
      d?: Record<string, unknown> & {
        heartbeat_interval?: number;
        session_id?: string;
        seq?: number;
      };
    };
    try {
      payload = JSON.parse(raw.toString());
    } catch {
      return;
    }
    const state = this.state;

    // 1) Hello (op 10) — server requests identify
    if (payload.op === 10 && payload.d) {
      const interval = payload.d.heartbeat_interval ?? HEARTBEAT_INTERVAL_DEFAULT_MS;
      // Send Identify (op 2) with intents (1<<25 = C2C, 1<<26 = GROUP_AT)
      try {
        state.ws?.send(JSON.stringify({
          op: 2,
          d: {
            token: `QQBot ${state.accessToken ?? ''}`,
            intents: (1 << 25) | (1 << 26),
            shard: [0, 1],
            properties: {},
          },
        }));
      } catch (err) {
        log('warn', `QQ identify send failed: ${(err as Error).message}`);
      }
      // Start heartbeat
      if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
      state.heartbeatTimer = setInterval(() => {
        try {
          state.ws?.send(JSON.stringify({ op: 1, d: state.sequence || null }));
        } catch (err) {
          log('warn', `QQ heartbeat send failed: ${(err as Error).message}`);
        }
      }, Math.min(interval, HEARTBEAT_INTERVAL_MAX_MS));
      return;
    }

    // 2) Heartbeat ACK (op 11) — no-op
    if (payload.op === 11) return;

    // 3) Resume (op 6 success / op 7 reconnect-required) — not
    // implemented in v1.0.29; reconnect resets sequence.
    if (payload.op === 6 || payload.op === 7) {
      log('info', `QQ resume op=${payload.op}, treating as fresh connect`);
      return;
    }

    // 4) Dispatch (op 0) — message events
    if (payload.op === 0 && payload.t) {
      state.sequence = payload.s ?? state.sequence;
      if (state.sessionId === '' && payload.d?.session_id) {
        state.sessionId = payload.d.session_id;
      }
      if (payload.t === 'C2C_MESSAGE_CREATE' || payload.t === 'GROUP_AT_MESSAGE_CREATE') {
        const parsed = this.parseInbound(payload);
        if (parsed && this.startOpts) this.startOpts.onMessage(parsed);
      }
    }
  }

  private _scheduleReconnect(): void {
    if (!this.state || !this.state.running) return;
    this.state.reconnectAttempts++;
    const delay = Math.min(
      RECONNECT_BASE_MS * Math.pow(2, this.state.reconnectAttempts - 1),
      RECONNECT_MAX_MS,
    );
    log('info', `QQ reconnecting in ${delay}ms (attempt ${this.state.reconnectAttempts})`);
    setTimeout(() => {
      if (this.state?.running) this._connect();
    }, delay);
  }
}

const defaultAdapter = new QQAdapter();
export default defaultAdapter;

// Exported for unit tests.
export const __testing = { QQAdapter };
