/**
 * Pi-AI 编程模型的脚本端点 —— plan 076 R10 / W1 的 `routes/` 拆分。
 *
 * ⭐ 拆分前先上了 `__tests__/route-inventory.test.ts`（路由清单守卫，72 条）
 *   ⇒ 搬完之后**路由集合必须一模一样** ⇒ 搬错/漏搬会立刻红。
 * ⭐ 中间件**直接 import**（`../auth`）而不是从 launcher 传参
 *   ⇒ `auth.ts` 不依赖 launcher ⇒ 无循环依赖 ⇒ 参数更少、更好读。
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { authMiddleware } from '../auth';

export function registerScriptsRoutes(app: Hono) {
  // ── Scripts endpoint (Pi-AI programming model — 2026-06-13) ──────────
  //
  // POST /api/scripts/run — Invoke a registered script by name with JSON input.
  // Designed in docs/plans/v2/2.16-self-evolution/2026-06-13-004-memory-pi-ai-review.md
  //
  // Body:  { name: string, input: Record<string, unknown> }
  // Reply: { success, data?, error?, durationMs }
  //
  // Scripts live in src/scripts/<name>.mjs and must export `async function main(input)`.
  // See src/script-runner.ts for the registry.

  interface ScriptRunRequest {
    name?: unknown;
    input?: unknown;
    timeoutMs?: unknown;
  }

  app.post('/api/scripts/run', authMiddleware, async (c: Context) => {
    const body: ScriptRunRequest = await c.req.json<ScriptRunRequest>().catch(() => ({}));
    if (typeof body.name !== 'string' || !body.name.trim()) {
      return c.json({ success: false, error: 'Missing or invalid "name" field' }, 400);
    }
    const input = (typeof body.input === 'object' && body.input !== null)
      ? (body.input as Record<string, unknown>)
      : {};
    const timeoutMs = typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined;

    console.log(`[gateway] POST /api/scripts/run: ${body.name}`);
    try {
      const { runScript } = await import('../script-runner');
      const result = await runScript(body.name, input, { timeoutMs });
      return c.json(result);
    } catch (err) {
      console.error('[gateway] script-runner error:', err);
      return c.json({
        success: false,
        error: err instanceof Error ? err.message : String(err),
        durationMs: 0,
      }, 500);
    }
  });

  // GET /api/scripts/list — Names of all currently-registered scripts (debug aid).
  app.get('/api/scripts/list', authMiddleware, async (c: Context) => {
    try {
      const { listScripts } = await import('../script-runner');
      return c.json({ scripts: listScripts() });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });
}
