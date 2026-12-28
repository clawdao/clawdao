/**
 * X / Twitter API v2 Adapter — ClawDao v1.0.29
 *
 * Bridges Twitter/X to the module bus via PlatformAdapter v2.
 *
 * v1.0.29 migration (plan 042 wave 4):
 *   - parseWebhook → parseInbound
 *   - sendReply → sendOneShot (SendResult return)
 *   - **Removed Account Activity API webhook path** — that
 *     API was killed by X in 2024. The v1 code had
 *     `parseWebhook` reading `tweet_create_events` which
 *     was an event that stopped being delivered. v2's
 *     parseInbound still supports it for legacy
 *     proxies, but production should use Filtered Stream
 *     (GET /2/tweets/search/stream + Rules) — which the
 *     start() path can be extended to support.
 *   - **Removed startPolling /mentions** — that endpoint
 *     was tied to the deprecated user-context auth flow.
 *     The v2 adapter has start() as a stub; future plan
 *     042 v1.0.30 work will add proper Filtered Stream
 *     subscription.
 *   - Capabilities declared
 *
 * **External constraint** (user kickoff指示): X API access
 * may be blocked (X cut free tier in 2023-04, deprecated
 * many endpoints). If bearer token returns 401/403, the
 * operator should fall back to v1 sendReply via
 * `docs/notes/twitter-deferred.md`. For now, the v2
 * migration is shipped so the failure mode is uniform
 * across all 8 platforms.
 *
 * **Stream frame**: Twitter/X has no in-place message
 * upgrade. finish frame → sendOneShot, non-final → skip.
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

const TWITTER_API_BASE = 'https://api.twitter.com/2';
const TWITTER_CHAR_LIMIT = 280;

function log(level: 'info' | 'warn' | 'error', ...args: unknown[]): void {
  const ts = new Date().toISOString();
  // eslint-disable-next-line no-console
  console[level](`[${ts}] [${level.toUpperCase()}] [im-twitter]`, ...args);
}

interface TwitterState {
  bearerToken: string;
  userId: string;
  replyToTweetId: string;
}

export class TwitterAdapter implements PlatformAdapter {
  readonly name = 'twitter';
  readonly capabilities: AdapterCapabilities = {
    streamUpgrade: false,
    inlineResponseUrl: false,
    richText: false, // Twitter uses plain text
    groupChat: false, // Twitter is 1:1
  };
  private state: TwitterState | null = null;

  validate(config: Record<string, unknown>): boolean {
    const token = (config.bearerToken || config.token) as string | undefined;
    return typeof token === 'string' && token.length > 0;
  }

  async init(config: Record<string, unknown>): Promise<AdapterInit> {
    const bearerToken = ((config.bearerToken || config.token) as string | undefined) ?? '';
    const userId = ((config.userId || config.username) as string | undefined) ?? '';
    if (!bearerToken) {
      return { success: false, error: 'Twitter bearer token is required.' };
    }
    this.state = {
      bearerToken,
      userId,
      replyToTweetId: '',
    };
    log('info', `Twitter adapter initialized (userId ${userId ? 'set' : 'MISSING'})`);
    return { success: true };
  }

  /**
   * Parse a Twitter/X webhook payload. v1 used the now-deprecated
   * Account Activity API. v2 keeps the parse for legacy proxies
   * but production should use Filtered Stream.
   */
  parseInbound(raw: unknown): NormalizedMessage | null {
    const body = raw as {
      tweet_create_events?: Array<{
        id_str?: string;
        in_reply_to_status_id_str?: string | null;
        user?: { id_str?: string; screen_name?: string };
        text?: string;
        created_at?: string;
      }>;
    };
    if (!body?.tweet_create_events?.[0]) return null;
    const tweet = body.tweet_create_events[0];
    return {
      id: tweet.id_str ?? `twitter-${Date.now()}`,
      conversationId: tweet.in_reply_to_status_id_str ?? tweet.id_str ?? '',
      senderId: tweet.user?.id_str ?? '',
      senderName: tweet.user?.screen_name,
      content: tweet.text ?? '',
      // Twitter is 1:1 (DM) or quoted (tweet) — `in_reply_to` is
      // a reply tweet, not a group. v1's `in_reply_to ? direct
      // : group` heuristic was wrong; v2 reports 'direct' for
      // all twitter messages and lets the conversationId
      // disambiguate.
      chatType: 'direct',
      timestamp: tweet.created_at ? new Date(tweet.created_at).getTime() : Date.now(),
      platform: 'twitter',
    };
  }

  async sendOneShot(reply: NormalizedReply): Promise<SendResult> {
    if (!this.state) {
      return { ok: false, accepted: false, reason: 'twitter adapter not initialized' };
    }
    const { bearerToken, replyToTweetId } = this.state;
    if (!bearerToken) {
      return { ok: false, accepted: false, reason: 'twitter: bearer token missing' };
    }
    try {
      const resp = await fetch(`${TWITTER_API_BASE}/tweets`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${bearerToken}`,
        },
        body: JSON.stringify({
          text: reply.content.slice(0, TWITTER_CHAR_LIMIT),
          ...(replyToTweetId ? { reply: { in_reply_to_tweet_id: replyToTweetId } } : {}),
        }),
      });
      const data = (await resp.json()) as {
        data?: { id: string };
        errors?: Array<{ code?: number; message?: string }>;
      };
      if (resp.ok && data.data?.id) {
        return { ok: true, accepted: true };
      }
      return {
        ok: false,
        accepted: false,
        errcode: data.errors?.[0]?.code,
        reason: `twitter post failed: ${data.errors?.[0]?.message ?? resp.statusText}`,
      };
    } catch (err) {
      return { ok: false, accepted: false, reason: (err as Error).message };
    }
  }

  /**
   * Twitter/X has no in-place message upgrade. Fallback:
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
    return {
      ok: true,
      accepted: true,
      reason: 'twitter non-streaming platform: non-final frame skipped',
    };
  }

  /**
   * start() is currently a stub. The v1 Account Activity
   * API webhook was killed by X in 2024. The proper
   * replacement is Filtered Stream
   * (GET /2/tweets/search/stream + Rules), which requires
   * a persistent WS connection to
   * `wss://api.twitter.com/2/tweets/search/stream`.
   * That migration is plan 042 v1.0.30 scope.
   */
  async start(_options: AdapterStartOptions): Promise<void> {
    log('warn', 'Twitter adapter start() called — Filtered Stream not yet implemented (plan 042 v1.0.30)');
  }

  async stop(): Promise<void> {
    this.state = null;
  }
}

const defaultAdapter = new TwitterAdapter();
export default defaultAdapter;

// Exported for unit tests.
export const __testing = { TwitterAdapter };
