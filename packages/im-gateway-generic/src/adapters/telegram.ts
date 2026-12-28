/**
 * Telegram Bot Adapter — ClawDao v1.0.29
 *
 * Bridges Telegram to the module bus via PlatformAdapter v2.
 * Protocol: Telegram Bot API (https://core.telegram.org/bots/api)
 *
 * v1.0.29 migration (plan 042 wave 1):
 *   - parseWebhook → parseInbound
 *   - sendReply → sendOneShot (SendResult return)
 *   - Removed startPolling — webhook mode only (Telegram 官方
 *     推荐 webhook 模式，polling 仅 dev 调试用)
 *   - Added X-Telegram-Bot-Api-Secret-Token verification
 *     (v1 was missing this — security debt fix)
 *   - Capabilities declared
 *
 * Telegram 7.5+ 引入 secret_token header 用于一次性签名校验
 * （明文比对 + crypto.timingSafeEqual 防 timing attack）。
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

const TG_API_BASE = 'https://api.telegram.org/bot';

function log(level: 'info' | 'warn' | 'error', ...args: unknown[]): void {
  const ts = new Date().toISOString();
  // eslint-disable-next-line no-console
  console[level](`[${ts}] [${level.toUpperCase()}] [im-telegram]`, ...args);
}

interface TelegramState {
  token: string;
  secretToken: string;
}

export class TelegramAdapter implements PlatformAdapter {
  readonly name = 'telegram';
  readonly capabilities: AdapterCapabilities = {
    streamUpgrade: false,
    inlineResponseUrl: false,
    richText: true, // HTML / MarkdownV2
    groupChat: true,
  };
  private state: TelegramState | null = null;
  private startOpts: AdapterStartOptions | null = null;

  validate(config: Record<string, unknown>): boolean {
    return typeof config.token === 'string' && config.token.length > 0;
  }

  async init(config: Record<string, unknown>): Promise<AdapterInit> {
    const token = (config.token as string | undefined) ?? '';
    if (!token) {
      return { success: false, error: 'Telegram bot token is required.' };
    }
    const secretToken = (config.secretToken as string | undefined) ?? '';
    this.state = { token, secretToken };
    log(
      'info',
      `Telegram adapter initialized (token length: ${token.length}, secretToken ${secretToken ? 'set' : 'MISSING'})`,
    );
    return { success: true, webhookPath: '/webhook/telegram' };
  }

  /** Note: telegram state is set in init() above, so sendOneShot
   *  works without requiring start() first. */

  parseInbound(raw: unknown): NormalizedMessage | null {
    // Telegram webhook update shape: { update_id, message?: { ... } }
    // We also handle edited_message for completeness.
    const body = raw as {
      update_id?: number;
      message?: {
        message_id?: number;
        from?: { id?: number; is_bot?: boolean; first_name?: string; username?: string };
        chat?: { id?: number; type?: 'private' | 'group' | 'supergroup' | 'channel' };
        date?: number;
        text?: string;
        caption?: string;
      };
      edited_message?: typeof body.message;
    };
    if (!body) return null;
    const msg = body.message ?? body.edited_message;
    if (!msg) return null;
    if (msg.from?.is_bot) return null; // skip bot echoes

    const chat = msg.chat;
    const from = msg.from;
    const content = msg.text || msg.caption || '';
    if (!content) return null;

    return {
      id: String(msg.message_id ?? body.update_id ?? Date.now()),
      conversationId: String(chat?.id ?? ''),
      senderId: String(from?.id ?? ''),
      senderName: from?.username ?? from?.first_name,
      content,
      chatType: chat?.type === 'private' ? 'direct' : 'group',
      timestamp: (msg.date ?? 0) * 1000,
      platform: 'telegram',
    };
  }

  async sendOneShot(reply: NormalizedReply): Promise<SendResult> {
    if (!this.state) {
      return { ok: false, accepted: false, reason: 'adapter not initialized' };
    }
    try {
      const resp = await fetch(`${TG_API_BASE}${this.state.token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: reply.conversationId,
          text: reply.content,
          parse_mode: 'HTML',
        }),
      });
      const data = (await resp.json()) as { ok?: boolean; description?: string; error_code?: number };
      if (data.ok) return { ok: true, accepted: true };
      return {
        ok: false,
        accepted: false,
        errcode: data.error_code,
        reason: `telegram send failed: ${data.description ?? 'unknown'}`,
      };
    } catch (err) {
      return { ok: false, accepted: false, reason: (err as Error).message };
    }
  }

  /**
   * Telegram Bot API 不支持流式升级。fallback 到 1-shot:
   *   - finish=true → 调 sendOneShot 投递整条消息
   *   - finish=false → 跳过，返 ok:true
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
    // before the LLM round-trip. Telegram has no in-place message
    // upgrade, so this is a separate short message; the real
    // answer (finish frame) appears as a second message below.
    return this.sendOneShot({
      conversationId: frame.conversationId,
      content: '🤔 让我想想…',
      format: 'plain',
    });
  }

  async start(options: AdapterStartOptions): Promise<void> {
    this.startOpts = options;
    // v2 future: surface secret-token verify failures to the
    // runtime via options.onError. Stored for future integration.
    void this.startOpts.onError;
  }

  async stop(): Promise<void> {
    this.startOpts = null;
    this.state = null;
  }

  /**
   * Verify X-Telegram-Bot-Api-Secret-Token header.
   * Caller passes the header value from the express handler.
   * Uses crypto.timingSafeEqual to prevent timing attacks.
   *
   * If secretToken is not configured, verification is skipped
   * (legacy compatibility — log a warning).
   */
  verifySecretToken(secret: string | undefined): boolean {
    if (!this.state?.secretToken) {
      log('warn', 'X-Telegram-Bot-Api-Secret-Token verification SKIPPED — secretToken not configured');
      return true;
    }
    if (!secret) return false;
    try {
      const a = Buffer.from(this.state.secretToken, 'utf8');
      const b = Buffer.from(secret, 'utf8');
      if (a.length !== b.length) return false;
      return crypto.timingSafeEqual(a, b);
    } catch (err) {
      log('warn', `Secret token verify error: ${(err as Error).message}`);
      return false;
    }
  }
}

const defaultAdapter = new TelegramAdapter();
export default defaultAdapter;
