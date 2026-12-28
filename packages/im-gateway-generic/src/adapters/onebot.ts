/**
 * OneBot v11 Adapter — ClawDao v1.0.29
 *
 * Bridges OneBot v11 (NapCat / Lagrange / go-cqhttp) to the
 * module bus via PlatformAdapter v2.
 *
 * v1.0.29 migration (plan 042 wave 2):
 *   - parseWebhook → parseInbound (returns null — OneBot is
 *     WS-only, inbound flows through start() → onMessage)
 *   - startPolling → start (now owns the WS server / client
 *     lifecycle as instance fields, not closure variables)
 *   - sendReply → sendOneShot (SendResult return; preserves
 *     the `activeClient` last-write-wins behavior for
 *     multi-bot deployments)
 *   - **Added accessToken verification** for reverse mode
 *     (`verifyClient` option on WebSocketServer — v1 had
 *     the field but never actually verified, so anyone
 *     could connect and impersonate OneBot clients)
 *   - **Started in fire-and-forget pattern** — start() returns
 *     immediately after WSS is bound (the runtime doesn't
 *     await polling completion); v1's startPolling awaited the
 *     listening event and returned the cleanup function, but
 *     the runtime's `core.start()` would have hung if we
 *     awaited the full WS server lifetime.
 *   - Capabilities declared
 *
 * OneBot 协议分两模式：
 *   - reverse (default): sidecar 启 WebSocketServer，NapCat /
 *     Lagrange / go-cqhttp 主动连进来
 *   - forward: sidecar 主动 WebSocket 连 OneBot server
 */

import { WebSocketServer, WebSocket } from 'ws';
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

/** Decode CQ code entities (e.g. `&#44;` → `,`). */
function decodeCQ(s: string): string {
  return s
    .replace(/&#44;/g, ',')
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
    .replace(/&amp;/g, '&');
}

/** Extract plain text from CQ code mixed message. */
function extractText(
  message: string | Array<{ type: string; data?: Record<string, string> }>,
): string {
  if (typeof message === 'string') {
    return decodeCQ(message.replace(/\[CQ:[^\]]+\]/g, '')).trim();
  }
  if (Array.isArray(message)) {
    return message
      .filter((seg) => seg.type === 'text')
      .map((seg) => seg.data?.text || '')
      .join('')
      .trim();
  }
  return '';
}

function log(level: 'info' | 'warn' | 'error', ...args: unknown[]): void {
  const ts = new Date().toISOString();
  // eslint-disable-next-line no-console
  console[level](`[${ts}] [${level.toUpperCase()}] [im-onebot]`, ...args);
}

interface OneBotState {
  wsUrl: string;
  mode: 'reverse' | 'forward';
  accessToken: string;
  /** Last-connected client (reverse) or persistent WS (forward). */
  activeClient: WebSocket | null;
  /** WS server (reverse mode only). */
  wss: WebSocketServer | null;
  /** Persistent WS (forward mode only). */
  forwardWs: WebSocket | null;
  running: boolean;
}

export class OneBotAdapter implements PlatformAdapter {
  readonly name = 'onebot';
  readonly capabilities: AdapterCapabilities = {
    streamUpgrade: false,
    inlineResponseUrl: false,
    richText: false, // OneBot uses CQ codes (mixed text + segments)
    groupChat: true,
  };
  private state: OneBotState | null = null;
  private startOpts: AdapterStartOptions | null = null;

  validate(config: Record<string, unknown>): boolean {
    const mode = (config.mode as string) || 'reverse';
    if (mode !== 'reverse' && mode !== 'forward') return false;
    const wsUrl = config.wsUrl as string | undefined;
    return typeof wsUrl === 'string' && wsUrl.length > 0;
  }

  async init(config: Record<string, unknown>): Promise<AdapterInit> {
    const wsUrl = ((config.wsUrl as string | undefined) ?? 'ws://127.0.0.1:6700');
    const mode = ((config.mode as string) === 'forward' ? 'forward' : 'reverse') as 'reverse' | 'forward';
    const accessToken = (config.accessToken as string | undefined) ?? '';
    // Note: state.activeClient / wss / forwardWs are initialized
    // lazily in start() — they require async resources.
    this.state = {
      wsUrl,
      mode,
      accessToken,
      activeClient: null,
      wss: null,
      forwardWs: null,
      running: false,
    };
    log('info', `OneBot adapter initialized (mode=${mode}, wsUrl=${wsUrl}, token ${accessToken ? 'set' : 'MISSING'})`);
    return { success: true };
  }

  /**
   * OneBot is WS-only. Inbound messages flow through
   * `start()` → `options.onMessage` directly. Returns null
   * (the v2 interface still has the method for symmetry).
   */
  parseInbound(_raw: unknown): NormalizedMessage | null {
    return null;
  }

  async sendOneShot(reply: NormalizedReply): Promise<SendResult> {
    if (!this.state) {
      return { ok: false, accepted: false, reason: 'onebot adapter not initialized' };
    }
    const { activeClient, mode } = this.state;
    if (!activeClient || activeClient.readyState !== WebSocket.OPEN) {
      return {
        ok: false,
        accepted: false,
        reason: `onebot ${mode} mode: no client connected (reconnecting?)`,
      };
    }
    try {
      const isGroup = reply.conversationId.startsWith('g_');
      const realId = isGroup ? reply.conversationId.slice(2) : reply.conversationId;
      activeClient.send(
        JSON.stringify({
          action: 'send_msg',
          params: {
            message_type: isGroup ? 'group' : 'private',
            [isGroup ? 'group_id' : 'user_id']: realId,
            message: [{ type: 'text', data: { text: reply.content } }],
          },
        }),
      );
      return { ok: true, accepted: true };
    } catch (err) {
      return { ok: false, accepted: false, reason: (err as Error).message };
    }
  }

  /**
   * OneBot has no stream protocol. Fallback: finish → sendOneShot,
   * non-final → skip.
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
    // before the LLM round-trip. OneBot v11 has no in-place message
    // upgrade, so this is a separate short message; the real
    // answer (finish frame) appears as a second message below.
    return this.sendOneShot({
      conversationId: frame.conversationId,
      content: '🤔 让我想想…',
      format: 'plain',
    });
  }

  /**
   * start() launches the WS server (reverse) or WS client
   * (forward) in the background. Returns immediately (the
   * runtime doesn't await the WS lifetime).
   *
   * accessToken verification (reverse mode): if the operator
   * configured an accessToken, the WebSocketServer's
   * `verifyClient` is set to check the
   * `Authorization: Bearer <token>` header on the upgrade
   * request. Unauthorized clients are rejected with 401.
   * (v1 was missing this — anyone could connect.)
   */
  async start(options: AdapterStartOptions): Promise<void> {
    if (!this.state) {
      throw new Error('OneBot adapter not initialized; call init() first');
    }
    if (this.state.running) return;
    this.startOpts = options;
    this.state.running = true;
    this.state.activeClient = null;

    if (this.state.mode === 'reverse') {
      this._startReverseServer();
    } else {
      this._startForwardClient();
    }
  }

  async stop(): Promise<void> {
    if (!this.state) return;
    this.state.running = false;
    if (this.state.wss) {
      try {
        await new Promise<void>((resolve) => {
          this.state!.wss!.close(() => resolve());
        });
      } catch (err) {
        log('warn', `OneBot WSS close threw: ${(err as Error).message}`);
      }
      this.state.wss = null;
    }
    if (this.state.forwardWs) {
      try {
        this.state.forwardWs.close();
      } catch (err) {
        log('warn', `OneBot forward WS close threw: ${(err as Error).message}`);
      }
      this.state.forwardWs = null;
    }
    this.state.activeClient = null;
    this.startOpts = null;
  }

  private _startReverseServer(): void {
    if (!this.state) return;
    const url = new URL(this.state.wsUrl);
    const port = parseInt(url.port) || 6700;
    const host = url.hostname || '0.0.0.0';
    const path = url.pathname || '/onebot';

    // accessToken verification (security debt fix — v1 had
    // the field but never used it for verifyClient).
    const verifyClient = (info: { req: { headers: Record<string, string | string[]> } }, cb: (verified: boolean, code?: number, message?: string) => void) => {
      if (!this.state?.accessToken) {
        // No token configured — accept all clients (legacy
        // behavior; log a warning so operators know).
        log('warn', 'OneBot reverse mode: accessToken not configured — accepting all connections (security debt)');
        cb(true);
        return;
      }
      const auth = info.req.headers['authorization'];
      const expected = `Bearer ${this.state.accessToken}`;
      if (auth === expected) {
        cb(true);
      } else {
        log('warn', `OneBot reverse mode: client failed auth (got: ${auth ? 'present' : 'missing'})`);
        cb(false, 401, 'Unauthorized');
      }
    };

    this.state.wss = new WebSocketServer({
      host,
      port,
      path,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      verifyClient: this.state.accessToken ? (verifyClient as any) : undefined,
    });

    this.state.wss.on('listening', () => {
      log('info', `OneBot reverse WS server listening on ${host}:${port}${path}`);
    });

    this.state.wss.on('error', (err) => {
      log('error', 'OneBot WS server error:', err.message);
    });

    this.state.wss.on('connection', (ws) => {
      log('info', 'OneBot client connected (reverse mode)');
      this._attachClient(ws);
    });
  }

  private _startForwardClient(): void {
    if (!this.state) return;
    const ws = this.state.accessToken
      ? new WebSocket(this.state.wsUrl, {
          headers: { Authorization: `Bearer ${this.state.accessToken}` },
        })
      : new WebSocket(this.state.wsUrl);
    this.state.forwardWs = ws;
    this.state.activeClient = ws;

    ws.on('open', () => {
      log('info', 'OneBot forward WS connected');
    });

    ws.on('close', () => {
      log('warn', 'OneBot forward WS closed');
      if (this.state?.activeClient === ws) this.state.activeClient = null;
    });

    ws.on('error', (err) => {
      log('error', 'OneBot forward WS error:', err.message);
    });

    this._attachClient(ws);
  }

  /**
   * Attach a OneBot message dispatcher to a WebSocket. Used by
   * both reverse and forward modes. The `activeClient` field
   * tracks the most recently connected client (last-write-wins
   * — multi-bot deployments are not officially supported by
   * OneBot, but if multiple bots connect we just talk to the
   * latest one).
   */
  private _attachClient(ws: WebSocket): void {
    if (!this.state) return;
    this.state.activeClient = ws;

    ws.on('message', (rawData: Buffer) => {
      try {
        const payload = JSON.parse(rawData.toString()) as {
          post_type?: string;
          message_type?: string;
          user_id?: number;
          group_id?: number;
          message_id?: number;
          message?: string | Array<{ type: string; data?: Record<string, string> }>;
          sender?: { user_id?: number; nickname?: string };
          time?: number;
        };
        if (payload.post_type !== 'message') return;
        const isGroup = payload.message_type === 'group';
        const content = extractText(payload.message || '');
        if (!content) return;
        if (this.startOpts) {
          this.startOpts.onMessage({
            id: String(payload.message_id ?? Date.now()),
            conversationId: isGroup ? `g_${payload.group_id}` : String(payload.user_id ?? ''),
            senderId: String(payload.sender?.user_id ?? payload.user_id ?? ''),
            senderName: payload.sender?.nickname,
            content,
            chatType: isGroup ? 'group' : 'direct',
            timestamp: (payload.time ?? Date.now()) * 1000,
            platform: 'onebot',
          });
        }
      } catch (err) {
        log('error', 'OneBot message parse error:', (err as Error).message);
      }
    });

    ws.on('close', () => {
      log('warn', 'OneBot client disconnected');
      if (this.state?.activeClient === ws) this.state.activeClient = null;
    });

    ws.on('error', (err) => {
      log('error', 'OneBot client error:', err.message);
    });
  }
}

const defaultAdapter = new OneBotAdapter();
export default defaultAdapter;

// Exported for unit tests (see `src/core/__tests__/onebot-v2.test.ts`).
export const __testing = { OneBotAdapter };
