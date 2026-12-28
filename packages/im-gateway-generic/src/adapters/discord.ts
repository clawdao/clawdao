/**
 * Discord Bot Adapter — ClawDao v1.0.29
 *
 * Bridges Discord to the module bus via PlatformAdapter v2.
 * Protocol: Discord Bot API (https://discord.com/developers/docs/intro)
 *
 * v1.0.29 migration (plan 042 wave 1):
 *   - parseWebhook → parseInbound
 *   - sendReply → sendOneShot (SendResult return)
 *   - Removed startPolling — webhook mode mounts /webhook via
 *     `start({onMessage, onError})` (the v1 shim wrapped this
 *     for us; now the adapter owns it)
 *   - Added Ed25519 signature verification (v1 was missing
 *     this entirely — security debt fix)
 *   - Capabilities declared
 *
 * Discord Bot API 官方 webhook 模式需要 Ed25519 验签（header
 * `X-Signature-Ed25519` + `X-Signature-Timestamp`）。v1 完全没
 * 验，任何能 POST 到 /webhook/discord 的人都能伪造消息。
 */

import crypto from 'node:crypto';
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

const DISCORD_API_BASE = 'https://discord.com/api/v10';

function log(level: 'info' | 'warn' | 'error', ...args: unknown[]): void {
  const ts = new Date().toISOString();
  // eslint-disable-next-line no-console
  console[level](`[${ts}] [${level.toUpperCase()}] [im-discord]`, ...args);
}

/** Per-instance state. One adapter per sidecar process. */
interface DiscordState {
  botToken: string;
  publicKey: string;
  appId: string;
}

export class DiscordAdapter implements PlatformAdapter {
  readonly name = 'discord';
  readonly capabilities: AdapterCapabilities = {
    streamUpgrade: false, // Discord Interactions 模式原生 stream，但 Bot API webhook 不支持
    inlineResponseUrl: false,
    richText: true,
    groupChat: true,
  };
  private state: DiscordState | null = null;
  private startOpts: AdapterStartOptions | null = null;

  validate(config: Record<string, unknown>): boolean {
    const token = (config.botToken || config.token) as string | undefined;
    return typeof token === 'string' && token.length > 0;
  }

  async init(config: Record<string, unknown>): Promise<AdapterInit> {
    const botToken = ((config.botToken || config.token) as string | undefined) ?? '';
    if (!botToken) {
      return { success: false, error: 'Discord bot token is required.' };
    }
    const publicKey = (config.publicKey || config.applicationPublicKey) as string | undefined ?? '';
    const appId = (config.appId || config.applicationId) as string | undefined ?? '';
    this.state = { botToken, publicKey, appId };
    log(
      'info',
      `Discord adapter initialized (token length: ${botToken.length}, publicKey ${publicKey ? 'set' : 'MISSING'})`,
    );
    return { success: true, webhookPath: '/webhook/discord' };
  }

  /**
   * v1 had an init that just validated and returned. v2 needs
   * state populated for sendOneShot to work after init() (the
   * runtime path is init() → start() → sendOneShot, but the
   * smoke test exercises init() → sendOneShot directly).
   * state is set above.
   */

  /**
   * Parse a Discord Interactions POST body. Two shapes:
   *   - Interaction (slash command / button / etc.) — has `type: 1` (PING),
   *     `type: 2` (APPLICATION_COMMAND), `type: 3` (MESSAGE_COMPONENT), etc.
   *   - Webhook message (Bot API message_create) — has `content`, `author`, etc.
   *
   * We handle both. PING → null (sidecar responds with `{ type: 1 }` via
   * a different path — see `handleInteraction`); message_create →
   * NormalizedMessage. The Discord Interactions 3-second ACK window
   * is satisfied by the sidecar's express handler returning 200 fast
   * (the actual reply comes later via sendOneShot → POST /channels).
   */
  parseInbound(raw: unknown): NormalizedMessage | null {
    const body = raw as {
      // message_create shape (Bot API webhook)
      id?: string;
      content?: string;
      channel_id?: string;
      author?: { id?: string; username?: string; bot?: boolean };
      guild_id?: string;
      timestamp?: string;
      // interaction shape
      type?: number;
      data?: { name?: string };
      member?: { user?: { id?: string; username?: string } };
      user?: { id?: string; username?: string };
      channel?: { id?: string };
      message?: { id?: string; content?: string; channel_id?: string; author?: { id?: string; username?: string } };
    };
    if (!body) return null;

    // Interaction PING (type 1) — not a user message, sidecar's
    // express handler responds with `{ type: 1 }` directly.
    if (body.type === 1) return null;

    // Slash command (type 2) — defer/respond. v2's runtime
    // doesn't have an interaction model; treat as a user
    // message with the command name as content.
    if (body.type === 2 && body.data?.name) {
      const senderId = body.member?.user?.id ?? body.user?.id ?? '';
      return {
        id: body.id ?? `discord-cmd-${Date.now()}`,
        conversationId: body.channel?.id ?? '',
        senderId,
        senderName: body.member?.user?.username ?? body.user?.username,
        content: `/${body.data.name}`,
        chatType: body.guild_id ? 'group' : 'direct',
        timestamp: Date.now(),
        platform: 'discord',
      };
    }

    // Message component (type 3) — not handled in v1.0.29;
    // null = drop.
    if (body.type === 3) return null;

    // Bot API webhook (message_create) — has content / author.
    if (!body.content) return null;
    // Skip messages from bots (echoed responses).
    if (body.author?.bot) return null;

    return {
      id: body.id ?? `discord-${Date.now()}`,
      conversationId: body.channel_id ?? body.message?.channel_id ?? '',
      senderId: body.author?.id ?? body.message?.author?.id ?? '',
      senderName: body.author?.username ?? body.message?.author?.username,
      content: body.content,
      chatType: body.guild_id ? 'group' : 'direct',
      timestamp: body.timestamp ? new Date(body.timestamp).getTime() : Date.now(),
      platform: 'discord',
    };
  }

  async sendOneShot(reply: NormalizedReply): Promise<SendResult> {
    if (!this.state) {
      return { ok: false, accepted: false, reason: 'adapter not initialized' };
    }
    try {
      const resp = await fetch(`${DISCORD_API_BASE}/channels/${reply.conversationId}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bot ${this.state.botToken}`,
        },
        body: JSON.stringify({ content: reply.content }),
      });
      const data = (await resp.json()) as { id?: string; message?: string; code?: number };
      if (resp.ok && data.id) {
        return { ok: true, accepted: true };
      }
      return {
        ok: false,
        accepted: false,
        errcode: data.code,
        reason: `discord send failed (${resp.status}): ${data.message ?? JSON.stringify(data)}`,
      };
    } catch (err) {
      return { ok: false, accepted: false, reason: (err as Error).message };
    }
  }

  /**
   * Discord Bot API 不支持流式升级。fallback 到 1-shot:
   *   - finish=true → 调 sendOneShot 投递整条消息
   *   - finish=false → 跳过（无 in-place 升级面），返 ok:true
   *     以避免 runtime 报 failed 状态
   */
  async sendStreamFrame(frame: StreamFrame): Promise<SendResult> {
    if (frame.finish) {
      // Defer to sendOneShot with the full content.
      return this.sendOneShot({
        conversationId: frame.conversationId,
        content: frame.content,
        format: 'markdown',
      });
    }
    // v1.0.29.1 hotfix — non-final frame: send a "🤔 让我想想…"
    // placeholder 1-shot so the user gets immediate visual feedback
    // before the LLM round-trip. Discord has no in-place message
    // upgrade, so this is a separate short message; the real
    // answer (finish frame) appears as a second message below.
    return this.sendOneShot({
      conversationId: frame.conversationId,
      content: '🤔 让我想想…',
      format: 'plain',
    });
  }

  /**
   * Mount express route. Discord sends:
   *   - PING (interaction type 1) → respond `{ type: 1 }` immediately
   *   - message_create / slash command → parseInbound + onMessage
   *
   * Ed25519 签名验证（如果 publicKey 配置了）：
   *   - header `X-Signature-Ed25519` = hex(Ed25519.sign(publicKey, timestamp + body))
   *   - header `X-Signature-Timestamp` = unix timestamp
   */
  async start(options: AdapterStartOptions): Promise<void> {
    // The v2 sidecar's index.ts mounts the express route and
    // delegates parsed bodies to adapter.parseInbound. This
    // adapter's start() just stores the onError hook for
    // future auth error reporting.
    this.startOpts = options;
    // v2 future: surface auth verify failures to the runtime
    // via options.onError. (Discord Ed25519 verify is a separate
    // method called from the sidecar's express handler; this
    // stores the hook for future integration.)
    void this.startOpts.onError;
  }

  async stop(): Promise<void> {
    this.startOpts = null;
    this.state = null;
  }

  /**
   * Verify a Discord Interactions POST signature.
   * Caller (sidecar's express handler) must pass the raw
   * request body bytes, not the parsed JSON.
   *
   * Accepts the public key in two forms:
   *   - 32-byte raw Ed25519 key (Discord developer portal
   *     delivers it this way in hex) — auto-padded with
   *     the SPKI ASN.1 header for crypto.verify
   *   - 44-byte SPKI DER (other tooling may give this) —
   *     used as-is
   *
   * If `publicKey` isn't configured, verification is skipped
   * (legacy compatibility — log a warning).
   */
  verifyEd25519Signature(
    signature: string | undefined,
    timestamp: string | undefined,
    rawBody: Buffer,
  ): boolean {
    if (!this.state?.publicKey) {
      log('warn', 'Ed25519 signature verification SKIPPED — publicKey not configured');
      return true;
    }
    if (!signature || !timestamp) return false;
    try {
      const message = Buffer.concat([Buffer.from(timestamp), rawBody]);
      const rawKey = Buffer.from(this.state.publicKey, 'hex');
      // SPKI ASN.1 header for Ed25519 (12 bytes):
      //   30 2a 30 05 06 03 2b 65 70 03 21 00
      const ed25519SpkiHeader = Buffer.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]);
      const spkiKey = rawKey.length === 32
        ? Buffer.concat([ed25519SpkiHeader, rawKey])
        : rawKey;
      return crypto.verify(
        null,
        message,
        { key: spkiKey, format: 'der', type: 'spki' },
        Buffer.from(signature, 'hex'),
      );
    } catch (err) {
      log('warn', `Ed25519 signature verify error: ${(err as Error).message}`);
      return false;
    }
  }
}

const defaultAdapter = new DiscordAdapter();
export default defaultAdapter;

// Exported for unit tests (see `src/core/__tests__/discord-v2.test.ts`).
export const __testing = { DiscordAdapter };
