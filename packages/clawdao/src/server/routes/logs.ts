/**
 * 日志检视端点 —— plan 076 R10 / W1 的 `routes/` 拆分。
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
import { existsSync, readFileSync, statSync } from 'node:fs';
import { authMiddleware, originGuard } from '../auth';
import { getLogDir, getLogFilePath, logger } from '../logger';

export function registerLogsRoutes(app: Hono) {
  // ── Log inspection endpoints ───────────────────────────────────────────
  //
  // `GET /api/logs/path` — return where today's log file lives. Cheap, no
  //                         file I/O, so no auth — useful for the desktop
  //                         UI's settings/help panel.
  // `GET /api/logs?lines=N` — tail the last `N` lines (default 200, max
  //                           5000) of today's log. Auth required because
  //                           prompts and apiKeys sometimes leak here in
  //                           debug mode; without auth anyone on LAN could
  //                           read them once the sidecar is bound to a
  //                           non-loopback HOST.

  app.get('/api/logs/path', originGuard, authMiddleware, (c: Context) => {
    return c.json({ path: getLogFilePath(), dir: getLogDir() });
  });

  app.get('/api/logs', authMiddleware, (c: Context) => {
    const raw = c.req.query('lines');
    const requested = raw != null && raw !== '' && Number.isFinite(Number(raw))
      ? Number(raw)
      : 200;
    const lines = Math.max(1, Math.min(5000, requested));
    const path = getLogFilePath();
    if (!existsSync(path)) {
      return c.json({ path, lines: 0, content: '' });
    }
    try {
      const stat = statSync(path);
      // Cap read at 1 MB to avoid OOM on massive files; tail via a simple
      // byte slice then split on newlines.
      const ONE_MB = 1024 * 1024;
      const fh = readFileSync(path, 'utf-8');
      let text = fh;
      if (fh.length > ONE_MB) text = fh.slice(fh.length - ONE_MB);
      const arr = text.split('\n');
      const tail = arr.slice(Math.max(0, arr.length - 1 - lines)).join('\n');
      return c.json({ path, bytes: stat.size, lines: arr.length - 1, content: tail });
    } catch (err) {
      logger.warn({ err }, 'failed to read log file');
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });
}
