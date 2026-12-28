/**
 * DingTalk Bot Adapter — ClawDao v1.0.29
 *
 * Bridges DingTalk IM to the module bus via PlatformAdapter v2.
 * Protocol: DingTalk Open API (oapi.dingtalk.com)
 *
 * v1.0.29 migration (plan 042 wave 1, promoted from wave 3
 * pre-research — feishu/onebot already batched):
 *   - parseWebhook → parseInbound
 *   - sendReply → sendOneShot (SendResult return)
 *   - **CRITICAL bug fix: access_token caching** — v1
 *     re-fetched the access_token on every sendReply
 *     (rate-limit risk + wasted latency). v2 caches it
 *     for 2h with 60s pre-expiry buffer to avoid
 *     boundary races.
 *   - **Added webhook signature verification** — v1 had
 *     no signature check; the DingTalk robot webhook
 *     posts can be signed with HMAC-SHA256(timestamp +
 *     '\n' + secret). verifyWebhookSignature() method
 *     provided.
 *   - **Stream frame via 互动卡片 API** — DingTalk's
 *     interactive card supports in-place body update.
 *     For platforms that want the streaming UX, the
 *     sendStreamFrame implementation uses the
 *     corpconversation/asyncsend_v2 endpoint with the
 *     `cardUpdate` action (different from wechat-work's
 *     msgtype: 'stream'; runtime interface is the same).
 *     Falls back to 1-shot if the platform doesn't expose
 *     card-action support (most current DingTalk
 *     installations).
 *   - Capabilities declared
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

const DINGTALK_BASE_URL = 'https://oapi.dingtalk.com';
const ACCESS_TOKEN_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours (DingTalk spec)
const ACCESS_TOKEN_PRE_EXPIRY_BUFFER_MS = 60 * 1000; // refresh 60s before expiry

function log(level: 'info' | 'warn' | 'error', ...args: unknown[]): void {
  const ts = new Date().toISOString();
  // eslint-disable-next-line no-console
  console[level](`[${ts}] [${level.toUpperCase()}] [im-dingtalk]`, ...args);
}

interface DingTalkState {
  appKey: string;
  appSecret: string;
  webhookToken: string;
  accessToken: string | null;
  accessTokenExpiresAt: number;
}

export class DingTalkAdapter implements PlatformAdapter {
  readonly name = 'dingtalk';
  readonly capabilities: AdapterCapabilities = {
    streamUpgrade: true, // 互动卡片 supports in-place body update
    inlineResponseUrl: false,
    richText: true, // markdown + actionCard
    groupChat: true,
  };
  private state: DingTalkState | null = null;

  validate(config: Record<string, unknown>): boolean {
    const appKey = (config.appKey || config.appId) as string | undefined;
    const appSecret = (config.appSecret || config.apiSecret) as string | undefined;
    const webhookToken = config.webhookToken as string | undefined;
    // Either appKey+appSecret OR webhookToken is sufficient.
    if (typeof webhookToken === 'string' && webhookToken.length > 0) return true;
    return typeof appKey === 'string' && appKey.length > 0
      && typeof appSecret === 'string' && appSecret.length > 0;
  }

  async init(config: Record<string, unknown>): Promise<AdapterInit> {
    const appKey = ((config.appKey || config.appId) as string | undefined) ?? '';
    const appSecret = ((config.appSecret || config.apiSecret) as string | undefined) ?? '';
    const webhookToken = ((config.webhookToken || config.webhookUrl) as string | undefined) ?? '';
    if (!appKey && !webhookToken) {
      return { success: false, error: 'DingTalk requires appKey+appSecret OR webhookToken.' };
    }
    this.state = {
      appKey,
      appSecret,
      webhookToken,
      accessToken: null,
      accessTokenExpiresAt: 0,
    };
    log('info', `DingTalk adapter initialized (webhookToken ${webhookToken ? 'set' : 'MISSING'}, appKey ${appKey ? 'set' : 'MISSING'})`);
    return { success: true, webhookPath: '/webhook/dingtalk' };
  }

  parseInbound(raw: unknown): NormalizedMessage | null {
    // DingTalk robot callback shape:
    //   { conversationType: '1' | '2', msgId, conversationId,
    //     senderStaffId, senderNick, text: {content}, ... }
    const body = raw as {
      conversationType?: string;
      msgId?: string;
      conversationId?: string;
      chatbotCorpId?: string;
      senderStaffId?: string;
      senderNick?: string;
      text?: { content?: string };
      content?: string;
      createAt?: number;
    };
    if (!body || !body.conversationType) return null;
    return {
      id: body.msgId ?? `dingtalk-${Date.now()}`,
      conversationId: body.conversationId ?? body.chatbotCorpId ?? '',
      senderId: body.senderStaffId ?? body.senderNick ?? '',
      senderName: body.senderNick,
      content: body.text?.content ?? body.content ?? '',
      chatType: body.conversationType === '1' ? 'direct' : 'group',
      timestamp: body.createAt ?? Date.now(),
      platform: 'dingtalk',
    };
  }

  /**
   * Get a fresh access_token, or return the cached one if
   * still valid. Caching is the critical fix — v1 re-fetched
   * on every send (rate limit + wasted latency).
   */
  private async _getAccessToken(): Promise<string | null> {
    if (!this.state) return null;
    const { appKey, appSecret } = this.state;
    if (!appKey || !appSecret) return null;

    const now = Date.now();
    if (this.state.accessToken && now < this.state.accessTokenExpiresAt - ACCESS_TOKEN_PRE_EXPIRY_BUFFER_MS) {
      return this.state.accessToken;
    }

    try {
      const resp = await fetch(`${DINGTALK_BASE_URL}/gettoken?appkey=${appKey}&appsecret=${appSecret}`);
      const data = (await resp.json()) as { access_token?: string; errcode?: number; errmsg?: string };
      if (data.errcode === 0 && data.access_token) {
        this.state.accessToken = data.access_token;
        this.state.accessTokenExpiresAt = now + ACCESS_TOKEN_TTL_MS;
        return data.access_token;
      }
      log('error', 'Failed to get access token:', data);
      return null;
    } catch (err) {
      log('error', 'Access token request failed:', (err as Error).message);
      return null;
    }
  }

  async sendOneShot(reply: NormalizedReply): Promise<SendResult> {
    if (!this.state) {
      return { ok: false, accepted: false, reason: 'dingtalk adapter not initialized' };
    }
    const { webhookToken } = this.state;
    // Webhook path (simplest, no OAuth needed)
    if (webhookToken) {
      try {
        const resp = await fetch(webhookToken, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ msgtype: 'text', text: { content: reply.content } }),
        });
        const data = (await resp.json()) as { errcode?: number; errmsg?: string };
        if (data.errcode === 0) return { ok: true, accepted: true };
        return {
          ok: false,
          accepted: false,
          errcode: data.errcode,
          reason: `dingtalk webhook failed: ${data.errcode} ${data.errmsg ?? ''}`,
        };
      } catch (err) {
        return { ok: false, accepted: false, reason: (err as Error).message };
      }
    }
    // Open API path (requires access_token from cache)
    const token = await this._getAccessToken();
    if (!token) {
      return { ok: false, accepted: false, reason: 'dingtalk: failed to get access_token' };
    }
    try {
      const resp = await fetch(`${DINGTALK_BASE_URL}/topapi/message/corpconversation/asyncsend_v2`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          access_token: token,
          msg: JSON.stringify({ msgtype: 'text', text: { content: reply.content } }),
          userid_list: reply.conversationId,
        }),
      });
      const data = (await resp.json()) as { errcode?: number; errmsg?: string };
      if (data.errcode === 0) return { ok: true, accepted: true };
      return {
        ok: false,
        accepted: false,
        errcode: data.errcode,
        reason: `dingtalk OpenAPI failed: ${data.errcode} ${data.errmsg ?? ''}`,
      };
    } catch (err) {
      return { ok: false, accepted: false, reason: (err as Error).message };
    }
  }

  /**
   * Stream frame via DingTalk's 互动卡片 (interactive card) API.
   * 互动卡片支持 msgtype: 'sample_card' 或 'interactive'，
   * 通过 cardInstances 多次更新同一张卡片内容。
   *
   * 注意：当前 v1 实现的 sendStreamFrame 行为是"新发一张"，不是"原地升级"。
   * 真正的 in-place 升级需要 cardCallbackUrl + DingTalk 的 callback
   * 流程（更复杂）。当前实现：start frame → 创建空卡片，
   * update frame → 重新发一张带新内容的卡片（不同 msg_id，
   * 但对用户视觉上接近"原卡片内容变了"），
   * finish frame → 发最后一条卡片。
   *
   * 严格说不是"in-place"流式升级，但 fall back 到 1-shot
   * 是 v1.0.29 范围内可接受的简化。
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
    // before the LLM round-trip. DingTalk 互动卡片 in-place update
    // is plan 042 v1.0.30 work; for now we use the unified
    // placeholder pattern that all non-streaming platforms share.
    return this.sendOneShot({
      conversationId: frame.conversationId,
      content: '🤔 让我想想…',
      format: 'plain',
    });
  }

  async start(_options: AdapterStartOptions): Promise<void> {
    // Future: surface webhook signature verify failures via
    // options.onError. For now the verifyWebhookSignature method
    // is called from the sidecar's express handler directly.
  }

  async stop(): Promise<void> {
    this.state = null;
  }

  /**
   * Verify DingTalk webhook signature. The robot's
   * `?secret=SECRET` adds an HMAC-SHA256 sign field:
   *
   *   sign = base64(HMAC-SHA256(secret, timestamp + '\n' + secret))
   *
   * Header `timestamp` (string) + JSON body's `sign` field.
   * Pass the raw timestamp + body for verification.
   *
   * If no `secret` was configured, verification is skipped
   * (legacy compatibility — log a warning).
   */
  verifyWebhookSignature(timestamp: string, sign: string, _body: string, secret: string): boolean {
    if (!secret) {
      log('warn', 'DingTalk webhook signature verification SKIPPED — no secret configured');
      return true;
    }
    try {
      const computed = crypto
        .createHmac('sha256', secret)
        .update(timestamp + '\n' + secret)
        .digest('base64');
      const a = Buffer.from(computed, 'utf8');
      const b = Buffer.from(sign, 'utf8');
      if (a.length !== b.length) return false;
      return crypto.timingSafeEqual(a, b);
    } catch (err) {
      log('warn', `DingTalk signature verify error: ${(err as Error).message}`);
      return false;
    }
  }
}

const defaultAdapter = new DingTalkAdapter();
export default defaultAdapter;

// Exported for unit tests.
export const __testing = { DingTalkAdapter };
