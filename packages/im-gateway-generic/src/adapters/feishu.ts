/**
 * Feishu (Lark) Bot Adapter — ClawDao v1.0.29
 *
 * Bridges Feishu IM to the module bus via PlatformAdapter v2.
 * Based on @larksuiteoapi/node-sdk createLarkChannel (WebSocket transport).
 *
 * v1.0.29 migration (plan 042 wave 1, promoted from wave 2.5
 * pre-research):
 *   - parseWebhook → parseInbound (handles SDK's normalized
 *     message shape — `messageId / chatId / senderId / text`)
 *   - startPolling → start (now owns the lark Channel; the
 *     SDK's on('message') event is the v2 `onMessage` hook)
 *   - sendReply → sendOneShot (SendResult return; uses SDK
 *     client.im.message.create for direct / .reply for group)
 *   - Module-level `activeChannel` → instance field
 *     `this.channel` (so restart preserves state, and the
 *     v2 interface is per-instance)
 *   - Capabilities declared
 *
 * SDK 全封装 WS 重连 / heartbeat / 鉴权（开发量约为 wechat-work v2 一半）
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

function log(level: 'info' | 'warn' | 'error', ...args: unknown[]): void {
  const ts = new Date().toISOString();
  // eslint-disable-next-line no-console
  console[level](`[${ts}] [${level.toUpperCase()}] [im-feishu]`, ...args);
}

/** Normalized SDK message shape. The lark SDK's `on('message')`
 *  fires with a roughly-normalized object (not the raw frame). */
interface LarkMessageEvent {
  messageId?: string;
  chatId?: string;
  chatType?: 'p2p' | 'group' | 'channel' | string;
  senderId?: string;
  senderName?: string;
  // ponytail: v1.0.29.2 hotfix — @larksuiteoapi/node-sdk `NormalizedMessage`
  // 字段是 `content`（不是 `text`）。旧 src 写 `text` 导致所有 incoming
  // message 在 `if (!m.text && !m.raw) return null` 直接被丢，飞书
  // 表现成 "连接成功但完全收不到消息"。
  content?: string;
  // raw payload for adapter-local peeking (not exposed to runtime)
  raw?: Record<string, unknown>;
}

interface FeishuState {
  appId: string;
  appSecret: string;
  domain: string;
  /**
   * LarkChannel — used ONLY for outbound (channel.send → rawClient.im.v1.message.create).
   * Inbound is handled by `wsClient + dispatcher` below, bypassing the
   * channel's SafetyPipeline / PolicyGate (which silently drops PersonalAgent
   * bot events before reaching `channel.on('message')`).
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  channel: any | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  dispatcher: any | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  wsClient: any | null;
  /** In-memory dedup of seen messageIds (TTL-based). */
  seenMsgs: Map<string, number>;
}

export class FeishuAdapter implements PlatformAdapter {
  readonly name = 'feishu';
  readonly capabilities: AdapterCapabilities = {
    streamUpgrade: false,
    inlineResponseUrl: false,
    richText: true, // SDK supports post (rich) messages
    groupChat: true,
  };
  private state: FeishuState | null = null;

  /**
   * Resolve the effective `appId` for this adapter. The Feishu QR login panel
   * (`FeishuQrPanel.tsx`) saves the new bot's app_id to `channel.token` but
   * leaves any pre-existing `channel.advanced.appId` (from a prior manual
   * config) untouched. When the FE's `handleStartGateway` then spreads both
   * into `credentials`, the adapter must pick the right one — otherwise we
   * pair a stale `appId` with a fresh `appSecret`, and Feishu's
   * `/callback/ws/endpoint` rejects the pair with `1000040345 app_id or
   * app_secret is invalid` (which silently drops the WS connection).
   *
   * Tie-break: when `advanced.appSecret` is set, that's a strong signal the
   * QR login flow wrote these credentials (QR sets `token` + `advanced.appSecret`
   * together). Trust the QR pair over a leftover manual-config `appId`.
   */
  private resolveCredentials(config: Record<string, unknown>): {
    appId: string;
    appSecret: string;
    source: 'qr' | 'manual' | 'mixed';
  } {
    const qrAppId = (config.token as string | undefined) ?? '';
    const qrAppSecret = (config.appSecret as string | undefined) ?? '';
    const manualAppId =
      ((config.appId || config.app_id) as string | undefined) ?? '';
    const manualAppSecret =
      ((config.apiSecret || config.app_secret) as string | undefined) ?? '';

    // QR pair is complete → use it (ignore stale manual fields).
    if (qrAppId && qrAppSecret) {
      return { appId: qrAppId, appSecret: qrAppSecret, source: 'qr' };
    }
    // Manual pair → use it.
    if (manualAppId && manualAppSecret) {
      return { appId: manualAppId, appSecret: manualAppSecret, source: 'manual' };
    }
    // Mixed / incomplete → fall back to first-non-empty per field.
    return {
      appId: qrAppId || manualAppId,
      appSecret: qrAppSecret || manualAppSecret,
      source: 'mixed',
    };
  }

  validate(config: Record<string, unknown>): boolean {
    const { appId, appSecret } = this.resolveCredentials(config);
    return appId.length > 0 && appSecret.length > 0;
  }

  async init(config: Record<string, unknown>): Promise<AdapterInit> {
    const { appId, appSecret, source } = this.resolveCredentials(config);
    if (!appId || !appSecret) {
      return { success: false, error: 'Feishu appId and appSecret are required.' };
    }
    // Domain may be saved as shorthand 'feishu'/'lark' from QR login
    const domainRaw = (config.domain as string) || 'feishu';
    const domain = domainRaw === 'lark'
      ? 'https://open.larksuite.com'
      : domainRaw.startsWith('http')
        ? domainRaw
        : 'https://open.feishu.cn';
    this.state = { appId, appSecret, domain, channel: null, dispatcher: null, wsClient: null, seenMsgs: new Map() };
    log('info', `Feishu adapter initialized (domain=${domain}, appId=${appId.slice(0, 8)}…, source=${source})`);
    return { success: true };
  }

  /**
   * The lark SDK delivers parsed messages via Channel.on('message').
   * The shape is already normalized (messageId / chatId / content).
   * We adapt it to PlatformAdapter's NormalizedMessage.
   */
  parseInbound(raw: unknown): NormalizedMessage | null {
    const m = raw as LarkMessageEvent;
    if (!m) return null;
    if (!m.content && !m.raw) return null; // empty / unknown

    // The lark SDK has already JSON.parsed the content field for
    // `text`-type messages. For other types (post/image/etc.)
    // the `raw.message.content` may need JSON.parse — but the
    // SDK's normalized form is what we use here.
    const content = m.content ?? '';

    return {
      id: m.messageId ?? `feishu-${Date.now()}`,
      conversationId: m.chatId ?? '',
      senderId: m.senderId ?? '',
      senderName: m.senderName,
      content,
      chatType: m.chatType === 'p2p' ? 'direct' : 'group',
      timestamp: Date.now(),
      platform: 'feishu',
    };
  }

  /**
   * Parse a raw v1 Feishu event frame as delivered by Lark.EventDispatcher.
   * Shape (as delivered by the Lark SDK event handlers):
   *   {
   *     message: { message_id, chat_id, chat_type, content, thread_id, root_id, create_time },
   *     sender:  { sender_id: { open_id, user_id, union_id }, sender_type, tenant_key },
   *     app_id:  "..."  // v2 envelope header flattened into data by SDK
   *   }
   *
   * `content` is a JSON-stringified blob: { text } | { markdown } | { image_key } | ...
   * We extract `.text` first, fall back to `.markdown`, else empty.
   */
  private parseRawEvent(raw: unknown): LarkMessageEvent | null {
    const r = raw as Record<string, unknown> | null | undefined;
    if (!r || typeof r !== 'object') return null;

    const message = (r.message as Record<string, unknown> | undefined) ?? r;
    const sender = (r.sender as Record<string, unknown> | undefined) ?? {};
    const senderIdObj = sender.sender_id as Record<string, unknown> | undefined;

    const messageId = (message.message_id as string | undefined) ?? (r.messageId as string | undefined);
    const chatId = (message.chat_id as string | undefined) ?? (r.chatId as string | undefined);
    const chatType = (message.chat_type as string | undefined) ?? (r.chatType as string | undefined);
    const senderOpenId = senderIdObj?.open_id as string | undefined;
    const senderName = senderIdObj?.name as string | undefined;

    let content = '';
    const rawContent = message.content ?? r.content;
    if (typeof rawContent === 'string') {
      try {
        const parsed = JSON.parse(rawContent) as Record<string, unknown>;
        const text = parsed.text;
        const markdown = parsed.markdown;
        content = typeof text === 'string'
          ? text
          : typeof markdown === 'string' ? markdown : rawContent;
      } catch {
        content = rawContent;
      }
    }

    if (!messageId || !chatId) return null;
    return {
      messageId,
      chatId,
      chatType,
      senderId: senderOpenId,
      senderName,
      content,
    };
  }

  async sendOneShot(reply: NormalizedReply): Promise<SendResult> {
    if (!this.state || !this.state.channel) {
      return { ok: false, accepted: false, reason: 'feishu adapter not started' };
    }
    const { channel } = this.state;
    try {
      // v1.0.29.1 hotfix — lark SDK 原生支持 { markdown } 输入，
      // 飞书 IM 端会渲染成带格式的富文本。原代码用 { text } 飞书
      // 会把 markdown 源码当成纯文本显示（用户报告："## 西安 · 实
      // 时天气"这种源码直接展示）。format='plain' 用 { text }，
      // 留给 "🤔 让我想想…" 这种占位短消息。
      const input: { text: string } | { markdown: string } = reply.format === 'plain'
        ? { text: reply.content }
        : { markdown: reply.content };
      await channel.send(
        reply.conversationId,
        input,
        { replyTo: undefined },
      );
      return { ok: true, accepted: true };
    } catch (err) {
      const message = (err as Error).message;
      // If the channel died, drop the reference so the next
      // call rebuilds (the SDK's `send` will auto-reconnect).
      if (/not\s+connected|disconnected|closed/i.test(message) && this.state) {
        log('warn', 'Feishu channel died — clearing reference for next send');
        this.state.channel = null;
      }
      return { ok: false, accepted: false, reason: message };
    }
  }

  /**
   * v1.0.29.1 hotfix — feishu 没有 in-place 消息升级协议。
   * 用"两消息 placeholder + 真答案"模式：
   *   - non-final frame → 发 "🤔 让我想想…" 1-shot (plain text)
   *   - final frame     → 发真答案 1-shot (markdown 渲染)
   * 用户体验：先看到一行"🤔 让我想想…"，然后 LLM 跑完后看到渲染后
   * 的完整答案。不是 in-place 升级，但是有反馈，比"啥都没有"
   * 强。finish 帧 content 缺失时 fallback 1-shot。
   *
   * 未来优化：lark SDK 提供 `StreamInput.markdown` +
   * `MarkdownStreamController.append()` 可以做真 in-place 流式
   * markdown 升级，但当前 runtime 是按 frame 调用的（push 模型），
   * SDK 是 producer-pull 模型，hook 起来复杂。v1.0.30+ 计划。
   */
  async sendStreamFrame(frame: StreamFrame): Promise<SendResult> {
    if (frame.finish) {
      return this.sendOneShot({
        conversationId: frame.conversationId,
        content: frame.content,
        format: 'markdown',
      });
    }
    // Non-final frame: send a short placeholder so the user
    // gets immediate visual feedback. Feishu has no in-place
    // message upgrade, so this becomes a separate short
    // message; the real answer (finish frame) appears below
    // it in the chat. The runtime owns streamId identity —
    // the placeholder and the real answer share the same
    // streamId, but on feishu they end up as two messages
    // (which is acceptable for non-streaming platforms).
    return this.sendOneShot({
      conversationId: frame.conversationId,
      content: '🤔 让我想想…',
      format: 'plain',
    });
  }

  /**
   * start() wires up two separate paths:
   *
   *   1. Outbound: `LarkChannel` (no WS) — channel.send → rawClient HTTP API.
   *      Kept around for the OutboundSender's well-tested serialization.
   *
   *   2. Inbound: `Lark.WSClient` + `Lark.EventDispatcher` — registered
   *      directly, **bypassing LarkChannel's SafetyPipeline / PolicyGate
   *      / ChatPipeline**. That gate silently drops events from QR-created
   *      PersonalAgent bots before they reach `channel.on('message')`,
   *      which is why the v2 path (channel.on('message')) never fired even
   *      though WS handshake succeeded. Registering WSClient +
   *      EventDispatcher directly (bypassing the channel pipeline) is the
   *      pattern that works for PersonalAgent bots; we use it here.
   *
   * Dedup is done in-process with a simple Map<messageId, ts> + TTL
   * (in-process MessageDedup pattern; we don't need the SDK's SeenCache
   * once we drop SafetyPipeline).
   *
   * Note: we never call channel.connect() — connecting the channel would
   * re-run fetchBotIdentity + registerDispatcherHandlers (its own handlers,
   * which we don't want). The OutboundSender is usable without connect
   * because it talks to rawClient.im.v1.message.create directly.
   */
  async start(options: AdapterStartOptions): Promise<void> {
    if (!this.state) {
      throw new Error('Feishu adapter not initialized; call init() first');
    }

    const lark = await import('@larksuiteoapi/node-sdk');
    const { appId, appSecret, domain } = this.state;

    // ---- Outbound: LarkChannel for sending only (no connect) -----------
    // The LarkChannel constructor builds an OutboundSender backed by the
    // same rawClient we'll use for WS — so we get one HTTP API surface
    // (rawClient) reused across both paths. We don't call .connect().
    const channel = lark.createLarkChannel({
      appId,
      appSecret,
      transport: 'websocket',
      domain,
      loggerLevel: 4, // error only — suppress SDK info/warn
      includeRawInMessage: true,
      // policy options below are kept for documentation; since we bypass
      // the channel's SafetyPipeline for receiving, these don't gate inbound.
      policy: {
        requireMention: false,
        dmMode: 'open',
        respondToMentionAll: false,
      },
    });
    this.state.channel = channel;

    // ---- Inbound: WSClient + EventDispatcher (direct registration) ------
    // Build a dedicated EventDispatcher and register handlers directly.
    // This direct-registration approach is the only path we've seen that
    // actually receives events from OAuth-Device-Flow-created PersonalAgent bots.
    const dispatcher = new lark.EventDispatcher({ loggerLevel: 4 });

    // Own dedup — map messageId → first-seen timestamp. Sweep stale
    // entries opportunistically on insert (cheap, no sweeper needed).
    const seenMsgs = this.state.seenMsgs;
    const DEDUP_TTL_MS = 12 * 3600 * 1000;

    dispatcher.register({
      // Required: the runtime needs every inbound message
      'im.message.receive_v1': (raw: unknown) => {
        const evt = this.parseRawEvent(raw);
        if (!evt || !evt.messageId) {
          log('warn', 'Feishu dropped raw event with no message_id/chat_id:', JSON.stringify(raw).slice(0, 200));
          return;
        }
        const messageId: string = evt.messageId;
        // Event ownership check — when multi-instance
        // mode spins up multiple WS connections, the SDK may route an event
        // for app A's connection to app B's dispatcher. Skip if app_id
        // mismatches.
        const evAppId = (raw as { app_id?: string })?.app_id;
        if (evAppId && evAppId !== appId) {
          log('warn', `Feishu event app_id mismatch: got ${evAppId}, expected ${appId}`);
          return;
        }
        // Dedup
        const now = Date.now();
        const prev = seenMsgs.get(messageId);
        if (prev && now - prev < DEDUP_TTL_MS) {
          log('info', `Feishu dedup hit for ${messageId}`);
          return;
        }
        seenMsgs.set(messageId, now);
        // Occasional GC: if map grows past 5k entries, sweep everything older
        // than 1 hour. Cheap and prevents unbounded growth on long-running
        // sessions.
        if (seenMsgs.size > 5000) {
          const cutoff = now - 3600 * 1000;
          for (const [k, v] of seenMsgs) if (v < cutoff) seenMsgs.delete(k);
        }
        const parsed = this.parseInbound(evt);
        if (parsed) options.onMessage(parsed);
      },
      // Optional but useful diagnostics — log on bot added/removed so the
      // operator sees in the sidecar stdout when the bot is invited to
      // (or kicked from) a chat.
      'im.chat.member.bot.added_v1': (raw: unknown) => {
        const chatId = (raw as { chat_id?: string })?.chat_id;
        log('info', `Feishu bot added to chat: ${chatId ?? 'unknown'}`);
      },
      'im.chat.member.bot.deleted_v1': (raw: unknown) => {
        const chatId = (raw as { chat_id?: string })?.chat_id;
        log('info', `Feishu bot removed from chat: ${chatId ?? 'unknown'}`);
      },
      // Reactions — registered as no-ops so the SDK doesn't warn about
      // missing handlers.
      'im.message.reaction.created_v1': () => {},
      'im.message.reaction.deleted_v1': () => {},
      // Card actions / drive comments — also no-ops for now; the runtime
      // doesn't dispatch on them.
      'card.action.trigger': () => {},
      'drive.notice.comment_add_v1': () => {},
    });
    this.state.dispatcher = dispatcher;

    // Construct the WSClient with explicit loggerLevel to keep sidecar
    // stdout clean (the SDK's default 'info' level is very chatty).
    //
    // ⭐ plan 098 W3 —— 等 SDK 的 `onReady`（真正握手成功）再让 start()
    //   返回。旧注释已经指出 `start()` resolves **before** the async auth
    //   completes ⇒ Rust 的 `im:platform:ready` 会把「刚发起连接」误报成
    //   「已启动」 ⇒ 用户看到假的成功状态。
    //
    //   同时把 onError 接到 `options.onError`：凭证错误（如
    //   /callback/ws/endpoint 返回 1000040345）会在 1~2s 内变成
    //   `im:gateway:auth_error`，而不是等 30s 启动超时。
    let readyTimer: ReturnType<typeof setTimeout> | null = null;
    let readySettled = false;
    let readyResolve!: () => void;
    let readyReject!: (err: Error) => void;
    const readyPromise = new Promise<void>((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });
    // 不要让「先 reject、后 await」在 Node 里报 unhandled rejection。
    readyPromise.catch(() => {});

    const failReady = (message: string, errcode?: number) => {
      if (readySettled) return;
      readySettled = true;
      if (readyTimer) {
        clearTimeout(readyTimer);
        readyTimer = null;
      }
      log('error', message);
      options.onError({ errcode, errmsg: message, phase: 'auth' });
      readyReject(new Error(message));
    };

    readyTimer = setTimeout(() => {
      failReady(
        `飞书 WebSocket 20s 内未就绪（appId=${appId.slice(0, 8)}…）：凭证可能失效或网络不可达`,
      );
    }, 20_000);

    const wsClient = new lark.WSClient({
      appId,
      appSecret,
      domain,
      loggerLevel: 4, // error only
      onReady: () => {
        if (readySettled) return;
        readySettled = true;
        if (readyTimer) {
          clearTimeout(readyTimer);
          readyTimer = null;
        }
        readyResolve();
      },
      onError: (err: Error) => {
        const message = `Feishu WS auth failed: ${err.message} — credentials (${appId.slice(0, 8)}…) may be stale; re-run QR login`;
        log('error', message);
        if (readySettled) {
          // 已经 ready 之后的终态错误（断线重试耗尽 / 凭证被撤销）也要
          // 让 Rust 把状态翻成 error，而不是继续显示「已启动」。
          options.onError({ errcode: 0, errmsg: message, phase: 'auth' });
          return;
        }
        failReady(message);
      },
    });
    this.state.wsClient = wsClient;

    log('info', 'Starting Feishu WebSocket connection (via WSClient + EventDispatcher)...');
    try {
      // `Promise.all`：start() 挂住时，ready 的超时/错误仍能立即抛出
      // （若先 await start，20s 超时就形同虚设）。
      await Promise.all([
        wsClient.start({ eventDispatcher: dispatcher }),
        readyPromise,
      ]);
    } catch (err) {
      // start() 自身抛错时也要补一条结构化 auth_error（否则 Rust 只能等
      // 30s 启动超时）。failReady 自带幂等，不会和 onError 重复上报。
      const message = err instanceof Error ? err.message : String(err);
      failReady(`Feishu WS start failed: ${message}`);
      throw err instanceof Error ? err : new Error(message);
    }
    log('info', 'Feishu WebSocket ready (handshake OK)');
    log('info', `Feishu adapter started (domain=${domain})`);
  }

  async stop(): Promise<void> {
    if (this.state?.channel) {
      // SDK channel may or may not have an explicit close
      // method; if it does, call it. Otherwise just drop the
      // reference and let the runtime GC the WS.
      const ch = this.state.channel as { close?: () => Promise<void> | void; stop?: () => Promise<void> | void };
      try {
        if (typeof ch.close === 'function') await ch.close();
        else if (typeof ch.stop === 'function') await ch.stop();
      } catch (err) {
        log('warn', `Feishu channel close threw: ${(err as Error).message}`);
      }
      this.state.channel = null;
    }
    this.state = null;
  }
}

const defaultAdapter = new FeishuAdapter();
export default defaultAdapter;

// Exported for unit tests (see `src/core/__tests__/feishu-v2.test.ts`).
export const __testing = { FeishuAdapter };
