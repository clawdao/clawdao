/**
 * memory 定时任务端点（P0 #1 + #2 review） —— plan 076 R10 / W1 的 `routes/` 拆分。
 *
 * ⭐ 拆分前先上了 `__tests__/route-inventory.test.ts`（路由清单守卫，72 条）
 *   ⇒ 搬完之后**路由集合必须一模一样** ⇒ 搬错/漏搬会立刻红。
 * ⭐ 中间件**直接 import**（`../auth`）而不是从 launcher 传参
 *   ⇒ `auth.ts` 不依赖 launcher ⇒ 无循环依赖 ⇒ 参数更少、更好读。
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { authMiddleware, originGuard } from '../auth';
import { busDrainSince } from '../ws-bus';

export function registerMemoryCronRoutes(app: Hono) {
  // ── Memory-cron endpoints (P0 #1 + #2 review follow-ups) ───────────────
  //
  // These let the renderer introspect the internal memory crons and trigger
  // them manually for debugging. The crons themselves run automatically once
  // `startMemoryCron()` ran at boot.

  // GET /api/memory/cron/list — show the registered memory crons + next run.
  app.get('/api/memory/cron/list', authMiddleware, async (c: Context) => {
    try {
      const { listMemoryCrons } = await import('../memory-cron');
      return c.json({ crons: listMemoryCrons() });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  // POST /api/memory/cron/run — trigger a memory cron by name immediately.
  // Body: { name: 'daily-consolidate' | 'evict-expired' | 'session-extract-sweep' }
  app.post('/api/memory/cron/run', authMiddleware, async (c: Context) => {
    const body: { name?: unknown } = await c.req.json<{ name?: unknown }>().catch(() => ({}));
    if (typeof body.name !== 'string' || !body.name.trim()) {
      return c.json({ success: false, error: 'Missing or invalid "name" field' }, 400);
    }
    try {
      const { runMemoryCronByName } = await import('../memory-cron');
      const result = await runMemoryCronByName(body.name);
      return c.json(result);
    } catch (err) {
      return c.json({ success: false, error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  // GET /api/memory/cron/pending — Drain buffered bus events for the
  // memory-cron topic. Mirrors `/api/cron/pending` — the Tauri/WKWebView
  // renderer polls this every 250ms (no auth) instead of holding a
  // long-lived SSE connection, so macOS devtools does not log spurious
  // "Failed to load resource" red errors on every connection teardown.
  //
  // Query params:
  //   topic — bus topic to drain (default `clawdao:memory:cron`).
  //   since — last sequence number the client received; the response
  //           contains every event with seq > since.
  // Response: { events, nextSince }. Pass `nextSince` back as `since`
  // on the next poll to advance the cursor.
  app.get('/api/memory/cron/pending', originGuard, authMiddleware, (c: Context) => {
    const topic = c.req.query('topic') ?? 'clawdao:memory:cron';
    const sinceRaw = c.req.query('since');
    const since = sinceRaw != null && sinceRaw !== '' && Number.isFinite(Number(sinceRaw))
      ? Number(sinceRaw)
      : 0;
    const drained = busDrainSince(topic, since);
    return c.json({
      events: drained.events,
      nextSince: drained.nextSince,
    });
  });
}
