/**
 * Cron / 定时任务路由 —— plan 076 R10 / W1 的 `routes/` 拆分。
 *
 * ⭐ 为什么要拆：`launcher.ts` 一度 2235 行，把 72 条路由全塞在一个文件里
 *   ⇒ 撞仓里 800 行的硬阻断（豁免清单里写着「plan 076 W1 待拆」）
 *   ⇒ 且**路由缺一条不会有任何测试发现**（本仓只有 2 个端点族有路由级 HTTP 测试）
 *   ⇒ ⇒ 拆分前先上了 `__tests__/route-inventory.test.ts`（路由清单守卫）
 *   ⇒ **搬完之后路由集合必须一模一样**（快照 72 条不变 ⇒ 绿灯）。
 *
 * ⭐ 本模块的中间件**直接 import**（`../auth`）而不是从 launcher 传参
 *   ⇒ 因为 `auth.ts` 不依赖 launcher ⇒ **无循环依赖** ⇒ 参数更少、更好读。
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { authMiddleware, originGuard, writeGuard } from '../auth';
import {
  consumePending,
  getCronJob,
  listCronJobs,
  registerCronJob,
  unregisterCronJob,
  updateCronJob,
} from '../cron-service';
import { sanitizeRuntimePrefs, type RuntimePrefs } from '../commands/scheduled-task';

export function registerCronRoutes(app: Hono) {
  // ── Cron / scheduled task routes ─────────────────────────────────────
  //
  // These endpoints let the frontend register scheduled tasks with the Pi
  // Gateway's in-memory cron service. The cron service polls for due tasks
  // and emits events via the ws-bus / SSE channel.

  /**
   * POST /api/cron/register — Register a cron job for a scheduled task.
   *
   * Body: { taskId, name, content, triggerType, triggerConfig, assigneeId, runtimePrefs }
   *
   * The frontend calls this AFTER creating the task in the Rust DB, so the
   * Pi Gateway's in-memory scheduler can take over execution.
   *
   * ⭐ v1.0.35 / plan 133 —— `runtimePrefs`（授权 / 能力 / 思考 / 浏览器）
   *   必须**跟着注册一起进来** ⇒ 到点事件里带上它 ⇒ 派工时原样下发 ⇒
   *   定时任务不再因为「没人能点审批弹窗」而卡死。
   */
  app.post('/api/cron/register', writeGuard, async (c: Context) => {
    const body = await c.req.json<{
      taskId: string;
      name: string;
      content: string;
      triggerType: string;
      assigneeId?: string | null;
      triggerConfig: Record<string, unknown>;
      runtimePrefs?: RuntimePrefs;
    }>();

    if (!body.taskId || !body.name) {
      return c.json({ error: 'Missing required fields: taskId, name' }, 400);
    }

    const result = registerCronJob({
      taskId: body.taskId,
      name: body.name,
      content: body.content || body.name,
      triggerType: body.triggerType as 'once' | 'interval' | 'cron',
      triggerConfig: body.triggerConfig as { intervalSeconds?: number; onceAt?: string; cronExpression?: string },
      assigneeId: body.assigneeId,
      runtimePrefs: sanitizeRuntimePrefs(body.runtimePrefs),
      registeredAt: new Date().toISOString(),
    });

    return c.json({ success: true, nextRunAt: result?.nextRunAt ? new Date(result.nextRunAt).toISOString() : null });
  });

  /**
   * POST /api/cron/unregister/:id — Unregister a cron job.
   */
  app.post('/api/cron/unregister/:id', writeGuard, async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!id) return c.json({ error: 'Missing id' }, 400);
    const existed = unregisterCronJob(id);
    return c.json({ success: true, existed });
  });

  /**
   * POST /api/cron/update — Update an existing cron job.
   *
   * Same body as register. Unregisters the old job and registers a new one.
   */
  app.post('/api/cron/update', writeGuard, async (c: Context) => {
    const body = await c.req.json<{
      taskId: string;
      name: string;
      content: string;
      triggerType: string;
      assigneeId?: string | null;
      triggerConfig: Record<string, unknown>;
      runtimePrefs?: RuntimePrefs;
    }>();

    const result = updateCronJob({
      taskId: body.taskId,
      name: body.name,
      content: body.content || body.name,
      triggerType: body.triggerType as 'once' | 'interval' | 'cron',
      triggerConfig: body.triggerConfig as { intervalSeconds?: number; onceAt?: string; cronExpression?: string },
      assigneeId: body.assigneeId,
      runtimePrefs: sanitizeRuntimePrefs(body.runtimePrefs),
      registeredAt: new Date().toISOString(),
    });

    return c.json({ success: true, nextRunAt: result?.nextRunAt ? new Date(result.nextRunAt).toISOString() : null });
  });

  /**
   * GET /api/cron/status — List all registered cron jobs.
   */
  app.get('/api/cron/status', originGuard, authMiddleware, (c: Context) => {
    const jobs = listCronJobs();
    return c.json({
      jobs,
      total: jobs.length,
    });
  });

  /**
   * GET /api/cron/get/:id — Get a single cron job.
   */
  app.get('/api/cron/get/:id', originGuard, authMiddleware, async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!id) return c.json({ error: 'Missing id' }, 400);
    const job = getCronJob(id);
    if (!job) return c.json({ error: 'Job not found' }, 404);
    return c.json(job);
  });

  /**
   * GET /api/cron/pending — Drain the queue of due events for the desktop
   * frontend. The Tauri/WKWebView client polls this endpoint every 250ms
   * (no auth) instead of holding a long-lived SSE connection, so that
   * macOS devtools does not log spurious "Failed to load resource" red
   * errors on every HMR or page navigation.
   *
   * Each call returns and clears the queue, so concurrent pollers see
   * disjoint slices. The frontend is expected to dedupe by taskId in
   * addition to deduping with the Rust task:scheduled:due channel.
   */
  app.get('/api/cron/pending', originGuard, authMiddleware, (c: Context) => {
    const drained = consumePending();
    return c.json(drained);
  });
}
