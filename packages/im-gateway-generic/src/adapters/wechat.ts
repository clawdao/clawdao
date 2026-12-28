/**
 * WeChat iLink Bot Adapter — ClawDao v1.0.29
 *
 * Bridges WeChat (via Tencent iLink Bot API) to the module bus.
 * Protocol: HTTP long-polling via ilinkai.weixin.qq.com
 *
 * v1.0.29 migration (plan 042 wave 1):
 *   - parseWebhook → parseInbound (parseInbound returns
 *     null since iLink is pure long-polling, no webhook)
 *   - startPolling → start (now owns the polling loop;
 *     state is instance fields, not closure variables)
 *   - sendReply → sendOneShot (SendResult return; keeps
 *     the per-message client_id for iLink's server-side
 *     dedup, which is independent of the runtime's
 *     30s dedup — both layers can coexist)
 *   - **session -14 handling**: iLink returns errcode=-14
 *     when the bot's session token expires (typically
 *     after the operator re-scans the QR). Previously this
 *     was swallowed with a 1-hour sleep — now it surfaces
 *     to runtime via options.onError({phase: 'auth', ...})
 *     so the IM settings panel can show "需要重新扫码".
 *   - Capabilities declared
 *
 * iLink 没有 webhook / OAuth refresh — 唯一通道就是 HTTP
 * long-polling。adapter 拥有 polling state（cursor / 错
 * 误 backoff / 会话过期判断），runtime 不知道细节。
 */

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

const ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com';
const ILINK_APP_ID = 'bot';
const ILINK_CLIENT_VERSION = '131334';

function log(level: 'info' | 'warn' | 'error', ...args: unknown[]): void {
  const ts = new Date().toISOString();
  // eslint-disable-next-line no-console
  console[level](`[${ts}] [${level.toUpperCase()}] [im-wechat]`, ...args);
}

function buildHeaders(token?: string): Record<string, string> {
  const uint32 = Math.floor(Math.random() * 4294967296);
  const uinB64 = Buffer.from(String(uint32)).toString('base64');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'iLink-App-Id': ILINK_APP_ID,
    'iLink-App-ClientVersion': ILINK_CLIENT_VERSION,
    'X-WECHAT-UIN': uinB64,
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
    headers['AuthorizationType'] = 'ilink_bot_token';
  }
  return headers;
}

/** iLink server's response to /ilink/bot/getupdates. */
interface ILinkUpdatesResponse {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  msgs?: ILinkMessage[];
  get_updates_buf?: string;
  longpolling_timeout_ms?: number;
}

interface ILinkMessage {
  message_id: number;
  from_user_id: string;
  context_token: string;
  group_id?: string;
  item_list: Array<{ type: number; text_item?: { text: string } }>;
  create_time_ms: number;
}

interface WechatState {
  token: string;
  pollCount: number;
  getUpdatesBuf: string;
  errorBackoffMs: number;
  running: boolean;
  startOpts: AdapterStartOptions | null;
}

export class WechatAdapter implements PlatformAdapter {
  readonly name = 'wechat';
  readonly capabilities: AdapterCapabilities = {
    streamUpgrade: false,
    inlineResponseUrl: false,
    richText: false, // iLink Bot uses plain text
    groupChat: true,
  };
  private state: WechatState | null = null;

  validate(config: Record<string, unknown>): boolean {
    return typeof config.token === 'string' && config.token.length > 0;
  }

  async init(config: Record<string, unknown>): Promise<AdapterInit> {
    const token = ((config.token as string | undefined) ?? '');
    if (!token) {
      return { success: false, error: 'iLink token is required. Please scan QR to obtain token.' };
    }
    // Stash the token in state so sendOneShot works after
    // init() but BEFORE start() (the smoke test exercises
    // this path — runtime normally does init() → start()
    // but for sendOneShot to work in isolation, state must
    // be set in init()).
    this.state = {
      token,
      pollCount: 0,
      getUpdatesBuf: '',
      errorBackoffMs: 2000,
      running: false,
      startOpts: null,
    };
    log('info', `Token present, length: ${token.length}`);
    return { success: true };
  }

  /**
   * iLink doesn't have webhooks — long-polling only. Returns
   * null. Inbound messages flow through `start()` →
   * options.onMessage directly.
   */
  parseInbound(_raw: unknown): NormalizedMessage | null {
    return null;
  }

  async sendOneShot(reply: NormalizedReply): Promise<SendResult> {
    if (!this.state) {
      return { ok: false, accepted: false, reason: 'iLink adapter not initialized' };
    }
    // iLink API deduplicates by client_id — must be unique per message
    const clientId = `clawdao-wechat-${Math.random().toString(36).slice(2, 14)}`;

    try {
      const resp = await fetch(`${ILINK_BASE_URL}/ilink/bot/sendmessage`, {
        method: 'POST',
        headers: buildHeaders(this.state.token),
        body: JSON.stringify({
          msg: {
            from_user_id: '',
            to_user_id: reply.conversationId,
            client_id: clientId,
            message_type: 2,
            message_state: 2,
            item_list: [{ type: 1, text_item: { text: reply.content } }],
          },
          base_info: { channel_version: '2.1.6' },
        }),
      });
      const data = (await resp.json()) as { ret?: number; errcode?: number; errmsg?: string };
      const ret = data.ret ?? data.errcode ?? 0;
      if (ret === 0) {
        return { ok: true, accepted: true };
      }
      return {
        ok: false,
        accepted: false,
        errcode: ret,
        reason: `iLink send failed (ret=${ret}): ${data.errmsg ?? ''}`,
      };
    } catch (err) {
      return { ok: false, accepted: false, reason: (err as Error).message };
    }
  }

  /**
   * iLink Bot has no stream protocol. Fallback: finish
   * frame → sendOneShot, non-final → skip.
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
    // before the LLM round-trip. iLink Bot has no in-place message
    // upgrade, so this is a separate short message; the real
    // answer (finish frame) appears as a second message below.
    return this.sendOneShot({
      conversationId: frame.conversationId,
      content: '🤔 让我想想…',
      format: 'plain',
    });
  }

  /**
   * start() launches the long-polling loop in the background.
   * Returns immediately (the runtime doesn't await polling
   * completion). State is instance fields (not closure
   * variables) so a restart can resume cleanly.
   */
  async start(options: AdapterStartOptions): Promise<void> {
    if (!this.state) {
      throw new Error('WeChat iLink adapter not initialized; call init() first');
    }
    if (this.state.running) return;
    this.state.startOpts = options;
    this.state.running = true;
    this.poll();
  }

  async stop(): Promise<void> {
    if (this.state) {
      this.state.running = false;
      this.state.startOpts = null;
    }
  }

  private async poll(): Promise<void> {
    if (!this.state) return;
    const state = this.state;
    while (state.running) {
      state.pollCount++;
      try {
        const resp = await fetch(`${ILINK_BASE_URL}/ilink/bot/getupdates`, {
          method: 'POST',
          headers: buildHeaders(state.token),
          body: JSON.stringify({
            get_updates_buf: state.getUpdatesBuf,
            base_info: { channel_version: '2.1.6' },
          }),
        });
        const data = (await resp.json()) as ILinkUpdatesResponse;
        const ret = data.ret ?? data.errcode ?? 0;

        log('info', `[poll#${state.pollCount}] getupdates ret=${ret}, msgs=${data.msgs?.length || 0}`);

        // Session expired — surface to runtime as an auth error.
        // Runtime / IM settings panel can show "需要重新扫码" so
        // the operator knows to re-authenticate.
        if (ret === -14) {
          log('error', 'WeChat iLink session expired (errcode=-14). Please re-scan QR.');
          if (state.startOpts) {
            state.startOpts.onError({
              errcode: -14,
              errmsg: 'iLink session expired (errcode=-14); please re-scan QR to obtain a new token',
              phase: 'auth',
            });
          }
          // Continue polling but with a long backoff; iLink
          // will keep returning -14 until the operator re-scans.
          // We don't crash the loop — keep the adapter alive
          // so when the new token is configured, the next start
          // picks up cleanly.
          await new Promise((r) => setTimeout(r, 60_000));
          continue;
        }

        if (ret !== 0) {
          log('warn', `getupdates ret=${ret}, errmsg=${data.errmsg || ''}, backing off ${state.errorBackoffMs}ms`);
          await new Promise((r) => setTimeout(r, state.errorBackoffMs));
          state.errorBackoffMs = Math.min(state.errorBackoffMs * 2, 30_000);
          continue;
        }
        state.errorBackoffMs = 2000;

        if (data.get_updates_buf) {
          state.getUpdatesBuf = data.get_updates_buf;
        }

        if (data.msgs && data.msgs.length > 0) {
          for (const msg of data.msgs) {
            const textItem = msg.item_list?.find((i) => i.type === 1);
            const content = textItem?.text_item?.text || '';
            if (!content) {
              log('warn', `[poll#${state.pollCount}] Skipping message ${msg.message_id}: no text content`);
              continue;
            }
            log('info', `[poll#${state.pollCount}] Message ${msg.message_id} from ${msg.from_user_id}: ${content.slice(0, 60)}`);
            if (state.startOpts) {
              state.startOpts.onMessage({
                id: String(msg.message_id),
                conversationId: msg.group_id || msg.from_user_id,
                senderId: msg.from_user_id,
                senderName: msg.from_user_id,
                content,
                chatType: msg.group_id ? 'group' : 'direct',
                timestamp: msg.create_time_ms,
                platform: 'wechat',
                metadata: { contextToken: msg.context_token },
              });
            }
          }
        }

        // Dynamic timeout from server, capped at 35s
        const timeoutMs = data.longpolling_timeout_ms || 35_000;
        await new Promise((r) => setTimeout(r, Math.min(timeoutMs, 35_000)));
      } catch (err) {
        log('error', 'Poll error:', (err as Error).message);
        await new Promise((r) => setTimeout(r, state.errorBackoffMs));
        state.errorBackoffMs = Math.min(state.errorBackoffMs * 2, 30_000);
      }
    }
  }
}

const defaultAdapter = new WechatAdapter();
export default defaultAdapter;

// Exported for unit tests (see `src/core/__tests__/wechat-v2.test.ts`).
export const __testing = { WechatAdapter };
