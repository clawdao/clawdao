/**
 * Generic IM Gateway Sidecar — ClawDao v1.0.29 refactor.
 *
 * v1.0.29 — index.ts is now a thin glue. The cross-platform
 * concerns (retry / dedup / status events) live in `core/runtime.ts`
 * (IMGatewayCore); per-platform protocol code lives in
 * `adapters/<platform>.ts`; the bridge is `core/loader.ts` (auto-
 * wraps v1 adapters in `LegacyV1Adapter`).
 *
 * This file's only jobs:
 *   1. Load the v2 `PlatformAdapter` (auto-shim v1)
 *   2. Construct `IMGatewayCore` around it
 *   3. Connect to the module bus
 *   4. Wire bus → `core.sendOneShot` / `core.sendStreamFrame`
 *   5. Wire `core.hooks.publishInbound` → bus
 *   6. For v1 shim: mount express /webhook + wire to shim
 *   7. Boot / shutdown + SIGINT/SIGTERM
 *   8. `im:platform:ready` / `im:login:status` / `module:announce`
 *      lifecycle events
 *
 * Plan 041 §3.3 is the design contract. The previous v1 inline
 * retry / dedup / status logic is gone — anything platform-
 * agnostic goes through the core.
 *
 * Usage:
 *   AIRI_URL=ws://127.0.0.1:18790/ws \
 *   DAOCALW_MODULE_NAME=im-generic \
 *   DAOCALW_PLATFORM=wechat-work \
 *   DAOCALW_CONFIG='{"botId":"xxx","secret":"xxx"}' \
 *   node dist/index.js
 */

import WebSocket from 'ws';
import express, { type Request, type Response } from 'express';
import { EventEmitter } from 'events';

import { IMGatewayCore, type RuntimeHooks } from './core/runtime.js';
import { StdoutStatusSink } from './core/status.js';
import { loadAdapter } from './core/loader.js';
import { LegacyV1Adapter } from './core/legacyV1Shim.js';
import { stubAdapter } from './core/adapter.js';
import type { PlatformAdapter } from './core/adapter.js';
import type { NormalizedMessage } from './core/types.js';

// ── Config ──────────────────────────────────────────────

const AIRI_URL = process.env.AIRI_URL ?? 'ws://127.0.0.1:18790/ws';
const MODULE_NAME = process.env.DAOCALW_MODULE_NAME ?? 'im-generic';
const PLATFORM = process.env.DAOCALW_PLATFORM ?? 'generic';
/** plan 098 W3 — 多账号同平台时，出站事件只由对应实例发送。 */
const ACCOUNT_ID = process.env.DAOCALW_ACCOUNT_ID ?? '';
const CONFIG = (() => {
  try {
    return JSON.parse(process.env.DAOCALW_CONFIG ?? '{}');
  } catch {
    return {};
  }
})();
/** 0 = random; explicit value pins the port (used in tests + production). */
const HTTP_PORT = Number(process.env.HTTP_PORT ?? 0);

const RECONNECT_DELAY_MS = 5000;
const HEARTBEAT_INTERVAL_MS = 30000;

// ── Logging ──────────────────────────────────────────────

function log(level: 'info' | 'warn' | 'error', ...args: unknown[]) {
  const ts = new Date().toISOString();
  const prefix = `[${ts}] [${level.toUpperCase()}] [${MODULE_NAME}]`;
  console[level](prefix, ...args);
}

/** Emit a structured JSON event to stdout for the Rust gateway's
 *  parser to consume. The parser turns this into a Tauri event
 *  the frontend subscribes to. */
function emitEvent(event: Record<string, unknown>) {
  console.log(JSON.stringify(event));
}

// ── Module Bus Connection ──────────────────────────────────

/** WebSocket client to the bus server-runtime. Manages connect,
 *  heartbeat, auto-reconnect, and parses inbound messages into
 *  a `{ type, data }` envelope (the bus server wraps events as
 *  `{ json: { event_type, data }, meta: {} }`). */
class BusConnection extends EventEmitter {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private _connected = false;

  get connected() {
    return this._connected;
  }

  async connect(): Promise<void> {
    return new Promise((resolve) => {
      try {
        log('info', 'Connecting to module bus at', AIRI_URL);
        const ws = new WebSocket(AIRI_URL);

        ws.on('open', () => {
          log('info', 'Connected to module bus');
          this._connected = true;
          this.emit('connected');

          const announceEvent = {
            type: 'module:announce',
            data: {
              name: MODULE_NAME,
              description: `${PLATFORM} IM Gateway`,
              identity: {
                id: MODULE_NAME,
                kind: 'plugin',
                plugin: {
                  id: 'im-gateway',
                  version: '1.0.0',
                },
              },
              events: ['im:incoming:message'],
            },
          };
          this.send(announceEvent);
          // Also emit structured event for Rust parser.
          emitEvent(announceEvent);
          // ⭐ plan 098 W3 —— **不要**在这里发 `im:login:status=logged_in`。
          //   bus 连上 ≠ 平台登录成功；旧实现让 Rust 在适配器 start() 之前
          //   就把状态翻成 running ⇒ 扫码后的「已启动」是假的，凭证错误
          //   也要等 30s 超时才暴露。真实信号是适配器 ready 后的
          //   `im:platform:ready`（Feishu 现在会等 onReady 才返回）。

          this.heartbeatTimer = setInterval(() => {
            this.send({ type: 'heartbeat', data: { from: MODULE_NAME } });
          }, HEARTBEAT_INTERVAL_MS);
        });

        ws.on('message', (data: Buffer) => {
          try {
            const parsed = JSON.parse(data.toString());
            // bus server-runtime wraps events as { json: { event_type, data }, meta: {} }
            // Direct messages from other modules use { type, data }
            const event = parsed.json || parsed;
            this.emit('event', event);
          } catch {
            log('warn', 'Failed to parse message:', data.toString().slice(0, 200));
          }
        });

        ws.on('close', () => {
          log('warn', 'module bus connection closed');
          this._cleanup();
          this._scheduleReconnect();
        });

        ws.on('error', (err: Error) => {
          log('error', 'module bus error:', err.message);
          if (!this._connected) {
            this._cleanup();
            this._scheduleReconnect();
          }
        });

        this.ws = ws;
        // Resolve immediately — sidecar stays alive and retries
        resolve();
      } catch (err) {
        log('error', 'Failed to create WebSocket:', (err as Error).message);
        this._scheduleReconnect();
        resolve();
      }
    });
  }

  send(event: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(event));
    }
  }

  private _cleanup() {
    this._connected = false;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.ws) {
      this.ws.removeAllListeners();
      this.ws = null;
    }
  }

  private _scheduleReconnect() {
    if (this.reconnectTimer) return;
    log('info', `Reconnecting in ${RECONNECT_DELAY_MS}ms...`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch(() => {
        this._scheduleReconnect();
      });
    }, RECONNECT_DELAY_MS);
  }
}

// ── Sidecar orchestrator ────────────────────────────────

/** Thin glue that wires the module bus to the IMGatewayCore, plus
 *  the v1-shim-specific express /webhook mount. The runtime
 *  owns all cross-platform concerns; this class is only the
 *  "what to do when the bus / express fires" handler. */
class Sidecar {
  private bus = new BusConnection();
  private app: express.Express | null = null;
  private server: ReturnType<express.Express['listen']> | null = null;
  private adapter: PlatformAdapter = stubAdapter;
  private core: IMGatewayCore | null = null;
  private running = false;
  private httpPort = 0;

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    // 1. Load adapter (v2 directly, or v1 wrapped by LegacyV1Adapter).
    this.adapter = await loadAdapter(PLATFORM);
    if (!this.adapter.validate(CONFIG)) {
      log('error', 'Invalid configuration for platform', PLATFORM);
      process.exit(1);
    }

    // 2. Construct the runtime. The runtime owns:
    //    - adapter init / start
    //    - retry (3 attempts, 0/2/4s backoff)
    //    - dedup (30s same conv + content)
    //    - im:reply:status event emission (via StdoutStatusSink)
    const hooks: RuntimeHooks = {
      publishInbound: (msg) => this._publishInbound(msg),
      log: (level, msg) => log(level, msg),
      // plan 098 W3 — 鉴权/协议错误结构化给 Rust，面板 1~2s 内就能看到
      // 真实原因（而不是等 30s 启动超时）。
      publishAuthError: (err) => {
        emitEvent({
          type: 'im:gateway:auth_error',
          data: {
            platform: PLATFORM,
            accountId: ACCOUNT_ID || undefined,
            errcode: err.errcode ?? 0,
            errmsg: err.errmsg,
            phase: err.phase,
          },
        });
      },
    };
    this.core = new IMGatewayCore(this.adapter, CONFIG, hooks, new StdoutStatusSink());

    // 3. Connect to the module bus first — the runtime's adapter
    //    start() opens platform-side connections, and inbound
    //    events need a bus to flow into. Connect → start adapter
    //    so the first inbound message has somewhere to land.
    await this.bus.connect();

    // 4. Listen for agent replies / streamed frames from the bus
    //    and route to the runtime. The runtime does dedup / retry
    //    / status events.
    this.bus.on('event', (event: { type: string; data?: Record<string, unknown> }) => {
      if (event.type === 'output:gen-ai:chat:message') {
        this._handleAgentReply(event.data);
      } else if (event.type === 'output:gen-ai:chat:stream') {
        this._handleAgentStream(event.data);
      }
    });

    // 5. Start the core (which calls adapter.init → adapter.start).
    await this.core.start();

    // 6. v1 adapters still use HTTP /webhook for inbound. The v2
    //    adapters (wechat-work v2) own their own listener (WS).
    //    The shim is the bridge for v1 → v2, so checking for the
    //    shim instance is the right discriminator. v2 adapters
    //    (other than wechat-work, e.g. future ones) that DO need
    //    HTTP can be handled by extending AdapterStartOptions /
    //    the runtime to mount a webhook too.
    if (this.adapter instanceof LegacyV1Adapter) {
      this._mountV1Webhook(this.adapter);
    }

    // 7. Emit im:platform:ready — Rust parser uses this to flip
    //    status from `starting` → `running`, preventing the
    //    30s `STARTUP_TIMEOUT_SECS` watchdog from killing the
    //    sidecar when the bus is down and no inbound message has
    //    arrived yet. v1.0.31 hack but kept for compatibility.
    emitEvent({
      type: 'im:platform:ready',
      data: { platform: PLATFORM },
    });

    log('info', `Generic sidecar started for platform: ${PLATFORM}`);
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    if (this.core) {
      try {
        await this.core.stop();
      } catch (err) {
        log('warn', `core.stop() threw: ${(err as Error).message}`);
      }
    }
    if (this.server) {
      this.server.close();
      this.server = null;
    }
    log('info', 'Sidecar stopped');
  }

  // ── Inbound: adapter → bus ──

  private _publishInbound(msg: NormalizedMessage): void {
    // `msg.platform` is set by the adapter / shim during parseInbound
    // — the v2 shape carries platform on the message itself, so we
    // spread msg and trust the adapter's value (which matches
    // PLATFORM for v1 shim and wechat-work v2). Spreading after
    // an explicit `platform: PLATFORM` triggers a TS2783 because
    // msg.platform would override it; the v1 code did the same
    // but `msg` lacked the field back then.
    const event = {
      type: 'im:incoming:message',
      data: { ...msg },
    };
    log(
      'info',
      `Incoming [${msg.chatType}]: ${msg.senderName ?? msg.senderId}: ${msg.content.slice(0, 80)}`,
    );
    this.bus.send(event);
    // Also emit structured event for the Rust parser (the bus
    // and the Rust parser are two parallel consumers).
    emitEvent(event);
  }

  // ── Outbound 1-shot: bus → core ──

  private _handleAgentReply(data?: Record<string, unknown>): void {
    if (!this.core) return;
    if (!data) return;

    // v1.0.29 multi-platform guard: if the bus event names a
    // platform that isn't ours, drop it. The runtime doesn't
    // know about PLATFORM (it'd require passing it in just
    // for this filter), so the sidecar handles it.
    const replyPlatform = data.platform as string | undefined;
    if (replyPlatform && replyPlatform !== PLATFORM) {
      return;
    }
    // plan 098 W3 — 同一平台多个账号时，只由 accountId 匹配的实例发送。
    const replyAccount = data.accountId as string | undefined;
    if (replyAccount && ACCOUNT_ID && replyAccount !== ACCOUNT_ID) {
      return;
    }

    // Fire-and-forget. The runtime owns retry / status events;
    // the sidecar just translates the bus event into the
    // OutboundMessageEvent shape and waits for the promise to
    // settle. Errors are caught by the runtime's retry loop
    // already, so a thrown error here is a bug, not a transient.
    this.core
      .sendOneShot({
        platform: PLATFORM,
        conversationId: (data.conversationId as string) ?? '',
        content: (data.content as string) ?? '',
        accountId: data.accountId as string | undefined,
      })
      .catch((err: Error) => {
        log('error', `sendOneShot unexpected error: ${err.message}`);
      });
  }

  // ── Outbound stream frame: bus → core ──

  private _handleAgentStream(data?: Record<string, unknown>): void {
    if (!this.core) return;
    if (!data) return;

    const replyPlatform = data.platform as string | undefined;
    if (replyPlatform && replyPlatform !== PLATFORM) {
      return;
    }
    // plan 098 W3 — 同 REQUEST 1-shot 的账号过滤。
    const replyAccount = data.accountId as string | undefined;
    if (replyAccount && ACCOUNT_ID && replyAccount !== ACCOUNT_ID) {
      return;
    }

    this.core
      .sendStreamFrame({
        platform: PLATFORM,
        conversationId: (data.conversationId as string) ?? '',
        streamId: (data.streamId as string) ?? '',
        op: ((data.op as 'start' | 'update' | 'finish' | 'cancel') ?? 'update'),
        content: (data.content as string) ?? '',
        accountId: data.accountId as string | undefined,
      })
      .catch((err: Error) => {
        log('error', `sendStreamFrame unexpected error: ${err.message}`);
      });
  }

  // ── v1 HTTP /webhook mount ──

  /** Mount express + /webhook + /health, then route POST to
   *  the v1 shim's `handleWebhook`. Only called for v1
   *  adapters — v2 adapters (e.g. wechat-work) own their own
   *  listener (WS). */
  private _mountV1Webhook(shim: LegacyV1Adapter): void {
    this.app = express();
    this.app.use(express.json({ type: ['application/json', 'text/plain'] }));
    this.app.use(express.urlencoded({ extended: true }));

    // Health check — surfaced to the Rust monitor as `/health`.
    this.app.get('/health', (_req: Request, res: Response) => {
      res.json({ ok: true, platform: PLATFORM, module: MODULE_NAME });
    });

    // Webhook endpoint. v1 adapters return a webhookPath from
    // init() (e.g. '/webhook/dingtalk'); fall back to
    // '/webhook' if the v1 adapter didn't set one.
    const webhookPath = shim.webhookPath ?? '/webhook';
    this.app.post(webhookPath, async (req: Request, res: Response) => {
      try {
        await shim.handleWebhook(req, res);
      } catch (err) {
        log('error', `Webhook error at ${webhookPath}: ${(err as Error).message}`);
        if (!res.headersSent) {
          res.status(500).json({ ok: false, error: (err as Error).message });
        }
      }
    });

    const port = HTTP_PORT || 0;
    this.server = this.app.listen(port, () => {
      const addr = this.server?.address();
      this.httpPort = typeof addr === 'object' && addr ? addr.port : 0;
      log('info', `HTTP webhook server listening on port ${this.httpPort} at POST ${webhookPath}`);
    });

    // v1.0.31 — forward auth/protocol errors from the v1
    // adapter's `startPolling` onError callback to the Rust
    // gateway. The shim already routes the v1 onError into
    // the v2 options.onError, but the runtime only logs it
    // (it doesn't know about `im:gateway:auth_error`). We
    // listen to a bus-like event here by wrapping the runtime's
    // log — actually, simpler: emit `im:gateway:auth_error`
    // directly from the shim via a stdout write.
    //
    // Implementation: the shim's `options.onError` is set up
    // by the runtime; we need to surface it to stdout. The
    // cleanest path is a sidecar-level "auth error bridge"
    // that the shim can call. For now, the shim's onError
    // is logged via the runtime's `log` callback (see
    // runtime._handleAdapterError) and the Rust side gets it
    // through a `[warn] [IMGatewayCore] adapter error` line.
    // If the operator needs the structured event for the IM
    // settings panel, the runtime can be extended (W2 follow-up).
  }
}

// ── Entrypoint ──────────────────────────────────────────

const sidecar = new Sidecar();

async function main() {
  log('info', `Generic Gateway Sidecar starting (platform=${PLATFORM})...`);
  await sidecar.start();
}

process.on('SIGINT', async () => {
  log('info', 'Shutting down (SIGINT)...');
  await sidecar.stop();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  log('info', 'Shutting down (SIGTERM)...');
  await sidecar.stop();
  process.exit(0);
});

main().catch((err: Error) => {
  log('error', 'Fatal:', err.message);
  // Keep process alive to allow Rust monitor_logs to capture
  // the error and report it to the frontend. Do not exit here.
});
