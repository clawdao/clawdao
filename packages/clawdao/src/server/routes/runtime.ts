/**
 * bundled runtimes + 用户项目 runner（plan 33） —— plan 076 R10 / W1 的 `routes/` 拆分。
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
import { authMiddleware, originGuard } from '../auth';
import { logger } from '../logger';
import { listRuntimes, readyCount } from '../runtimeRegistry';
import {
  getKeepAwakeHolder,
  resolveKeepAwakeCommand,
} from '../power-keeper';
import {
  inspectProject,
  listProjects,
  openTerminal,
  runProject,
  runningCount,
  stopProject,
} from '../projectRunner';

export function registerRuntimeRoutes(app: Hono) {
  // ── plan 33 — bundled runtimes + user-project runner ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

  app.get('/api/runtimes', originGuard, authMiddleware, (c: Context) => {
    try {
      const runtimes = listRuntimes();
      return c.json({ runtimes, ready: readyCount() });
    } catch (err) {
      logger.warn({ err }, 'failed to list runtimes');
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  app.get('/api/projects/list', authMiddleware, (c: Context) => {
    try {
      return c.json({ projects: listProjects(), running: runningCount() });
    } catch (err) {
      logger.warn({ err }, 'failed to list projects');
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  app.post('/api/projects/inspect', authMiddleware, async (c: Context) => {
    const body = await c.req.json().catch(() => null) as { projectDir?: string } | null;
    if (!body?.projectDir) {
      return c.json({ error: 'projectDir is required' }, 400);
    }
    try {
      const meta = inspectProject(body.projectDir);
      if (!meta) return c.json({ error: 'directory not found or not a directory' }, 404);
      return c.json({ project: meta });
    } catch (err) {
      logger.warn({ err, projectDir: body.projectDir }, 'failed to inspect project');
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  app.post('/api/projects/run', authMiddleware, async (c: Context) => {
    const body = await c.req.json().catch(() => null) as
      { projectDir?: string; runtime?: string; command?: string[] } | null;
    if (!body?.projectDir || !body?.runtime) {
      return c.json({ error: 'projectDir and runtime are required' }, 400);
    }
    if (body.runtime !== 'bun' && body.runtime !== 'python') {
      return c.json({ error: 'runtime must be bun or python' }, 400);
    }
    try {
      const result = await runProject({
        projectDir: body.projectDir,
        runtime: body.runtime,
        command: body.command,
      });
      if (!result.success) {
        return c.json({ error: result.error }, 400);
      }
      return c.json(result);
    } catch (err) {
      logger.warn({ err }, 'failed to run project');
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  app.post('/api/projects/stop', authMiddleware, async (c: Context) => {
    const body = await c.req.json().catch(() => null) as { pid?: number } | null;
    if (!body?.pid || typeof body.pid !== 'number') {
      return c.json({ error: 'pid (number) is required' }, 400);
    }
    const ok = stopProject(body.pid);
    return c.json({ stopped: ok });
  });

  app.post('/api/projects/terminal', authMiddleware, async (c: Context) => {
    const body = await c.req.json().catch(() => null) as { projectDir?: string } | null;
    if (!body?.projectDir) {
      return c.json({ error: 'projectDir is required' }, 400);
    }
    const result = openTerminal(body.projectDir);
    if (!result.success) return c.json({ error: result.error }, 400);
    return c.json(result);
  });

  // ── v1.0.39 / plan 189 —— 「任务运行时防止系统休眠」开关 ─────────────────────
  //
  // 设置页是开关的**唯一真相源**：渲染层在启动时和用户改动时把值推过来。
  // （无人值守形态没有设置页 ⇒ 由环境变量 CLAWDAO_KEEP_AWAKE 提供初值。）
  app.get('/api/runtime/keep-awake', originGuard, authMiddleware, (c: Context) => {
    const holder = getKeepAwakeHolder();
    return c.json({
      enabled: holder.isEnabled(),
      holding: holder.isHolding(),
      platform: process.platform,
      supported: resolveKeepAwakeCommand(process.platform) !== null,
    });
  });

  app.post('/api/runtime/keep-awake', originGuard, authMiddleware, async (c: Context) => {
    const body = await c.req.json().catch(() => null) as { enabled?: unknown } | null;
    if (typeof body?.enabled !== 'boolean') {
      return c.json({ error: 'enabled (boolean) is required' }, 400);
    }
    getKeepAwakeHolder().setEnabled(body.enabled);
    logger.info({ enabled: body.enabled }, 'keep-awake preference updated');
    return c.json({ enabled: body.enabled, holding: getKeepAwakeHolder().isHolding() });
  });
}
