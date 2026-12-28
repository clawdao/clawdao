/**
 * SSE 事件流（跨进程 / 跨标签页） —— plan 076 R10 / W1 的 `routes/` 拆分。
 *
 * ⭐ 拆分前先上了 `__tests__/route-inventory.test.ts`（路由清单守卫，72 条）
 *   ⇒ 搬完之后**路由集合必须一模一样** ⇒ 搬错/漏搬会立刻红。
 * ⭐ 中间件**直接 import**（`../auth`）而不是从 launcher 传参
 *   ⇒ `auth.ts` 不依赖 launcher ⇒ 无循环依赖 ⇒ 参数更少、更好读。
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { authMiddleware, getAuthToken, readSessionCookie } from '../auth';
import { readBusEventsSince } from '../bus-event-log';
import { HOST } from '../gateway-net';
import { busBufferOldestSeq, busDrainSince, busLatestSeq } from '../ws-bus';

export const SSE_IDLE_TIMEOUT_SEC = 0;
export const SSE_HEARTBEAT_MS = 5_000;

export function registerSseRoutes(app: Hono) {
  // ── SSE stream for cross-process/cross-tab events ───────────────────
  //
  // GET /api/sse/:topic — Server-Sent Events stream for a session topic.
  // Clients subscribe to a topic (e.g. "clawdao:ceo") and receive real-time
  // events via SSE. The sidecar's in-process bus (ws-bus) receives events
  // from Pi sessions and fans them out to all SSE subscribers.
  //
  // The browser-side BroadcastChannel forwards events to same-browser tabs,
  // while SSE handles cross-process (e.g. Tauri webview ↔ standalone browser).
  //
  // NO authMiddleware: EventSource API cannot send custom Authorization
  // headers. v1.0.25-pi Stage 2 — instead accept the token via `?token=`
  // query param (since `new URLSearchParams` is the only auth-bearing
  // surface EventSource supports). If a token is configured but the
  // query param is missing/wrong, reject with 401 before opening the
  // stream. Loopback-only check stands as a defense-in-depth.
  //
  // v1.0.29 (plan 045) — `?since=<seq>` resume support. The client
  // passes the last `seq` it received, and the server first replays
  // everything newer (from in-memory buffer or persistent bus log)
  // before flipping to live mode. Without this, switching tabs in
  // the renderer closes the EventSource and the next reconnect loses
  // every event published while away.

  // SSE keep-alive tuning (v1.0.30 runtime-stability fix).
  //
  // Bun.serve defaults to a 10-second idleTimeout: any connection that
  // sends no bytes for 10s is torn down. SSE streams are *idle by
  // design* between events (a CEO turn can pause for >10s while the
  // model thinks), so without disabling that timeout the kernel/Bun
  // closes the stream and WKWebView logs
  //   [Error] Failed to load resource: The network connection was lost.
  // for every dropped EventSource. `idleTimeout: 0` disables the
  // timeout; the heartbeat below is the client-visible liveness signal
  // and MUST stay well under the *old* 10s default so that even a
  // regression to a finite timeout still has margin.

  app.get('/api/sse/:topic', async (c: Context) => {
    const topic = c.req.param('topic') ?? '';

    // Token check (mirrors authMiddleware).
    //
    // ⭐ plan 076 W1：EventSource **不能**带自定义头 ⇒ 历史上只能走
    //   `?token=` 查询参数。但 gateway 现在自己托管前端 ⇒ **同源** ⇒
    //   浏览器会自动带上会话 cookie（HttpOnly）⇒ EventSource 直接可用，
    //   不用再把 token 拼进 URL（那等于把令牌暴露在日志/历史记录里）。
    //   ⇒ 两条路都接受：cookie 优先，`?token=` 保留兼容。
    const expectedToken = getAuthToken();
    if (expectedToken) {
      const provided = readSessionCookie(c) ?? c.req.query('token') ?? '';
      if (provided !== expectedToken) {
        return c.json({ error: 'Missing or invalid token (session cookie or ?token=)' }, 401);
      }
    } else if (HOST !== '127.0.0.1' && HOST !== 'localhost') {
      // Open-mode escape hatch (`CLAWDAO_AGENT_SERVER_OPEN=1`) is only
      // safe on loopback. If HOST was explicitly widened, refuse the SSE
      // stream so the open mode can't leak across the network.
      return c.json({ error: 'SSE requires auth when bound to non-loopback' }, 403);
    }

    // Plan 045 — `?since=<seq>` resume cursor. Parse defensively:
    // any garbage (non-integer, negative) falls back to 0 = full replay.
    // We intentionally accept the value even if the topic has never
    // been published to (an empty drain is a valid response).
    const sinceRaw = c.req.query('since') ?? '0';
    let sinceSeq = 0;
    const parsed = Number(sinceRaw);
    if (Number.isFinite(parsed) && parsed >= 0 && Number.isInteger(parsed)) {
      sinceSeq = parsed;
    } else if (sinceRaw !== '0') {
      // Garbage value — log it but don't reject. The default of 0
      // is safer than 401: a buggy client can still get a full
      // replay rather than a hard failure.
      console.warn('[gateway] /api/sse ignoring non-integer since=', sinceRaw);
    }

    // Set up SSE headers
    c.header('Content-Type', 'text/event-stream');
    c.header('Cache-Control', 'no-cache');
    c.header('Connection', 'keep-alive');
    c.header('X-Accel-Buffering', 'no');

    // Create a stream that receives events from the bus
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        // `tailSeq` = 这条连接建好之前，本 topic 已经发布到哪了。
        // 客户端靠它划分「历史（重放）」与「本轮新增」：⇒ 一条新指令只
        // 渲染本轮的事件（见 web 端 `agent-events.ts` 的 `anchorToNow`）。
        // 必须在重放之前算 —— 重放期间新发布的事件 seq 一定 > tailSeq。
        let tailSeq = 0;
        try {
          tailSeq = busLatestSeq(topic);
        } catch (err) {
          console.warn('[gateway] /api/sse tailSeq lookup failed', { topic, err });
        }
        // Send initial connection message
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ type: 'connected', topic, since: sinceSeq, tailSeq })}\n\n`,
          ),
        );

        // Plan 045 — replay missed events before going live. The
        // bus is monotonic, so we walk the gap in publish order.
        // We send each event as its own SSE frame so the client can
        // record its `seq` and use it for the next reconnect.
        //
        // IMPORTANT: subscribe AFTER the drain. A live event that
        // arrives between drain and subscribe would either be
        // duplicated (drain catches it + subscribe re-fires it) or
        // missed (subscribe fires it + drain was already past).
        // The flush race is unavoidable in a single-threaded event
        // loop, but the seq number lets the client dedupe.
        try {
          // v1.0.30 runtime-stability fix — replay in BOUNDED batches.
          //
          // Pre-fix this built a single `replay.events` array from
          // `drainBusSinceWithFallback` and enqueued every frame in one
          // tight loop. Against the un-pruned 60k-row / 90 MB backlog the
          // app shipped with, that allocated hundreds of MB inside one
          // event-loop tick and stalled the renderer for minutes — the
          // "越用越卡" symptom. We now stream the DB backlog in
          // 1024-row batches, cap the whole replay by rows AND bytes, and
          // hand off to the live buffer from the exact seq we stopped at.
          const REPLAY_BATCH_ROWS = 1024;
          const REPLAY_MAX_ROWS = 20_000;
          const REPLAY_MAX_BYTES = 8 * 1024 * 1024;

          let cursor = sinceSeq;
          let sentRows = 0;
          let sentBytes = 0;

          const sendFrame = (event: unknown): void => {
            const frame = `data: ${JSON.stringify(event)}\n\n`;
            controller.enqueue(encoder.encode(frame));
            sentRows += 1;
            sentBytes += Buffer.byteLength(frame, 'utf8');
          };

          // `boundary` is the oldest in-memory buffered seq for this
          // topic. Rows at/after it are covered by the live-buffer drain
          // below, so the DB read stops there (no double send). When the
          // buffer is empty (0) there is no boundary — drain the DB tail.
          const boundary = busBufferOldestSeq(topic);
          const boundarySeq = boundary > 0 ? boundary : Number.POSITIVE_INFINITY;

          // 1) Persistent backlog.
          while (
            cursor + 1 < boundarySeq &&
            sentRows < REPLAY_MAX_ROWS &&
            sentBytes < REPLAY_MAX_BYTES
          ) {
            const part = readBusEventsSince(topic, cursor, REPLAY_BATCH_ROWS);
            if (part.items.length === 0) break;
            let advanced = false;
            let reachedBoundary = false;
            for (const item of part.items) {
              if (item.seq >= boundarySeq) {
                reachedBoundary = true;
                break;
              }
              // Attach the seq to every replayed frame so the client can
              // persist it as its resume cursor. Live frames below use the
              // same shape — the client code path is uniform.
              sendFrame({ ...item.event, seq: item.seq });
              cursor = item.seq;
              advanced = true;
              if (sentRows >= REPLAY_MAX_ROWS || sentBytes >= REPLAY_MAX_BYTES) break;
            }
            if (reachedBoundary) break;
            if (!advanced) {
              // Only boundary rows (or corrupt rows already skipped) —
              // don't spin; honor the read's own cursor hint.
              if (part.nextSince > cursor) cursor = part.nextSince;
              break;
            }
            if (part.items.length < REPLAY_BATCH_ROWS) break;
          }

          // 2) Live buffer tail — everything newer than `cursor` still in
          //    memory. Bounded by BUFFER_CAP (4096).
          const live = busDrainSince(topic, cursor);
          for (const event of live.events) {
            sendFrame(event);
            if (typeof event.seq === 'number' && event.seq > cursor) cursor = event.seq;
          }

          // Hint to the client that the replay is done and the stream is
          // now live, with the cursor it should persist for next time.
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ type: 'replay-complete', since: cursor })}\n\n`),
          );
        } catch (err) {
          // A drain error must not break the live stream — log
          // and continue. The client will still get live events
          // from this point on; it just won't get the replay.
          console.error('[gateway] /api/sse drain failed; continuing live', { topic, err });
        }

        // Subscribe to the bus topic for live events
        const { busSubscribe } = require('../ws-bus');
        const unsub = busSubscribe(topic, (event: any) => {
          const sse = `data: ${JSON.stringify(event)}\n\n`;
          try {
            controller.enqueue(encoder.encode(sse));
          } catch {
            // Controller closed — client disconnected
            unsub();
          }
        });

        // Heartbeat to keep the connection alive. Must be < Bun's
        // default idleTimeout (10s) so a finite-timeout regression
        // still can't silently drop the stream between events.
        const heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(`: heartbeat\n\n`));
          } catch {
            clearInterval(heartbeat);
          }
        }, SSE_HEARTBEAT_MS);

        // Cleanup when the client disconnects
        c.req.raw.signal?.addEventListener('abort', () => {
          clearInterval(heartbeat);
          unsub();
          try { controller.close(); } catch { /* already closed */ }
        });
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });
  });
}
